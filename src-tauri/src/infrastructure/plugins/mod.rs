mod publication;
mod schema;
mod statistics;

use base64::{Engine, engine::general_purpose::STANDARD};
use schema::{
    Catalog, Contribution, Entry, PACKAGE_LIMIT, Package, Platform, Release, verify_package,
};
use semver::Version;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use statistics::{RegistryState, StoredState};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex;
use url::Url;

const PRIMARY: &str = "https://bilimusic.cn/plugin-registry/";
const MIRROR: &str =
    "https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/";
const STATISTICS: &str = "https://bilimusic.cn/api/v1/";
const STATE_LIMIT: usize = 8 * 1024 * 1024;

pub use statistics::{MarketStats, Rated};

#[derive(Debug, thiserror::Error)]
pub enum PluginError {
    #[error("插件市场暂时不可用，请稍后重试")]
    Unavailable,
    #[error("插件目录已过期，请刷新后重试")]
    Expired,
    #[error("插件市场尚未配置")]
    Unconfigured,
    #[error("当前版本或设备暂不支持此插件")]
    Incompatible,
    #[error("此版本已撤回，请选择其他版本")]
    Revoked,
    #[error("已安装相同或更新的版本")]
    AlreadyInstalled,
    #[error("插件包下载或校验失败，请重试")]
    InvalidPackage,
    #[error("没有找到已安装的插件")]
    NotInstalled,
    #[error("无法保存本机插件，请检查存储空间后重试")]
    Storage,
    #[error("请选择 1 至 5 星")]
    InvalidRating,
    #[error("暂时无法提交评分，请稍后重试")]
    RatingUnavailable,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Online,
    Cached,
    Expired,
    Unavailable,
    Unconfigured,
}

#[derive(Clone, Deserialize, Serialize)]
struct Installed {
    entry: Entry,
    package: Package,
    enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    package_bytes: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstalledView {
    #[serde(flatten)]
    installed: Installed,
    revoked: bool,
    compatible: bool,
    trusted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    catalog: Option<Catalog>,
    status: Status,
    installed: Vec<InstalledView>,
    platform: Platform,
    app_version: Version,
}

struct VerifiedCatalog {
    catalog: Catalog,
    payload: Vec<u8>,
    format: publication::Format,
}

pub struct PluginRegistry {
    path: PathBuf,
    version: Version,
    platform: Platform,
    key: Option<[u8; 32]>,
    recovery_key: Option<[u8; 32]>,
    origins: Vec<Url>,
    statistics_origin: Option<Url>,
    client: OnceLock<Option<reqwest::Client>>,
    operations: Mutex<()>,
    statistics_operations: Mutex<()>,
}

impl PluginRegistry {
    pub fn new(path: PathBuf, version: Version, identifier: &str) -> Self {
        let platform = if identifier == "app.bilimusic.large" {
            Platform::Car
        } else if cfg!(target_env = "ohos") {
            Platform::Harmony
        } else if cfg!(target_os = "android") {
            Platform::Android
        } else if cfg!(target_os = "ios") {
            Platform::Ios
        } else if cfg!(target_os = "windows") {
            Platform::Windows
        } else if cfg!(target_os = "macos") {
            Platform::Macos
        } else {
            Platform::Linux
        };
        let key = configured_key(option_env!("BILIMUSIC_PLUGIN_PUBLIC_KEY"));
        let recovery_key = configured_key(option_env!("BILIMUSIC_PLUGIN_RECOVERY_PUBLIC_KEY"))
            .filter(|recovery| Some(recovery) != key.as_ref());
        let origins = [
            registry_origin(PRIMARY, option_env!("BILIMUSIC_PLUGIN_REGISTRY_URL")),
            registry_origin(MIRROR, option_env!("BILIMUSIC_PLUGIN_REGISTRY_MIRROR_URL")),
        ]
        .into_iter()
        .flatten()
        .collect();
        let mut registry = Self::with_sources(path, version, platform, key, origins);
        registry.recovery_key = recovery_key;
        registry.statistics_origin =
            registry_origin(STATISTICS, option_env!("BILIMUSIC_PLUGIN_STATS_URL"));
        registry
    }

    fn with_sources(
        path: PathBuf,
        version: Version,
        platform: Platform,
        key: Option<[u8; 32]>,
        origins: Vec<Url>,
    ) -> Self {
        Self {
            path,
            version,
            platform,
            key,
            recovery_key: None,
            origins,
            statistics_origin: None,
            client: OnceLock::new(),
            operations: Mutex::new(()),
            statistics_operations: Mutex::new(()),
        }
    }

    fn client(&self) -> Option<&reqwest::Client> {
        self.client
            .get_or_init(|| {
                reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(Duration::from_secs(3))
                    .timeout(Duration::from_secs(6))
                    .build()
                    .ok()
            })
            .as_ref()
    }

    pub async fn snapshot(&self) -> Snapshot {
        let _guard = self.operations.lock().await;
        self.snapshot_from(self.cached_catalog(), false)
    }

    pub async fn refresh(&self) -> Result<Snapshot, PluginError> {
        let _guard = self.operations.lock().await;
        let (catalog, online) = self.refresh_publication().await?;
        Ok(self.snapshot_from(catalog, online))
    }

    pub async fn install(&self, id: &str, version: Version) -> Result<Snapshot, PluginError> {
        let _guard = self.operations.lock().await;
        if self.key.is_none() {
            return Err(PluginError::Unconfigured);
        }
        let cached = self.cached_catalog().ok_or(PluginError::Unavailable)?;
        let catalog = &cached.catalog;
        if catalog.expires_at <= time_now() {
            return Err(PluginError::Expired);
        }
        if catalog.is_revoked(id, &version) {
            return Err(PluginError::Revoked);
        }
        let entry = catalog
            .plugins
            .iter()
            .find(|entry| entry.id == id)
            .ok_or(PluginError::Incompatible)?;
        let release = entry
            .releases
            .iter()
            .find(|release| {
                release.version == version && release.compatible(self.platform, &self.version)
            })
            .ok_or(PluginError::Incompatible)?;
        let mut state = self.read_state();
        let previous = state
            .installed
            .iter()
            .find(|plugin| plugin.package.id == id);
        let repairing = previous
            .is_some_and(|plugin| plugin.package.version == version && !plugin.trusted_by(catalog));
        if previous.is_some_and(|plugin| {
            plugin.package.version.cmp_precedence(&version).is_ge()
                && !catalog.is_revoked(id, &plugin.package.version)
        }) && !repairing
        {
            return Err(PluginError::AlreadyInstalled);
        }
        let path = release.path(id);
        let mut downloaded = None;
        for origin in &self.origins {
            if let Some(bytes) = self
                .fetch(origin, &path, release.size.min(PACKAGE_LIMIT))
                .await
                && let Some(package) = verify_package(&bytes, entry, release)
            {
                downloaded = Some((package, STANDARD.encode(bytes)));
                break;
            }
        }
        let (package, package_bytes) = downloaded.ok_or(PluginError::InvalidPackage)?;
        if catalog.expires_at <= time_now() {
            return Err(PluginError::Expired);
        }
        let enabled = previous.is_none_or(|plugin| {
            plugin.enabled && !catalog.is_revoked(&plugin.package.id, &plugin.package.version)
        });
        state.installed.retain(|plugin| plugin.package.id != id);
        enable_theme(&mut state.installed, &package.contribution, enabled);
        state.installed.push(Installed {
            entry: installed_entry(entry, release),
            package,
            enabled,
            package_bytes: Some(package_bytes),
        });
        if !repairing {
            state.record_download(id, version);
        }
        self.save_state(&state)?;
        Ok(self.snapshot_from(Some(cached), false))
    }

    pub async fn set_enabled(&self, id: &str, enabled: bool) -> Result<Snapshot, PluginError> {
        let _guard = self.operations.lock().await;
        let cached = self.cached_catalog();
        let mut state = self.read_state();
        let installed = &mut state.installed;
        let selected = installed
            .iter()
            .position(|plugin| plugin.package.id == id)
            .ok_or(PluginError::NotInstalled)?;
        let plugin = &installed[selected];
        if enabled {
            let catalog = &cached.as_ref().ok_or(PluginError::Unavailable)?.catalog;
            if catalog.is_revoked(id, &plugin.package.version) {
                return Err(PluginError::Revoked);
            }
            if !plugin.trusted_by(catalog) {
                return Err(PluginError::InvalidPackage);
            }
            if !plugin.compatible(catalog, self.platform, &self.version) {
                return Err(PluginError::Incompatible);
            }
        }
        let contribution = plugin.package.contribution.clone();
        enable_theme(installed, &contribution, enabled);
        installed[selected].enabled = enabled;
        self.save_state(&state)?;
        Ok(self.snapshot_from(cached, false))
    }

    pub async fn uninstall(&self, id: &str) -> Result<Snapshot, PluginError> {
        let _guard = self.operations.lock().await;
        let mut state = self.read_state();
        let original = state.installed.len();
        state.installed.retain(|plugin| plugin.package.id != id);
        if state.installed.len() != original {
            self.save_state(&state)?;
        }
        Ok(self.snapshot_from(self.cached_catalog(), false))
    }

    fn read_state(&self) -> RegistryState {
        let mut state = read_json::<StoredState>(&self.path.join("installed.json"), STATE_LIMIT)
            .map(RegistryState::from)
            .unwrap_or_default();
        state
            .installed
            .retain(|item| item.entry.id == item.package.id && item.package.valid());
        state
    }

    fn save_state(&self, state: &RegistryState) -> Result<(), PluginError> {
        let bytes = serde_json::to_vec(state).map_err(|_| PluginError::Storage)?;
        if bytes.len() > STATE_LIMIT {
            return Err(PluginError::Storage);
        }
        write_atomic(&self.path.join("installed.json"), &bytes).map_err(|_| PluginError::Storage)
    }

    fn snapshot_from(&self, cached: Option<VerifiedCatalog>, online: bool) -> Snapshot {
        let catalog = cached.map(|verified| verified.catalog);
        let mut state = self.read_state();
        if let Some(catalog) = &catalog {
            let mut migrated = false;
            for plugin in &mut state.installed {
                if plugin.package_bytes.is_none()
                    && let Some((entry, release)) = plugin.signed_release(catalog)
                    && let Some(bytes) = plugin.verified_legacy_bytes(entry, release)
                {
                    plugin.package_bytes = Some(STANDARD.encode(bytes));
                    migrated = true;
                }
            }
            if migrated {
                // Keep a usable snapshot even if the larger migrated state cannot be saved.
                let _ = self.save_state(&state);
            }
        }
        let installed = state
            .installed
            .into_iter()
            .map(|mut installed| {
                let signed = catalog
                    .as_ref()
                    .and_then(|catalog| installed.signed_release(catalog));
                let trusted =
                    signed.is_some_and(|(entry, release)| installed.verifies(entry, release));
                let compatible = signed
                    .is_some_and(|(_, release)| release.compatible(self.platform, &self.version));
                let revoked = catalog.as_ref().is_some_and(|catalog| {
                    catalog.is_revoked(&installed.package.id, &installed.package.version)
                });
                if let Some((entry, release)) = signed {
                    installed.entry = installed_entry(entry, release);
                }
                // The frontend only needs the parsed package and trust flags.
                installed.package_bytes = None;
                InstalledView {
                    installed,
                    revoked,
                    compatible,
                    trusted,
                }
            })
            .collect();
        let status = match &catalog {
            _ if self.key.is_none() => Status::Unconfigured,
            None => Status::Unavailable,
            Some(catalog) if catalog.expires_at <= time_now() => Status::Expired,
            Some(_) if online => Status::Online,
            Some(_) => Status::Cached,
        };
        Snapshot {
            catalog,
            status,
            installed,
            platform: self.platform,
            app_version: self.version.clone(),
        }
    }

    async fn fetch(&self, origin: &Url, path: &str, limit: usize) -> Option<Vec<u8>> {
        let response = self
            .client()?
            .get(origin.join(path).ok()?)
            .send()
            .await
            .ok()?;
        bounded_response(response, limit).await
    }
}

async fn bounded_response(mut response: reqwest::Response, limit: usize) -> Option<Vec<u8>> {
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|length| length > limit as u64)
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    Some(bytes)
}

impl Installed {
    fn signed_release<'a>(&self, catalog: &'a Catalog) -> Option<(&'a Entry, &'a Release)> {
        let entry = catalog
            .plugins
            .iter()
            .find(|entry| entry.id == self.package.id)?;
        let release = entry
            .releases
            .iter()
            .find(|release| release.version == self.package.version)?;
        Some((entry, release))
    }

    fn verifies(&self, entry: &Entry, release: &Release) -> bool {
        let Some(encoded) = &self.package_bytes else {
            return self.verified_legacy_bytes(entry, release).is_some();
        };
        if encoded.len() != release.size.div_ceil(3) * 4 {
            return false;
        }
        STANDARD
            .decode(encoded)
            .ok()
            .and_then(|bytes| verify_package(&bytes, entry, release))
            .is_some_and(|package| package == self.package)
    }

    fn verified_legacy_bytes(&self, entry: &Entry, release: &Release) -> Option<Vec<u8>> {
        // The original publisher indented JSON with two spaces and appended a newline.
        // Legacy installs stored only parsed data, so reuse it only if the exact signed
        // bytes can be reconstructed in the original or compact serializer format.
        let mut pretty = serde_json::to_vec_pretty(&self.package).ok()?;
        pretty.push(b'\n');
        if verify_package(&pretty, entry, release).is_some() {
            return Some(pretty);
        }
        let compact = serde_json::to_vec(&serde_json::to_value(&self.package).ok()?).ok()?;
        verify_package(&compact, entry, release).map(|_| compact)
    }

    fn trusted_by(&self, catalog: &Catalog) -> bool {
        self.signed_release(catalog)
            .is_some_and(|(entry, release)| self.verifies(entry, release))
    }

    fn compatible(&self, catalog: &Catalog, platform: Platform, version: &Version) -> bool {
        self.signed_release(catalog)
            .is_some_and(|(_, release)| release.compatible(platform, version))
    }
}

fn installed_entry(entry: &Entry, release: &Release) -> Entry {
    let mut installed = entry.clone();
    installed.releases = vec![release.clone()];
    installed
}

fn enable_theme(installed: &mut [Installed], contribution: &Contribution, enabled: bool) {
    if enabled && matches!(contribution, Contribution::Theme { .. }) {
        for item in installed {
            if matches!(item.package.contribution, Contribution::Theme { .. }) {
                item.enabled = false;
            }
        }
    }
}

fn configured_key(value: Option<&str>) -> Option<[u8; 32]> {
    STANDARD.decode(value?.trim()).ok()?.try_into().ok()
}

fn registry_origin(production: &str, local: Option<&str>) -> Option<Url> {
    if cfg!(debug_assertions)
        && let Some(url) = local.and_then(|value| Url::parse(value).ok())
        && url.host_str() == Some("127.0.0.1")
        && url.scheme() == "http"
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().ends_with('/')
    {
        return Some(url);
    }
    Url::parse(production).ok()
}

fn time_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn read_json<T: DeserializeOwned>(path: &Path, limit: usize) -> Option<T> {
    serde_json::from_slice(&read_limited(path, limit)?).ok()
}

fn read_limited(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= limit).then_some(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let directory = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(directory)?;
    let temporary = path.with_extension("tmp");
    let mut file = fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temporary, path)
}

#[cfg(test)]
mod tests;
