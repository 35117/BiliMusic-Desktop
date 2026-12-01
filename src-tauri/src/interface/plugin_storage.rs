use super::plugin_platform::{PluginHost, main_window};
use crate::{
    infrastructure::{
        database::{Database, account_session},
        plugins::{PluginError, PluginRegistry, StoragePatch, StorageRows},
    },
    plugin_runtime::PluginFailure,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::{MutexGuard, atomic::Ordering};
use tauri::{Manager, WebviewWindow};

const PAGE_SIZE: usize = 50;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum StorageOperation {
    Get {
        keys: Vec<String>,
    },
    Scan {
        prefix: String,
        cursor: Option<String>,
    },
    Commit {
        patch: StoragePatch,
    },
}

impl StorageOperation {
    fn method(&self) -> &'static str {
        match self {
            Self::Get { .. } => "storage.get",
            Self::Scan { .. } => "storage.scan",
            Self::Commit { .. } => "storage.commit",
        }
    }
}

pub(super) fn current_storage_account(db: &Database) -> Result<(String, String), PluginError> {
    let connection = db.0.lock().map_err(|_| PluginError::Storage)?;
    let session = account_session(&connection).map_err(|_| PluginError::Storage)?;
    Ok((session, account_partition(db)))
}

fn account_partition(db: &Database) -> String {
    let marker = db.1.join("active-profile");
    let uid = std::fs::read_to_string(marker).unwrap_or_default();
    let uid = if !uid.is_empty() && uid.len() <= 20 && uid.bytes().all(|byte| byte.is_ascii_digit())
    {
        uid.as_str()
    } else {
        "guest"
    };
    format!("account:{uid}")
}

pub(super) fn lock_storage_account<'a>(
    db: &'a Database,
    expected: &str,
) -> Result<MutexGuard<'a, rusqlite::Connection>, PluginError> {
    let connection = db.0.lock().map_err(|_| PluginError::Storage)?;
    if account_session(&connection).map_err(|_| PluginError::Storage)? != expected {
        return Err(PluginError::StaleContext);
    }
    Ok(connection)
}

#[tauri::command]
pub async fn plugin_storage(
    window: WebviewWindow,
    request: String,
    partition: String,
    operation: StorageOperation,
    legacy: Option<StorageRows>,
) -> Result<Value, PluginFailure> {
    main_window(&window)?;
    let host = window.state::<PluginHost>();
    let registry = window.state::<PluginRegistry>();
    let database = window.state::<Database>();
    let method = operation.method();
    let owner = host.pending_owner(&request, method)?;
    let (digest, grants) = owner.storage_identity();
    let (account, expected_partition) =
        current_storage_account(&database).map_err(storage_failure)?;
    if account != owner.account() {
        return Err(storage_failure(PluginError::StaleContext));
    }
    if partition != "device" && partition != expected_partition {
        let approved = partition
            .strip_prefix("connection:")
            .and_then(|value| value.split_once(':'))
            .is_some_and(|(provider, _)| {
                grants.iter().any(|grant| {
                    grant.name == "accounts.connect"
                        && grant
                            .scope
                            .as_ref()
                            .and_then(|scope| scope["providers"].as_array())
                            .is_some_and(|providers| {
                                providers
                                    .iter()
                                    .any(|value| value.as_str() == Some(provider))
                            })
                })
            });
        if !approved {
            return Err(storage_failure(PluginError::PermissionRequired));
        }
    }
    registry
        .access_private(
            &owner.id,
            digest,
            grants,
            || {
                let guard = lock_storage_account(&database, owner.account())?;
                if !owner.active.load(Ordering::Acquire)
                    || host.pending_owner(&request, method).is_err()
                {
                    return Err(PluginError::StaleContext);
                }
                Ok(guard)
            },
            |storage| {
                if let Some(rows) = legacy {
                    storage.import([(partition.clone(), rows)].into())?;
                }
                match operation {
                    StorageOperation::Get { keys } => {
                        serde_json::to_value(storage.get(&partition, &keys)?)
                            .map_err(|_| PluginError::Storage)
                    }
                    StorageOperation::Scan { prefix, cursor } => {
                        let offset = cursor
                            .as_deref()
                            .unwrap_or("0")
                            .parse::<usize>()
                            .map_err(|_| PluginError::StorageInput)?;
                        let entries = storage.scan(&partition, &prefix)?;
                        let end = offset.saturating_add(PAGE_SIZE);
                        let next = (end < entries.len()).then_some(end);
                        let items: Vec<_> =
                            entries.into_iter().skip(offset).take(PAGE_SIZE).collect();
                        Ok(if let Some(next) = next {
                            json!({"items": items, "next": next.to_string()})
                        } else {
                            json!({"items": items})
                        })
                    }
                    StorageOperation::Commit { patch } => {
                        Ok(Value::String(storage.apply(&partition, patch)?))
                    }
                }
            },
        )
        .await
        .map_err(storage_failure)
}

pub(super) fn storage_failure(error: PluginError) -> PluginFailure {
    let code = match error {
        PluginError::StorageInput => "invalid_argument",
        PluginError::StorageConflict => "conflict",
        PluginError::StorageQuota => "limit_exceeded",
        PluginError::StaleContext | PluginError::NotInstalled | PluginError::Revoked => {
            "stale_context"
        }
        PluginError::PermissionRequired => "permission_denied",
        _ => "internal",
    };
    PluginFailure::new(code, error.to_string())
}
