use super::executable_package::PermissionRequest;
use super::schema::Platform;
use std::collections::BTreeMap;

pub(super) type MinimumWebView = Option<BTreeMap<Platform, String>>;

pub(super) fn valid_minimums(
    minimums: &MinimumWebView,
    platforms: &[Platform],
    permissions: &[PermissionRequest],
) -> bool {
    minimums.as_ref().is_none_or(|minimums| {
        !minimums.is_empty()
            && minimums.iter().all(|(platform, version)| {
                platforms.contains(platform)
                    && parse_version(version).is_some()
                    && permissions
                        .iter()
                        .any(|request| request.name == "views.open" && request.applies(*platform))
            })
    })
}

fn parse_version(version: &str) -> Option<[u32; 6]> {
    let mut parts = [0; 6];
    for (index, part) in version.split('.').enumerate() {
        if part.is_empty()
            || part.len() > 9
            || (part.starts_with('0') && (index == 0 || part.len() > 1))
            || !part.bytes().all(|byte| byte.is_ascii_digit())
        {
            return None;
        }
        *parts.get_mut(index)? = part.parse().ok()?;
    }
    Some(parts)
}

pub(super) fn normalized_version(reported: &str) -> Option<&str> {
    // WebView2 can append its release channel to the active runtime version.
    let version = reported.split_ascii_whitespace().next()?;
    parse_version(version).map(|_| version)
}

pub(super) fn supports_page(
    minimums: &MinimumWebView,
    platform: Platform,
    actual: Option<&str>,
) -> bool {
    let Some(minimum) = minimums
        .as_ref()
        .and_then(|versions| versions.get(&platform))
    else {
        return true;
    };
    actual
        .and_then(parse_version)
        .zip(parse_version(minimum))
        .is_some_and(|(actual, minimum)| actual >= minimum)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_numeric_versions_only_for_the_current_platform() {
        let minimums = Some(BTreeMap::from([
            (Platform::Car, "74.0.1".into()),
            (Platform::Ios, "8615.1".into()),
            (Platform::Linux, "2.52.1".into()),
        ]));
        assert!(supports_page(&minimums, Platform::Car, Some("100")));
        assert!(supports_page(&minimums, Platform::Car, Some("74.0.1.0")));
        assert!(!supports_page(&minimums, Platform::Car, Some("74")));
        assert!(!supports_page(&minimums, Platform::Ios, None));
        assert!(supports_page(&minimums, Platform::Macos, None));
        assert!(supports_page(&minimums, Platform::Linux, Some("2.54.3")));
        assert!(supports_page(&minimums, Platform::Linux, Some("2.52.1")));
        assert!(!supports_page(&minimums, Platform::Linux, Some("2.50.12")));
        assert!(!supports_page(&minimums, Platform::Linux, None));
        assert_eq!(normalized_version("144.0.5.0 beta"), Some("144.0.5.0"));
        for invalid in ["0", "91.", "91.00", "Chromium/91", "91.0.0.0.0.0.0"] {
            assert!(normalized_version(invalid).is_none(), "{invalid}");
        }
    }
}
