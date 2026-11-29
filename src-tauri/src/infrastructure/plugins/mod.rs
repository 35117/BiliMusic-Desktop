mod schema;
mod statistics;

use base64::{Engine, engine::general_purpose::STANDARD};
use schema::{
    CATALOG_LIMIT, Catalog, Contribution, Entry, PACKAGE_LIMIT, Package, Platform, verify_catalog,
    verify_package,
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
const MIRROR: &str = "https://raw.giteeusercontent.com/yoaker/BiliMusic-Plugins/raw/main/plugin-registry/";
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
}

pub struct PluginRegistry {
    path: PathBuf,
    version: Version,
    platform: Platform,
    key: Option<[u8; 32]>,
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
        let key = option_env!("BILIMUSIC_PLUGIN_PUBLIC_KEY")
            .and_then(|value| STANDARD.decode(value.trim()).ok())
            .and_then(|bytes| bytes.try_into().ok());
        let origins = [
            registry_origin(PRIMARY, option_env!("BILIMUSIC_PLUGIN_REGISTRY_URL")),
            registry_origin(MIRROR, option_env!("BILIMUSIC_PLUGIN_REGISTRY_MIRROR_URL")),
        ]
        .into_iter()
        .flatten()
        .collect();
        let mut registry = Self::with_sources(path, version, platform, key, origins);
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
        let cached = self.cached_catalog();
        let Some(key) = self.key.as_ref() else {
            return Ok(self.snapshot_from(cached, false));
        };
        for origin in &self.origins {
            let Some(bytes) = self.fetch(origin, "catalog.json", CATALOG_LIMIT).await else {
                continue;
            };
            let Some((catalog, payload)) = verify_catalog(&bytes, key) else {
                continue;
            };
            if catalog.expires_at <= time_now()
                || !advances_catalog(cached.as_ref(), &catalog, &payload)
            {
                continue;
            }
            // An identical revision already exists on disk.
            if cached.as_ref().is_none_or(|prior| prior.payload != payload) {
                write_atomic(&self.catalog_path(), &bytes).map_err(|_| PluginError::Storage)?;
            }
            return Ok(self.snapshot_from(Some(VerifiedCatalog { catalog, payload }), true));
        }
        Ok(self.snapshot_from(cached, false))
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
        if previous.is_some_and(|plugin| {
            plugin.package.version.cmp_precedence(&version).is_ge()
                && !catalog.is_revoked(id, &plugin.package.version)
        }) {
            return Err(PluginError::AlreadyInstalled);
        }
        let path = release.path(id);
        let mut downloaded = None;
        for origin in &self.origins {
            if let Some(package) = self
                .fetch(origin, &path, release.size.min(PACKAGE_LIMIT))
                .await
                .and_then(|bytes| verify_package(&bytes, entry, release))
            {
                downloaded = Some(package);
                break;
            }
        }
        let package = downloaded.ok_or(PluginError::InvalidPackage)?;
        if catalog.expires_at <= time_now() {
            return Err(PluginError::Expired);
        }
        let enabled = previous.is_none_or(|plugin| {
            plugin.enabled && !catalog.is_revoked(&plugin.package.id, &plugin.package.version)
        });
        let mut entry = entry.clone();
        entry.releases = vec![release.clone()];
        state.installed.retain(|plugin| plugin.package.id != id);
        enable_theme(&mut state.installed, &package.contribution, enabled);
        state.installed.push(Installed {
            entry,
            package,
            enabled,
        });
        state.record_download(id, version);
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
            if !plugin.compatible(self.platform, &self.version) {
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

    fn catalog_path(&self) -> PathBuf {
        self.path.join("catalog.json")
    }

    fn cached_catalog(&self) -> Option<VerifiedCatalog> {
        let (catalog, payload) = verify_catalog(
            &read_limited(&self.catalog_path(), CATALOG_LIMIT)?,
            self.key.as_ref()?,
        )?;
        Some(VerifiedCatalog { catalog, payload })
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
        let installed = self
            .read_state()
            .installed
            .into_iter()
            .map(|installed| InstalledView {
                revoked: catalog.as_ref().is_some_and(|catalog| {
                    catalog.is_revoked(&installed.package.id, &installed.package.version)
                }),
                compatible: installed.compatible(self.platform, &self.version),
                trusted: catalog
                    .as_ref()
                    .is_some_and(|catalog| installed.trusted_by(catalog)),
                installed,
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
    fn trusted_by(&self, catalog: &Catalog) -> bool {
        catalog
            .plugins
            .iter()
            .find(|entry| entry.id == self.package.id)
            .and_then(|entry| {
                entry
                    .releases
                    .iter()
                    .find(|release| release.version == self.package.version)
            })
            .is_some_and(|signed| {
                self.entry.releases.iter().any(|release| {
                    release.version == signed.version && release.sha256 == signed.sha256
                })
            })
    }

    fn compatible(&self, platform: Platform, version: &Version) -> bool {
        self.entry.releases.iter().any(|release| {
            release.version == self.package.version && release.compatible(platform, version)
        })
    }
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

fn advances_catalog(
    previous: Option<&VerifiedCatalog>,
    candidate: &Catalog,
    payload: &[u8],
) -> bool {
    previous.is_none_or(
        |previous| match candidate.revision.cmp(&previous.catalog.revision) {
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal => payload == previous.payload,
            std::cmp::Ordering::Greater => previous
                .catalog
                .revoked
                .iter()
                .all(|entry| candidate.revoked.contains(entry)),
        },
    )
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
