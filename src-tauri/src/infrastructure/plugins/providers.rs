use super::Grant;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProviderDeclaration {
    pub id: String,
    pub title: String,
    pub contract: String,
    pub version: u16,
}

fn identifier(value: &str, limit: usize, punctuation: &[u8]) -> bool {
    let mut bytes = value.bytes();
    value.len() <= limit
        && bytes.next().is_some_and(|byte| byte.is_ascii_lowercase())
        && bytes.all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || punctuation.contains(&byte)
        })
}

pub(super) fn valid_declarations(value: &Value) -> bool {
    let Ok(declarations) = serde_json::from_value::<Vec<ProviderDeclaration>>(value.clone()) else {
        return false;
    };
    let mut ids = BTreeSet::new();
    let mut contracts = BTreeSet::new();
    !declarations.is_empty()
        && declarations.len() <= 50
        && declarations.iter().all(|provider| {
            identifier(&provider.id, 64, b"_-")
                && identifier(&provider.contract, 128, b".-_")
                && provider.version != 0
                && !provider.title.trim().is_empty()
                && provider.title.encode_utf16().count() <= 160
                && !provider.title.contains('\0')
                && ids.insert(&provider.id)
                && contracts.insert((&provider.contract, provider.version))
        })
}

pub(crate) fn permits(
    grants: &[Grant],
    permission: &str,
    contract: &str,
    provider: Option<&str>,
) -> bool {
    grants.iter().any(|grant| {
        grant.name == permission
            && grant.scope.as_ref().is_some_and(|scope| {
                scope["contracts"].as_array().is_some_and(|contracts| {
                    contracts
                        .iter()
                        .any(|value| value.as_str() == Some(contract))
                }) && provider.is_none_or(|provider| {
                    scope.get("providers").is_none_or(|allowed| {
                        allowed.as_array().is_some_and(|entries| {
                            entries.iter().any(|value| value.as_str() == Some(provider))
                        })
                    })
                })
            })
    })
}
