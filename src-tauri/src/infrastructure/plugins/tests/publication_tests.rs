use super::*;
use crate::infrastructure::plugins::schema::verify_catalog;

fn modern(catalog: &Value, signing_epoch: u64) -> Value {
    let mut catalog = catalog.clone();
    catalog["schemaVersion"] = json!(2);
    catalog["signingEpoch"] = json!(signing_epoch);
    catalog["plugins"] = Value::Array(
        catalog["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| json!({"hostApiVersion": 1, "entry": entry}))
            .collect(),
    );
    catalog
}

fn include_current(files: &mut Files, signing: &SigningKey, catalog: &Value) {
    files.insert(
        "/plugin-registry/catalog-v2.json".to_owned(),
        signing.envelope(catalog),
    );
}

fn include_trust(files: &mut Files, root: &SigningKey, publisher: &SigningKey, epoch: u64) {
    files.insert(
        "/plugin-registry/trust.json".to_owned(),
        root.envelope(&json!({
            "schemaVersion": 1,
            "epoch": epoch,
            "publicKey": STANDARD.encode(publisher.public_key())
        })),
    );
}

fn sample(revision: u64) -> (Value, Files) {
    let mut files = Files::new();
    let id = "bilimusic.bili";
    let release = package_release(id, &ranked_package("1.0.0"), &mut files);
    (
        catalog(
            revision,
            expires_later(),
            vec![plugin(id, "hot-search", vec![release])],
            vec![],
        ),
        files,
    )
}

#[cfg(feature = "external-desktop-plugins")]
#[test]
fn portable_host_does_not_fetch_or_install_legacy_declarations() {
    run(async {
        let directory = TemporaryRegistry::new();
        let signing = SigningKey::new();
        let root = SigningKey::new();
        let (legacy, packages) = sample(1);
        let host = Host::start(publication(&signing, &legacy, packages)).await;
        for platform in [
            Platform::Macos,
            Platform::Ios,
            Platform::Android,
            Platform::Car,
            Platform::Harmony,
        ] {
            let mut client = directory.client_for(platform, &signing, vec![host.url.clone()]);
            client.desktop_v4_required = true;
            client.desktop_recovery_key = Some(root.public_key());
            let snapshot = client.refresh().await.unwrap();
            assert!(snapshot.catalog.is_none());
            assert!(snapshot.installed.is_empty());
            assert!(matches!(
                client
                    .install("bilimusic.bili", Version::new(1, 0, 0))
                    .await,
                Err(PluginError::Incompatible)
            ));
        }
        assert!(
            host.requests()
                .iter()
                .all(|path| path.ends_with("/trust-desktop.json"))
        );
    });
}

#[test]
fn catalog_streams_keep_v1_usable_and_ignore_only_unsupported_host_api_entries() {
    run(async {
        let directory = TemporaryRegistry::new();
        let signing = SigningKey::new();
        let (legacy, packages) = sample(1);
        let mut files = publication(&signing, &legacy, packages);
        let mut current = modern(&legacy, 0);
        current["plugins"].as_array_mut().unwrap().push(json!({
            "hostApiVersion": 2,
            "entry": {"id":"demo.lyric-layout","category":"lyric-layout","newField":true}
        }));
        include_current(&mut files, &signing, &current);

        let (old_catalog, _) = verify_catalog(
            &files["/plugin-registry/catalog.json"],
            &signing.public_key(),
        )
        .unwrap();
        assert_eq!(old_catalog.plugins.len(), 1);
        assert!(
            verify_catalog(
                &files["/plugin-registry/catalog-v2.json"],
                &signing.public_key(),
            )
            .is_none()
        );

        let host = Host::start(files.clone()).await;
        let client = directory.client(&signing, vec![host.url.clone()]);
        let snapshot = client.refresh().await.unwrap();
        assert!(matches!(snapshot.status, Status::Online));
        assert_eq!(snapshot.catalog.unwrap().plugins.len(), 1);
        assert!(matches!(
            client.cached_catalog().unwrap().format,
            publication::Format::Current
        ));
        let installed = client
            .install("bilimusic.bili", Version::new(1, 0, 0))
            .await
            .unwrap();
        assert!(installed.installed[0].trusted);

        // A malformed contribution claiming the supported host API must not be
        // silently accepted. An expired or stale v1 copy cannot replace v2.
        current["revision"] = json!(2);
        current["plugins"][1]["hostApiVersion"] = json!(1);
        include_current(&mut files, &signing, &current);
        host.publish(files);
        let cached = client.refresh().await.unwrap();
        assert!(matches!(cached.status, Status::Cached));
        assert_eq!(cached.catalog.unwrap().revision, 1);
    });
}

#[test]
fn recovery_from_the_mirror_supersedes_old_signer_revisions_and_survives_restart() {
    run(async {
        let directory = TemporaryRegistry::new();
        let initial = SigningKey::new();
        let root = SigningKey::new();
        let replacement = SigningKey::new();
        let untrusted = SigningKey::new();
        let (legacy, packages) = sample(10_000);
        let mut old_source = publication(&initial, &legacy, packages.clone());
        include_trust(&mut old_source, &untrusted, &untrusted, 100);
        let primary = Host::start(old_source.clone()).await;
        let mirror = Host::start(Files::new()).await;
        let origins = vec![primary.url.clone(), mirror.url.clone()];
        let mut client = directory.client(&initial, origins.clone());
        client.recovery_key = Some(root.public_key());
        assert_eq!(
            client.refresh().await.unwrap().catalog.unwrap().revision,
            10_000
        );

        let (next, _) = sample(2);
        let mut recovered = packages.clone();
        include_trust(&mut recovered, &root, &replacement, 1);
        include_current(&mut recovered, &replacement, &modern(&next, 1));
        mirror.publish(recovered);
        let snapshot = client.refresh().await.unwrap();
        assert_eq!(snapshot.catalog.unwrap().revision, 2);
        assert!(snapshot.installed.is_empty());
        client
            .install("bilimusic.bili", Version::new(1, 0, 0))
            .await
            .unwrap();

        mirror.publish(Files::new());
        include_current(&mut old_source, &initial, &modern(&legacy, 1));
        primary.publish(old_source);
        let mut restarted = directory.client(&initial, origins);
        restarted.recovery_key = Some(root.public_key());
        let snapshot = restarted.refresh().await.unwrap();
        assert!(matches!(snapshot.status, Status::Cached));
        assert_eq!(snapshot.catalog.unwrap().revision, 2);
        assert!(snapshot.installed[0].trusted);
    });
}

#[test]
fn authenticated_epoch_change_blocks_old_key_even_if_new_catalog_is_delayed() {
    run(async {
        let directory = TemporaryRegistry::new();
        let initial = SigningKey::new();
        let root = SigningKey::new();
        let replacement = SigningKey::new();
        let (old, packages) = sample(1);
        let mut files = publication(&initial, &old, packages);
        let host = Host::start(files.clone()).await;
        let mut client = directory.client(&initial, vec![host.url.clone()]);
        client.recovery_key = Some(root.public_key());
        assert!(client.refresh().await.unwrap().catalog.is_some());

        include_trust(&mut files, &root, &replacement, 2);
        host.publish(files.clone());
        assert!(client.refresh().await.unwrap().catalog.is_none());
        let mut restarted = directory.client(&initial, vec![host.url.clone()]);
        restarted.recovery_key = Some(root.public_key());
        assert!(restarted.snapshot().await.catalog.is_none());

        // Even a valid recovery statement cannot roll the established epoch back.
        include_trust(&mut files, &root, &initial, 1);
        include_current(&mut files, &initial, &modern(&old, 1));
        host.publish(files.clone());
        assert!(restarted.refresh().await.unwrap().catalog.is_none());

        include_current(&mut files, &replacement, &modern(&old, 2));
        host.publish(files);
        assert!(restarted.refresh().await.unwrap().catalog.is_some());
    });
}
