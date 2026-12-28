use serde_json::Value;
use std::collections::BTreeMap;
#[cfg(test)]
use std::collections::BTreeSet;
use std::sync::OnceLock;

pub const DEFAULT_LOCALE: &str = "en-US";

#[allow(dead_code)]
pub const SHIPPED_LOCALES: [&str; 12] = [
    "zh-CN", "zh-TW", "en-US", "ja-JP", "ko-KR", "es-ES", "pt-BR", "ru-RU", "de-DE", "fr-FR", "it-IT",
    "ar-EG",
];

const RAW_ZH_CN: &str = include_str!("../../locales/zh-CN.json");
const RAW_ZH_TW: &str = include_str!("../../locales/zh-TW.json");
const RAW_EN_US: &str = include_str!("../../locales/en-US.json");
const RAW_JA_JP: &str = include_str!("../../locales/ja-JP.json");
const RAW_KO_KR: &str = include_str!("../../locales/ko-KR.json");
const RAW_ES_ES: &str = include_str!("../../locales/es-ES.json");
const RAW_PT_BR: &str = include_str!("../../locales/pt-BR.json");
const RAW_RU_RU: &str = include_str!("../../locales/ru-RU.json");
const RAW_DE_DE: &str = include_str!("../../locales/de-DE.json");
const RAW_FR_FR: &str = include_str!("../../locales/fr-FR.json");
const RAW_IT_IT: &str = include_str!("../../locales/it-IT.json");
const RAW_AR_EG: &str = include_str!("../../locales/ar-EG.json");

struct Catalogs {
    maps: BTreeMap<&'static str, BTreeMap<String, String>>,
}

fn flatten_json(prefix: &str, val: &Value, out: &mut BTreeMap<String, String>) {
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                if k == "_version" {
                    continue;
                }
                let next = if prefix.is_empty() {
                    k.clone()
                } else {
                    format!("{prefix}.{k}")
                };
                flatten_json(&next, v, out);
            }
        }
        Value::String(s) => {
            out.insert(prefix.to_string(), s.clone());
        }
        _ => {}
    }
}

fn parse_catalog(raw: &str) -> BTreeMap<String, String> {
    let val: Value = serde_json::from_str(raw).expect("embedded locale JSON must be valid");
    let mut map = BTreeMap::new();
    flatten_json("", &val, &mut map);
    map
}

fn catalogs() -> &'static Catalogs {
    static INSTANCE: OnceLock<Catalogs> = OnceLock::new();
    INSTANCE.get_or_init(|| {
        let mut maps = BTreeMap::new();
        maps.insert("zh-CN", parse_catalog(RAW_ZH_CN));
        maps.insert("zh-TW", parse_catalog(RAW_ZH_TW));
        maps.insert("en-US", parse_catalog(RAW_EN_US));
        maps.insert("ja-JP", parse_catalog(RAW_JA_JP));
        maps.insert("ko-KR", parse_catalog(RAW_KO_KR));
        maps.insert("es-ES", parse_catalog(RAW_ES_ES));
        maps.insert("pt-BR", parse_catalog(RAW_PT_BR));
        maps.insert("ru-RU", parse_catalog(RAW_RU_RU));
        maps.insert("de-DE", parse_catalog(RAW_DE_DE));
        maps.insert("fr-FR", parse_catalog(RAW_FR_FR));
        maps.insert("it-IT", parse_catalog(RAW_IT_IT));
        maps.insert("ar-EG", parse_catalog(RAW_AR_EG));
        Catalogs { maps }
    })
}

fn is_simplified_chinese(normalized: &str) -> bool {
    !normalized
        .split('-')
        .any(|sub| matches!(sub, "hant" | "tw" | "hk" | "mo"))
}

/// Strip the POSIX encoding/modifier suffixes from a locale value, leaving the bare tag:
/// `zh_CN.UTF-8` -> `zh_CN`, `sr_RS@latin` -> `sr_RS`, `C.UTF-8` -> `C`.
fn locale_base(raw: &str) -> &str {
    let trimmed = raw.trim();
    let without_encoding = trimmed.split('.').next().unwrap_or(trimmed);
    without_encoding.split('@').next().unwrap_or(without_encoding)
}

/// True when a locale value carries no language preference at all and detection must keep looking.
///
/// Besides the empty string this covers the POSIX sentinels `C`, `POSIX` and every encoding-tagged
/// spelling of them (`C.UTF-8`, `POSIX.UTF-8`, `C.utf8`, ...). They show up as `LANG` for GUI
/// bundles launched by launchd and for anything started from an agent shell, and they must never be
/// read as "this machine speaks English".
pub fn is_locale_unset(raw: &str) -> bool {
    let base = locale_base(raw);
    base.is_empty() || matches!(base.to_ascii_lowercase().as_str(), "c" | "posix")
}

/// Resolve any BCP-47 / POSIX locale tag onto one of KuroCat's 5 shipped catalogs.
pub fn resolve_locale_tag(raw: &str) -> &'static str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return DEFAULT_LOCALE;
    }
    let normalized = locale_base(trimmed).replace('_', "-").to_ascii_lowercase();
    let primary = normalized.split('-').next().unwrap_or("");
    match primary {
        "zh" => {
            if is_simplified_chinese(&normalized) {
                "zh-CN"
            } else {
                "zh-TW"
            }
        }
        "ja" => "ja-JP",
        "ko" => "ko-KR",
        "es" => "es-ES",
        "pt" => "pt-BR",
        "ru" => "ru-RU",
        "de" => "de-DE",
        "fr" => "fr-FR",
        "it" => "it-IT",
        "ar" => "ar-EG",
        "en" => "en-US",
        _ => DEFAULT_LOCALE,
    }
}

/// Everything `detect_system_locale` is allowed to look at, already read, so that the preference
/// order can be unit-tested on any host instead of only on the machine that happens to be broken.
pub struct LocaleProbe<'a> {
    /// `LC_ALL`, `LC_MESSAGES`, `LANG` in POSIX precedence order (`None` = unset / not UTF-8).
    pub env: [Option<&'a str>; 3],
    /// macOS `AppleLocale` (`defaults read -g AppleLocale`), `None` elsewhere.
    pub apple_locale: Option<&'a str>,
}

/// The order worth trusting for each platform.
///
/// macOS puts `AppleLocale` first: it is the language the person picked in System Settings, whereas
/// the POSIX environment is inherited from whoever launched the app and is routinely `C.UTF-8` for
/// bundles started by launchd or by an agent shell. Everywhere else the POSIX variables are the
/// only signal available.
pub fn ordered_locale_sources<'a>(
    probe: &LocaleProbe<'a>,
    prefer_apple_locale: bool,
) -> [Option<&'a str>; 4] {
    let env = [probe.env[0], probe.env[1], probe.env[2]];
    if prefer_apple_locale {
        [probe.apple_locale, env[0], env[1], env[2]]
    } else {
        [None, env[0], env[1], env[2]]
    }
}

/// First usable source wins; `C`/`POSIX`/empty are skipped rather than reported as English.
pub fn locale_from_ordered_sources(sources: [Option<&str>; 4]) -> &'static str {
    for candidate in sources.into_iter().flatten() {
        if !is_locale_unset(candidate) {
            return resolve_locale_tag(candidate);
        }
    }
    DEFAULT_LOCALE
}

/// Detection with the platform's own preference order applied.
pub fn locale_from_probe(probe: &LocaleProbe<'_>) -> &'static str {
    locale_from_ordered_sources(ordered_locale_sources(probe, cfg!(target_os = "macos")))
}

/// macOS `AppleLocale`, or `None` when the domain is unreadable or the value is blank.
#[cfg(target_os = "macos")]
fn read_apple_locale() -> Option<String> {
    let out = std::process::Command::new("/usr/bin/defaults")
        .args(["read", "-g", "AppleLocale"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let tag = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if tag.is_empty() {
        None
    } else {
        Some(tag)
    }
}

#[cfg(not(target_os = "macos"))]
fn read_apple_locale() -> Option<String> {
    None
}

/// Detect the operating system UI language without adding any external crates.
pub fn detect_system_locale() -> &'static str {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
        }
        let mut buf = [0u16; 85];
        let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
        if len > 1 {
            let tag = String::from_utf16_lossy(&buf[..(len as usize - 1)]);
            return resolve_locale_tag(&tag);
        }
    }

    let env: [Option<String>; 3] =
        ["LC_ALL", "LC_MESSAGES", "LANG"].map(|key| std::env::var(key).ok());
    locale_from_probe(&LocaleProbe {
        env: [env[0].as_deref(), env[1].as_deref(), env[2].as_deref()],
        apple_locale: read_apple_locale().as_deref(),
    })
}

/// Normalize the persisted user language setting (`"auto"` or one of `SHIPPED_LOCALES`).
pub fn normalize_language_setting(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("auto") {
        return "auto".to_string();
    }
    resolve_locale_tag(clean).to_string()
}

/// Resolve `"auto"` or an explicit setting into an effective shipped locale code.
pub fn effective_locale(setting: &str) -> &'static str {
    let clean = setting.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("auto") {
        detect_system_locale()
    } else {
        resolve_locale_tag(clean)
    }
}

pub fn t(locale: &str, key: &str) -> String {
    let eff = effective_locale(locale);
    let cats = catalogs();
    if let Some(val) = cats.maps.get(eff).and_then(|m| m.get(key)) {
        return val.clone();
    }
    if let Some(val) = cats.maps.get(DEFAULT_LOCALE).and_then(|m| m.get(key)) {
        return val.clone();
    }
    key.to_string()
}

pub fn tf(locale: &str, key: &str, vars: &[(&str, String)]) -> String {
    let mut text = t(locale, key);
    for (name, value) in vars {
        text = text.replace(&format!("{{{name}}}"), value);
    }
    text
}

pub fn platform_click_through_key() -> &'static str {
    if cfg!(target_os = "macos") {
        "tray.click_through_macos"
    } else {
        "tray.click_through_windows"
    }
}

pub fn platform_hover_fade_ctrl_key() -> &'static str {
    if cfg!(target_os = "macos") {
        "tray.hover_fade_ctrl_macos"
    } else {
        "tray.hover_fade_ctrl_windows"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn extract_placeholders(s: &str) -> BTreeSet<String> {
        let mut set = BTreeSet::new();
        let mut chars = s.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '{' {
                let mut name = String::new();
                while let Some(&nc) = chars.peek() {
                    chars.next();
                    if nc == '}' {
                        break;
                    }
                    name.push(nc);
                }
                if !name.is_empty() {
                    set.insert(name);
                }
            }
        }
        set
    }

    #[test]
    fn resolves_bcp47_and_zh_scripts_accurately() {
        assert_eq!(resolve_locale_tag("zh-CN"), "zh-CN");
        assert_eq!(resolve_locale_tag("zh_Hans_SG.UTF-8"), "zh-CN");
        assert_eq!(resolve_locale_tag("zh-TW"), "zh-TW");
        assert_eq!(resolve_locale_tag("zh-HK"), "zh-TW");
        assert_eq!(resolve_locale_tag("zh-Hant-MO"), "zh-TW");
        assert_eq!(resolve_locale_tag("ja_JP.UTF-8"), "ja-JP");
        assert_eq!(resolve_locale_tag("ko"), "ko-KR");
        assert_eq!(resolve_locale_tag("en-GB"), "en-US");
        assert_eq!(resolve_locale_tag("es-MX"), "es-ES");
        assert_eq!(resolve_locale_tag("pt_PT.UTF-8"), "pt-BR");
        assert_eq!(resolve_locale_tag("ru-RU"), "ru-RU");
        assert_eq!(resolve_locale_tag("de-DE"), "de-DE");
        assert_eq!(resolve_locale_tag("ar"), "ar-EG");
        assert_eq!(resolve_locale_tag("ar_SA.UTF-8"), "ar-EG");
        assert_eq!(resolve_locale_tag("fr-FR"), "fr-FR");
        assert_eq!(resolve_locale_tag("fr_CA.UTF-8"), "fr-FR");
        assert_eq!(resolve_locale_tag("it-IT"), "it-IT");
        assert_eq!(resolve_locale_tag("it_CH"), "it-IT");
        assert_eq!(resolve_locale_tag("nl-NL"), "en-US");
    }

    #[test]
    fn all_shipped_locales_have_exact_key_and_placeholder_parity() {
        let cats = catalogs();
        let base = cats.maps.get("zh-CN").expect("zh-CN catalog missing");
        let base_keys: BTreeSet<&String> = base.keys().collect();
        assert!(base_keys.len() >= 80, "expected full desktop catalog");

        for loc in SHIPPED_LOCALES {
            let map = cats.maps.get(loc).expect("shipped locale missing");
            let keys: BTreeSet<&String> = map.keys().collect();
            let missing: Vec<_> = base_keys.difference(&keys).collect();
            let extra: Vec<_> = keys.difference(&base_keys).collect();
            assert!(missing.is_empty(), "locale {loc} missing keys: {missing:?}");
            assert!(extra.is_empty(), "locale {loc} has extra keys: {extra:?}");

            for (k, base_val) in base {
                let val = &map[k];
                assert!(!val.trim().is_empty(), "locale {loc} key {k} is empty");
                assert_eq!(
                    extract_placeholders(base_val),
                    extract_placeholders(val),
                    "placeholder mismatch in {loc} key {k}"
                );
            }
        }
    }

    /// Build the probe by hand so the preference order can be exercised on any host.
    fn probe<'a>(
        prefer_apple_locale: bool,
        env: [Option<&'a str>; 3],
        apple_locale: Option<&'a str>,
    ) -> &'static str {
        let probe = LocaleProbe { env, apple_locale };
        locale_from_ordered_sources(ordered_locale_sources(&probe, prefer_apple_locale))
    }

    #[test]
    fn posix_sentinels_carry_no_language() {
        for value in [
            "",
            "   ",
            "C",
            "c",
            "C.UTF-8",
            "C.utf8",
            "POSIX",
            "posix",
            "POSIX.UTF-8",
            "POSIX.utf-8",
            // No language part at all, only an encoding suffix.
            ".UTF-8",
        ] {
            assert!(is_locale_unset(value), "{value:?} must count as unset");
        }

        for value in ["zh_CN.UTF-8", "en_US.UTF-8", "ja_JP.UTF-8", "zh-CN"] {
            assert!(!is_locale_unset(value), "{value:?} must count as a real locale");
        }
    }

    #[test]
    fn resolves_env_style_tags_including_empty_string() {
        assert_eq!(resolve_locale_tag("zh_CN.UTF-8"), "zh-CN");
        assert_eq!(resolve_locale_tag("en_US.UTF-8"), "en-US");
        assert_eq!(resolve_locale_tag("ja_JP.UTF-8@modifier"), "ja-JP");
        assert_eq!(resolve_locale_tag(""), DEFAULT_LOCALE);
        // The resolver itself still maps a sentinel to the fallback catalog; only detection is
        // expected to skip sentinels and keep looking.
        assert_eq!(resolve_locale_tag("C.UTF-8"), DEFAULT_LOCALE);
    }

    #[test]
    fn c_utf8_env_falls_through_instead_of_becoming_english() {
        // Nothing usable anywhere is still the fallback, but that is reached by falling through
        // every source rather than by misreading C.UTF-8 as an English tag.
        assert_eq!(
            probe(true, [Some("C.UTF-8"), Some("C.UTF-8"), Some("C.UTF-8")], None),
            DEFAULT_LOCALE
        );
        assert_eq!(
            probe(false, [Some("POSIX.UTF-8"), None, Some("POSIX")], None),
            DEFAULT_LOCALE
        );
    }

    #[test]
    fn sentinel_lc_all_falls_through_to_a_usable_env_var() {
        assert_eq!(
            probe(
                false,
                [Some("C.UTF-8"), Some("POSIX.UTF-8"), Some("zh_CN.UTF-8")],
                None
            ),
            "zh-CN"
        );
        assert_eq!(
            probe(false, [None, Some("POSIX.UTF-8"), Some("en_US.UTF-8")], None),
            "en-US"
        );
    }

    #[test]
    fn macos_prefers_apple_locale_over_a_c_utf8_environment() {
        // The regression from the field: LANG=C.UTF-8 in the process env while System Settings
        // says Chinese. AppleLocale must win.
        assert_eq!(
            probe(true, [Some("C.UTF-8"), Some("C.UTF-8"), Some("C.UTF-8")], Some("zh_CN\n")),
            "zh-CN"
        );
        // ...and the POSIX environment is still honoured when AppleLocale is absent or blank.
        assert_eq!(
            probe(true, [Some("C.UTF-8"), None, Some("ja_JP.UTF-8")], None),
            "ja-JP"
        );
        assert_eq!(
            probe(true, [Some("C.UTF-8"), None, Some("ja_JP.UTF-8")], Some("  ")),
            "ja-JP"
        );
        // Off macOS the same probe must ignore AppleLocale entirely.
        assert_eq!(
            probe(false, [Some("C.UTF-8"), None, Some("ko_KR.UTF-8")], Some("zh_CN")),
            "ko-KR"
        );
    }

    #[test]
    fn real_detection_only_ever_returns_a_shipped_locale() {
        let detected = detect_system_locale();
        assert!(
            SHIPPED_LOCALES.contains(&detected),
            "detected {detected:?} is not a shipped locale"
        );
    }
}
