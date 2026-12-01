use super::*;

fn release_from_bytes(id: &str, bytes: &[u8], files: &mut Files) -> Value {
    let hash: String = digest::digest(&digest::SHA256, bytes)
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    files.insert(
        format!("/plugin-registry/packages/{id}/1.0.0/{hash}.json"),
        bytes.to_vec(),
    );
    json!({
        "version": "1.0.0",
        "minAppVersion": "0.4.7",
        "platforms": ["macos", "android"],
        "permissions": [],
        "changelog": ["Initial version"],
        "sha256": hash,
        "size": bytes.len()
    })
}

fn read_installed(registry: &TemporaryRegistry) -> Value {
    serde_json::from_slice(&fs::read(registry.0.join("installed.json")).unwrap()).unwrap()
}

fn write_installed(registry: &TemporaryRegistry, state: &Value) {
    fs::write(
        registry.0.join("installed.json"),
        serde_json::to_vec(state).unwrap(),
    )
    .unwrap();
}

#[test]
fn installed_contents_and_compatibility_follow_the_signed_release() {
    run(async {
        let signing = SigningKey::new();
        let directory = TemporaryRegistry::new();
        let mut files = Files::new();
        let id = "demo.blue";
        let source = theme_package(id, "#123456");
        let release = package_release(id, &source, &mut files);
        let catalog = catalog(
            1,
            expires_later(),
            vec![plugin(id, "theme", vec![release])],
            vec![],
        );
        let host = Host::start(publication(&signing, &catalog, files)).await;
        let registry = directory.client(&signing, vec![host.url.clone()]);
        let version = Version::new(1, 0, 0);

        registry.refresh().await.unwrap();
        registry.install(id, version.clone()).await.unwrap();
        registry.set_enabled(id, false).await.unwrap();
        let mut stored = read_installed(&directory);
        stored["installed"][0]["entry"]["releases"][0]["minAppVersion"] = json!("99.0.0");
        write_installed(&directory, &stored);
        let signed = registry.snapshot().await;
        assert!(signed.installed[0].trusted);
        assert!(signed.installed[0].compatible);
        let view = serde_json::to_value(signed).unwrap();
        assert_eq!(
            view["installed"][0]["entry"]["releases"][0]["minAppVersion"],
            "0.4.7"
        );
        assert!(view["installed"][0].get("package_bytes").is_none());

        // A changed raw package cannot borrow its signed hash from stored metadata.
        let original_bytes = stored["installed"][0]["package_bytes"].clone();
        stored["installed"][0]["package_bytes"] =
            json!(STANDARD.encode(serde_json::to_vec(&theme_package(id, "#234567")).unwrap()));
        write_installed(&directory, &stored);
        assert!(!registry.snapshot().await.installed[0].trusted);

        // Even genuine raw bytes must describe the parsed contribution consumed by UI.
        stored["installed"][0]["package_bytes"] = original_bytes;
        stored["installed"][0]["package"]["contribution"]["tokens"]["accent"] = json!("#345678");
        write_installed(&directory, &stored);
        assert!(!registry.snapshot().await.installed[0].trusted);
        assert!(matches!(
            registry.set_enabled(id, true).await,
            Err(PluginError::InvalidPackage)
        ));
        assert!(matches!(
            registry.rate(id, 5).await,
            Err(PluginError::InvalidPackage)
        ));

        let repaired = registry.install(id, version.clone()).await.unwrap();
        assert!(repaired.installed[0].trusted);
        assert!(!repaired.installed[0].installed.enabled);
        assert_eq!(
            serde_json::to_value(&repaired.installed[0].installed.package).unwrap(),
            source
        );
        assert_eq!(
            read_installed(&directory)["pendingDownloads"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(matches!(
            registry.install(id, version).await,
            Err(PluginError::AlreadyInstalled)
        ));
    });
}

#[test]
fn existing_published_packages_migrate_offline_from_legacy_json() {
    run(async {
        let signing = SigningKey::new();
        let directory = TemporaryRegistry::new();
        let mut files = Files::new();
        let id = "bilimusic.bili";
        let bytes = include_bytes!("../../../../../plugins/packages/bilimusic.bili/1.0.0.json");
        let release = release_from_bytes(id, bytes, &mut files);
        let catalog = catalog(
            1,
            expires_later(),
            vec![plugin(id, "hot-search", vec![release])],
            vec![],
        );
        let mut host = Host::start(publication(&signing, &catalog, files)).await;
        let registry = directory.client(&signing, vec![host.url.clone()]);
        registry.refresh().await.unwrap();
        registry.install(id, Version::new(1, 0, 0)).await.unwrap();
        registry.set_enabled(id, false).await.unwrap();
        let mut stored = read_installed(&directory);
        stored["installed"][0]
            .as_object_mut()
            .unwrap()
            .remove("package_bytes");
        write_installed(&directory, &stored);
        host.stop().await;

        let reopened = directory.client(&signing, vec![]);
        let offline = reopened.snapshot().await;
        assert!(offline.installed[0].trusted);
        assert!(!offline.installed[0].installed.enabled);
        let migrated = read_installed(&directory);
        assert_eq!(
            migrated["installed"][0]["package_bytes"],
            STANDARD.encode(bytes)
        );
        assert_eq!(migrated["pendingDownloads"], stored["pendingDownloads"]);
    });
}

#[test]
fn unrecoverable_legacy_payload_remains_visible_until_authenticated_repair() {
    run(async {
        let signing = SigningKey::new();
        let directory = TemporaryRegistry::new();
        let mut files = Files::new();
        let id = "demo.blue";
        // Valid JSON from a publisher whose key order is lost by legacy storage.
        let source = br##"{"id":"demo.blue","contribution":{"tokens":{"accent":"#123456"},"kind":"theme"},"version":"1.0.0","schemaVersion":1}"##;
        let release = release_from_bytes(id, source, &mut files);
        let catalog = catalog(
            1,
            expires_later(),
            vec![plugin(id, "theme", vec![release])],
            vec![],
        );
        let host = Host::start(publication(&signing, &catalog, files)).await;
        let registry = directory.client(&signing, vec![host.url.clone()]);
        let version = Version::new(1, 0, 0);
        registry.refresh().await.unwrap();
        registry.install(id, version.clone()).await.unwrap();
        let mut stored = read_installed(&directory);
        stored["installed"][0]
            .as_object_mut()
            .unwrap()
            .remove("package_bytes");
        write_installed(&directory, &stored);

        let offline = directory.client(&signing, vec![]);
        let snapshot = offline.snapshot().await;
        assert_eq!(snapshot.installed.len(), 1);
        assert!(!snapshot.installed[0].trusted);
        assert!(snapshot.installed[0].installed.enabled);
        assert!(matches!(
            offline.install(id, version.clone()).await,
            Err(PluginError::InvalidPackage)
        ));
        assert_eq!(read_installed(&directory), stored);

        let repaired = registry.install(id, version).await.unwrap();
        assert!(repaired.installed[0].trusted);
        assert!(repaired.installed[0].installed.enabled);
        assert_eq!(
            read_installed(&directory)["pendingDownloads"],
            stored["pendingDownloads"]
        );
    });
}
