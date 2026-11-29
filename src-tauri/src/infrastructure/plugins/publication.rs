use super::schema::{CATALOG_LIMIT, verify_catalog, verify_current_catalog, verify_envelope};
use super::{PluginError, PluginRegistry, VerifiedCatalog, read_limited, time_now, write_atomic};
use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::future::{join, join_all};
use serde::Deserialize;

const LEGACY: &str = "catalog.json";
const CURRENT: &str = "catalog-v2.json";
const TRUST: &str = "trust.json";
const TRUST_LIMIT: usize = 4096;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Format {
    Legacy,
    Current,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TrustStatement {
    schema_version: u8,
    epoch: u64,
    public_key: String,
}

struct Trust {
    epoch: u64,
    key: [u8; 32],
    envelope: Vec<u8>,
}

impl Trust {
    fn verify(bytes: Vec<u8>, root: &[u8; 32]) -> Option<Self> {
        let statement: TrustStatement =
            serde_json::from_slice(&verify_envelope(&bytes, root)?).ok()?;
        let key: [u8; 32] = STANDARD
            .decode(statement.public_key)
            .ok()?
            .try_into()
            .ok()?;
        (statement.schema_version == 1
            && (1..=MAX_SAFE_INTEGER).contains(&statement.epoch)
            && &key != root)
            .then_some(Self {
                epoch: statement.epoch,
                key,
                envelope: bytes,
            })
    }
}

#[derive(Default)]
struct CachedPublication {
    trust: Option<Trust>,
    catalog: Option<VerifiedCatalog>,
    requires_recovery: bool,
}

impl PluginRegistry {
    pub(super) fn cached_catalog(&self) -> Option<VerifiedCatalog> {
        self.cached_publication().catalog
    }

    fn cached_publication(&self) -> CachedPublication {
        let trust_path = self.path.join(TRUST);
        // A damaged or downgraded cache cannot reactivate the legacy key.
        let requires_recovery = trust_path.exists();
        let trust = self
            .recovery_key
            .as_ref()
            .and_then(|root| Trust::verify(read_limited(&trust_path, TRUST_LIMIT)?, root));
        let current = if requires_recovery && trust.is_none() {
            None
        } else {
            read_limited(&self.path.join(CURRENT), CATALOG_LIMIT)
                .and_then(|bytes| self.verify_publication(&bytes, Format::Current, trust.as_ref()))
        };
        let legacy = (!requires_recovery)
            .then(|| self.path.join(LEGACY))
            .and_then(|path| read_limited(&path, CATALOG_LIMIT))
            .and_then(|bytes| self.verify_publication(&bytes, Format::Legacy, None));
        let catalog = match (legacy, current) {
            (Some(legacy), Some(current)) if !advances_catalog(Some(&legacy), &current) => {
                Some(legacy)
            }
            (_, Some(current)) => Some(current),
            (legacy, None) => legacy,
        };
        CachedPublication {
            trust,
            catalog,
            requires_recovery,
        }
    }

    fn verify_publication(
        &self,
        bytes: &[u8],
        format: Format,
        trust: Option<&Trust>,
    ) -> Option<VerifiedCatalog> {
        let key = trust.map(|trust| &trust.key).or(self.key.as_ref())?;
        let (catalog, payload) = match format {
            Format::Legacy if trust.is_none() => verify_catalog(bytes, key)?,
            Format::Legacy => return None,
            Format::Current => {
                verify_current_catalog(bytes, key, trust.map_or(0, |trust| trust.epoch))?
            }
        };
        Some(VerifiedCatalog {
            catalog,
            payload,
            format,
        })
    }

    pub(super) async fn refresh_publication(
        &self,
    ) -> Result<(Option<VerifiedCatalog>, bool), PluginError> {
        let cached = self.cached_publication();
        if self.key.is_none() {
            return Ok((cached.catalog, false));
        }
        let prior_epoch = cached.trust.as_ref().map_or(0, |trust| trust.epoch);
        let trust = self.refresh_trust(cached.trust).await?;
        let epoch = trust.as_ref().map_or(0, |trust| trust.epoch);
        let changed_epoch = epoch > prior_epoch;
        if cached.requires_recovery && trust.is_none() {
            return Ok((None, false));
        }
        let prior = if changed_epoch { None } else { cached.catalog };
        if let Some(trust) = trust.as_ref().filter(|_| changed_epoch) {
            // Commit the new trust before looking for a catalog. Losing one
            // origin or a restart between the two requests cannot revive a retired key.
            write_atomic(&self.path.join(TRUST), &trust.envelope)
                .map_err(|_| PluginError::Storage)?;
        }

        let responses = join_all(self.origins.iter().map(|origin| async move {
            let current = self.fetch(origin, CURRENT, CATALOG_LIMIT);
            let legacy = async {
                if epoch == 0 {
                    self.fetch(origin, LEGACY, CATALOG_LIMIT).await
                } else {
                    None
                }
            };
            join(current, legacy).await
        }))
        .await;

        let now = time_now();
        let mut selected: Option<(VerifiedCatalog, Vec<u8>)> = None;
        for (current, legacy) in responses {
            for (format, bytes) in [(Format::Current, current), (Format::Legacy, legacy)] {
                let Some(bytes) = bytes else { continue };
                let Some(candidate) = self.verify_publication(&bytes, format, trust.as_ref())
                else {
                    continue;
                };
                if candidate.catalog.expires_at <= now
                    || !advances_catalog(prior.as_ref(), &candidate)
                {
                    continue;
                }
                if selected.as_ref().is_none_or(|(accepted, _)| {
                    advances_catalog(Some(accepted), &candidate)
                        && (candidate.catalog.revision > accepted.catalog.revision
                            || (candidate.format == Format::Current
                                && accepted.format == Format::Legacy))
                }) {
                    selected = Some((candidate, bytes));
                }
            }
        }
        let Some((catalog, bytes)) = selected else {
            return Ok((prior, false));
        };
        if prior
            .as_ref()
            .is_none_or(|previous| previous.payload != catalog.payload)
        {
            let name = match catalog.format {
                Format::Current => CURRENT,
                Format::Legacy => LEGACY,
            };
            write_atomic(&self.path.join(name), &bytes).map_err(|_| PluginError::Storage)?;
        }
        Ok((Some(catalog), true))
    }

    async fn refresh_trust(&self, cached: Option<Trust>) -> Result<Option<Trust>, PluginError> {
        let Some(root) = self.recovery_key.as_ref() else {
            return Ok(cached);
        };
        let mut statements: Vec<_> = join_all(
            self.origins
                .iter()
                .map(|origin| self.fetch(origin, TRUST, TRUST_LIMIT)),
        )
        .await
        .into_iter()
        .flatten()
        .filter_map(|bytes| Trust::verify(bytes, root))
        .collect();
        statements.extend(cached);
        let Some(latest) = statements.iter().map(|statement| statement.epoch).max() else {
            return Ok(None);
        };
        let mut active = statements
            .into_iter()
            .filter(|statement| statement.epoch == latest);
        let selected = active.next().ok_or(PluginError::Unavailable)?;
        if active.any(|statement| statement.key != selected.key) {
            return Err(PluginError::Unavailable);
        }
        Ok(Some(selected))
    }
}

fn advances_catalog(previous: Option<&VerifiedCatalog>, candidate: &VerifiedCatalog) -> bool {
    previous.is_none_or(|previous| {
        match candidate.catalog.revision.cmp(&previous.catalog.revision) {
            std::cmp::Ordering::Less => false,
            std::cmp::Ordering::Equal if previous.format == candidate.format => {
                candidate.payload == previous.payload
            }
            std::cmp::Ordering::Equal => {
                candidate.format == Format::Current
                    && serde_json::to_vec(&candidate.catalog).ok()
                        == serde_json::to_vec(&previous.catalog).ok()
            }
            std::cmp::Ordering::Greater => previous
                .catalog
                .revoked
                .iter()
                .all(|entry| candidate.catalog.revoked.contains(entry)),
        }
    })
}
