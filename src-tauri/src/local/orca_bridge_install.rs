//! LOCAL FORK — the app side of the Orca bridge: writing the plugin copy Orca loads, and the
//! rule that makes the hook CLI and stdio MCP server yield to that plugin inside an Orca agent.
//!
//! This used to live in `mcp.rs`, which upstream rewrites every release; see LOCAL_FORK.md.

use crate::mcp::{post_loopback_json, AgentCompanionEvent};

/// Materializes the Orca bridge plugin — a headless `trusted-worker` Orca plugin that claims no
/// panel — inside KuroCat's app data directory, so an installed app can hand Orca a loadable
/// folder without a source checkout. Orca transpiles the TypeScript when it loads the folder, so
/// the tree is the manifest plus every runtime `.ts` under `src` (tests excluded).
///
/// Next to those files it writes `.install-stamp`, the only machine-checkable answer to "is the
/// copy Orca is loading the same bytes as this checkout, and which version is it":
/// `scripts/verify-installed-bridge.mjs` reads that stamp after an install, and
/// `scripts/test-orca-bridge-install.mjs` pins the shape of this function (the embedded set must
/// equal the plugin's on-disk runtime set, so a new runtime file nobody added to `PAYLOADS` fails a
/// test instead of silently never being shipped). Do not hand-edit a stamp: the next start
/// overwrites it, and an edit is exactly the drift the verifier reports.
///
/// Returns the plugin folder, or `None` when it cannot be written.
pub fn ensure_orca_bridge_plugin() -> Option<std::path::PathBuf> {
    // Every file the plugin needs at runtime, relative to the install folder, and embedded so an
    // installed app needs no source tree. The order is load-bearing: it is the order the stamp's
    // hash covers (manifest first, then `src/` by file name).
    const PAYLOADS: [(&str, &str); 3] = [
        (
            "orca-plugin.json",
            include_str!("../../../orca-plugin/kurocat-bridge/orca-plugin.json"),
        ),
        (
            "src/kurocat.ts",
            include_str!("../../../orca-plugin/kurocat-bridge/src/kurocat.ts"),
        ),
        (
            "src/worker.ts",
            include_str!("../../../orca-plugin/kurocat-bridge/src/worker.ts"),
        ),
    ];
    // Read by `scripts/verify-installed-bridge.mjs`; explained in
    // `orca-plugin/kurocat-bridge/README.md` under "Verified install".
    const STAMP_NAME: &str = ".install-stamp";

    // The version is whatever the embedded manifest says — one source, so a stamp can never claim a
    // version the manifest does not carry.
    let version = serde_json::from_str::<serde_json::Value>(PAYLOADS[0].1)
        .ok()?
        .get("version")?
        .as_str()?
        .to_string();

    let plugin_dir = install_dir();
    std::fs::create_dir_all(&plugin_dir).ok()?;

    // Orca reloads a development folder whenever a file in it changes, so only rewrite a file whose
    // bytes actually differ: restarting the pet must not look like an edit in Orca's plugin log.
    // A file that does change is written beside its target and renamed over it, so the watcher
    // never reads a half-written file; and a failed write is reported, not swallowed.
    let write_if_changed = |path: &std::path::Path, content: &str| -> std::io::Result<()> {
        let same = std::fs::read(path)
            .map(|current| current == content.as_bytes())
            .unwrap_or(false);
        if same {
            return Ok(());
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let staging = path.with_extension("staging");
        std::fs::write(&staging, content)?;
        std::fs::rename(&staging, path)
    };

    for (name, body) in PAYLOADS {
        write_if_changed(&plugin_dir.join(name), body).ok()?;
    }

    // One identity for the whole tree: the payload bytes in `PAYLOADS` order, joined by a NUL byte
    // (no source file contains one) so two different file sets cannot hash the same. The verifier
    // recomputes this from the checkout with the same recipe.
    let mut hashed = Vec::new();
    for (index, (_, body)) in PAYLOADS.iter().enumerate() {
        if index > 0 {
            hashed.push(0);
        }
        hashed.extend_from_slice(body.as_bytes());
    }
    let stamp = format!(
        "# KuroCat Orca bridge install stamp — written by ensure_orca_bridge_plugin() in src-tauri/src/local/orca_bridge_install.rs.\n\
         # Field order and hash recipe are mirrored in scripts/verify-installed-bridge.mjs.\n\
         # sha256 covers, in this order and joined by one NUL byte: {}.\n\
         # Do not edit by hand: the next app start rewrites it, and a hand edit is the drift the verifier reports.\n\
         version={version}\n\
         sha256={}\n",
        PAYLOADS.iter().map(|(name, _)| *name).collect::<Vec<_>>().join(", "),
        crate::updater::sha256_hex(&hashed)
    );
    write_if_changed(&plugin_dir.join(STAMP_NAME), &stamp).ok()?;

    Some(plugin_dir)
}

/// Where the plugin copy lives: inside the app's own data directory, so an installed app can
/// hand Orca a loadable folder. A test never writes there: Orca dev-loads that folder, and a
/// checkout newer than the installed app would otherwise put sources in it that the app did not
/// ship (found in the audit of local/5.3.1-2).
#[cfg(not(test))]
fn install_dir() -> std::path::PathBuf {
    crate::config::app_data_dir()
        .join("orca-plugin")
        .join("kurocat-bridge")
}

#[cfg(test)]
thread_local! {
    static TEST_INSTALL_DIR: std::cell::RefCell<Option<std::path::PathBuf>> = const { std::cell::RefCell::new(None) };
}

/// A scratch folder under the system temp directory; a test may point it somewhere else.
#[cfg(test)]
fn install_dir() -> std::path::PathBuf {
    TEST_INSTALL_DIR
        .with(|dir| dir.borrow().clone())
        .unwrap_or_else(|| std::env::temp_dir().join("kurocat-orca-bridge-install-test"))
}

#[cfg(test)]
fn point_install_dir_at(dir: std::path::PathBuf) {
    TEST_INSTALL_DIR.with(|slot| *slot.borrow_mut() = Some(dir));
}

/// Environment variables Orca sets on an agent it launched: a terminal agent gets
/// `ORCA_PANE_KEY`, a chat agent (pi / hermes in an Orca chat tab) has no terminal and instead
/// gets `ORCA_STRUCTURED_SESSION` plus `ORCA_AGENT_SESSION_ID`.
const ORCA_AGENT_ENV_MARKERS: [&str; 3] =
    ["ORCA_PANE_KEY", "ORCA_STRUCTURED_SESSION", "ORCA_AGENT_SESSION_ID"];

/// Whether any Orca agent marker is present, given a lookup function so tests do not have to
/// mutate the process environment. A blank value counts as absent.
pub(crate) fn has_orca_agent_marker(lookup: impl Fn(&str) -> Option<String>) -> bool {
    ORCA_AGENT_ENV_MARKERS
        .iter()
        .any(|key| lookup(key).is_some_and(|value| !value.trim().is_empty()))
}

/// True when this process is running inside an agent that Orca launched, so Orca's own worker
/// plugin owns the status feed for it. Both the hook CLI and the stdio MCP server yield to that
/// plugin, otherwise one agent would put two bubbles on the island — one from its own push and
/// one from `orca-plugin/kurocat-bridge`.
pub(crate) fn in_orca_agent_environment() -> bool {
    has_orca_agent_marker(|key| std::env::var(key).ok())
}

/// Sends one agent event raised by the stdio MCP server to the pet.
///
/// Inside an Orca-launched agent the bridge plugin already reports that agent, so the MCP entry
/// yields too (see `in_orca_agent_environment`): the tool call still answers normally, it just
/// does not push a second bubble. Outside Orca the event goes to the local HTTP endpoint as
/// before.
pub(crate) fn emit_mcp_agent_event(port: u16, ev: &AgentCompanionEvent, yield_to_orca_plugin: bool) {
    if yield_to_orca_plugin && ev.kind != "plate" {
        return;
    }
    if let Ok(val) = serde_json::to_value(ev) {
        let _ = post_loopback_json(port, "/agent/event", &val);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    #[test]
    fn orca_agent_markers_are_recognised_and_blank_values_ignored() {
        let only = |pairs: Vec<(&'static str, &'static str)>| {
            move |key: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == key)
                    .map(|(_, v)| (*v).to_string())
            }
        };
        // Outside Orca nothing is set.
        assert!(!has_orca_agent_marker(only(vec![])));
        // A terminal pane.
        assert!(has_orca_agent_marker(only(vec![(
            "ORCA_PANE_KEY",
            "9f93690b-903b-4e9f-b99b-ebf856c3149a:6d267c39-b9eb-4404-83ff-5377cfeca6f3"
        )])));
        // A chat tab, which has no terminal id.
        assert!(has_orca_agent_marker(only(vec![("ORCA_STRUCTURED_SESSION", "1")])));
        assert!(has_orca_agent_marker(only(vec![(
            "ORCA_AGENT_SESSION_ID",
            "d01966c0-fec6-4b9f-9656-dd08d4724f24"
        )])));
        // An empty marker is what a shell with `ORCA_PAIRING_CODE=` looks like: not a marker.
        assert!(!has_orca_agent_marker(only(vec![("ORCA_PANE_KEY", "")])));
        assert!(!has_orca_agent_marker(only(vec![("ORCA_STRUCTURED_SESSION", "   ")])));
        // Unrelated Orca variables never make KuroCat go quiet.
        assert!(!has_orca_agent_marker(only(vec![
            ("ORCA_CLI_BIN_DIR", "/Applications/Orca.app/Contents/Resources/bin"),
            ("ORCA_PAIRING_CODE", ""),
            ("ORCA_USER_DATA_PATH", "/Users/me/Library/Application Support/orca")
        ])));
    }

    /// The plugin copy the tests write is a scratch folder, never the one Orca dev-loads.
    #[test]
    fn tests_never_write_into_the_folder_orca_loads() {
        let dir = install_dir();
        assert!(dir.starts_with(std::env::temp_dir()), "tests would write to {}", dir.display());
    }

    /// A folder that cannot be written to must be reported as a failure. The caller then logs
    /// "copy unchanged" instead of handing out a folder that was never written.
    #[test]
    fn an_unwritable_folder_is_reported_not_feigned() {
        let base = std::env::temp_dir().join(format!("kurocat-bridge-readonly-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("orca-plugin")).expect("scratch parent");
        let dir = base.join("orca-plugin").join("kurocat-bridge");
        std::fs::create_dir(&dir).expect("scratch folder");
        let mut perms = std::fs::metadata(&dir).expect("metadata").permissions();
        use std::os::unix::fs::PermissionsExt;
        perms.set_mode(0o555);
        std::fs::set_permissions(&dir, perms).expect("make read-only");
        point_install_dir_at(dir.clone());
        assert!(ensure_orca_bridge_plugin().is_none(), "a read-only folder was reported as written");
        // Writable again, the same call succeeds and leaves nothing staged behind.
        let mut perms = std::fs::metadata(&dir).expect("metadata").permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&dir, perms).expect("make writable");
        let written = ensure_orca_bridge_plugin().expect("now it can be written");
        assert_eq!(written, dir);
        for entry in std::fs::read_dir(&dir).expect("dir").flatten() {
            assert!(!entry.file_name().to_string_lossy().ends_with("staging"), "a staged file was left behind");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn orca_bridge_plugin_materializes_a_loadable_folder() {
        // The menu's copy button hands Orca this folder, so the embedded copy must be a loadable
        // headless worker: a manifest Orca accepts plus the two sources it transpiles.
        let dir = ensure_orca_bridge_plugin().expect("orca bridge plugin should materialize");
        let manifest =
            std::fs::read_to_string(dir.join("orca-plugin.json")).expect("manifest readable");
        let parsed: Value = serde_json::from_str(&manifest).expect("manifest is JSON");
        assert_eq!(parsed["manifestVersion"], json!(2));
        assert_eq!(parsed["execution"], json!("trusted-worker"));
        assert_eq!(parsed["main"], json!("src/worker.ts"));
        assert_eq!(parsed["contributes"]["events"][0]["on"], json!("agent.status.changed"));
        let worker = std::fs::read_to_string(dir.join("src").join("worker.ts")).expect("worker readable");
        assert!(worker.contains("export default function activate"));
        let bridge = std::fs::read_to_string(dir.join("src").join("kurocat.ts")).expect("bridge readable");
        assert!(bridge.contains("adapter: 'orca'"));

        // The install stamp is what `scripts/verify-installed-bridge.mjs` compares against: the
        // manifest's own version, and a hash of the bytes just written. Recomputing the recipe from
        // the files on disk must give that same digest, so the stamp describes the tree beside it.
        let stamp = std::fs::read_to_string(dir.join(".install-stamp")).expect("stamp readable");
        let version_line = format!("version={}", parsed["version"].as_str().unwrap());
        assert!(stamp.contains(&version_line), "stamp has no {version_line}: {stamp}");
        let sha = stamp
            .lines()
            .find_map(|line| line.strip_prefix("sha256="))
            .expect("stamp has a sha256= line");
        assert_eq!(sha.len(), 64, "{sha}");
        assert!(sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        let joined = [manifest.clone(), bridge, worker].join("\0");
        assert_eq!(crate::updater::sha256_hex(joined.as_bytes()), sha);
    }

    #[test]
    fn mcp_agent_events_yield_inside_orca_and_post_outside_it() {
        // The stdio MCP entry (`KuroCat --mcp`, e.g. `set_agent_status`) must not push a second
        // bubble for an agent the bridge plugin already reports, but outside Orca it must keep
        // posting exactly as before.
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind ephemeral port");
        let port = listener.local_addr().unwrap().port();
        let ev = AgentCompanionEvent {
            kind: "status".to_string(),
            status: Some("working".to_string()),
            action: None,
            source: Some("Claude".to_string()),
            session: Some("mcp-session".to_string()),
            text: Some("写代码中…".to_string()),
            tool: None,
            auto_type: Some(true),
            sound: None,
            ttl_ms: None,
            ts: 1,
            ..Default::default()
        };

        // 1) Inside an Orca-launched agent: silent.
        emit_mcp_agent_event(port, &ev, true);
        listener.set_nonblocking(true).unwrap();
        let quiet = listener.accept();
        assert!(
            quiet.is_err(),
            "the MCP entry must not post while the bridge plugin owns the feed"
        );
        assert_eq!(quiet.unwrap_err().kind(), std::io::ErrorKind::WouldBlock);

        // 2) Outside Orca: the event reaches /agent/event as before.
        listener.set_nonblocking(false).unwrap();
        let reader = std::thread::spawn({
            let listener = listener.try_clone().unwrap();
            move || {
                let (stream, _) = listener.accept().expect("one POST from the MCP entry");
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                let _ = reader.read_line(&mut request_line);
                let mut body = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let _ = reader.read_to_string(&mut body);
                let mut stream = stream;
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 10\r\nConnection: close\r\n\r\n{\"ok\":true}",
                );
                (request_line.trim().to_string(), body)
            }
        });
        emit_mcp_agent_event(port, &ev, false);
        let (request_line, body) = reader.join().expect("listener thread");
        assert!(request_line.starts_with("POST /agent/event "), "got: {request_line}");
        let posted: Value = serde_json::from_str(&body).expect("valid JSON body");
        assert_eq!(posted["kind"], json!("status"));
        assert_eq!(posted["status"], json!("working"));
        assert_eq!(posted["session"], json!("mcp-session"));
    }
}
