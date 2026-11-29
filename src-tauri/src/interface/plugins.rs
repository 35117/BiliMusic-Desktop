use super::error::CommandError;
use crate::infrastructure::plugins::{MarketStats, PluginError, PluginRegistry, Rated, Snapshot};
use tauri::State;

impl From<PluginError> for CommandError {
    fn from(error: PluginError) -> Self {
        let (code, retryable) = match error {
            PluginError::Unavailable => ("plugin_market_unavailable", true),
            PluginError::Expired => ("plugin_catalog_expired", true),
            PluginError::Unconfigured => ("plugin_market_unconfigured", false),
            PluginError::Incompatible => ("plugin_incompatible", false),
            PluginError::Revoked => ("plugin_revoked", false),
            PluginError::AlreadyInstalled => ("plugin_already_installed", false),
            PluginError::InvalidPackage => ("plugin_package_invalid", true),
            PluginError::NotInstalled => ("plugin_not_installed", false),
            PluginError::Storage => ("plugin_storage_error", true),
            PluginError::InvalidRating => ("plugin_invalid_rating", false),
            PluginError::RatingUnavailable => ("plugin_rating_unavailable", true),
        };
        Self::new(code, error.to_string(), retryable)
    }
}

#[tauri::command]
pub async fn plugin_snapshot(
    registry: State<'_, PluginRegistry>,
) -> Result<Snapshot, CommandError> {
    Ok(registry.snapshot().await)
}

#[tauri::command]
pub async fn plugin_market_refresh(
    registry: State<'_, PluginRegistry>,
) -> Result<Snapshot, CommandError> {
    Ok(registry.refresh().await?)
}

#[tauri::command]
pub async fn plugin_market_stats(
    registry: State<'_, PluginRegistry>,
) -> Result<MarketStats, CommandError> {
    Ok(registry.market_stats().await)
}

#[tauri::command]
pub async fn plugin_rate(
    registry: State<'_, PluginRegistry>,
    id: String,
    score: u8,
) -> Result<Rated, CommandError> {
    Ok(registry.rate(&id, score).await?)
}

#[tauri::command]
pub async fn plugin_install(
    registry: State<'_, PluginRegistry>,
    id: String,
    version: semver::Version,
) -> Result<Snapshot, CommandError> {
    Ok(registry.install(&id, version).await?)
}

#[tauri::command]
pub async fn plugin_set_enabled(
    registry: State<'_, PluginRegistry>,
    id: String,
    enabled: bool,
) -> Result<Snapshot, CommandError> {
    Ok(registry.set_enabled(&id, enabled).await?)
}

#[tauri::command]
pub async fn plugin_uninstall(
    registry: State<'_, PluginRegistry>,
    id: String,
) -> Result<Snapshot, CommandError> {
    Ok(registry.uninstall(&id).await?)
}
