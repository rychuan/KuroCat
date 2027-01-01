//! LOCAL FORK — embedded Orca bridge materialization and env yield logic.

use crate::mcp::{post_loopback_json, AgentCompanionEvent};

pub fn ensure_orca_bridge_plugin() -> Option<std::path::PathBuf> {
    const PAYLOADS: [(&str, &str); 3] = [
        ("orca-plugin.json", include_str!("../../../orca-plugin/kurocat-bridge/orca-plugin.json")),
        ("src/kurocat.ts", include_str!("../../../orca-plugin/kurocat-bridge/src/kurocat.ts")),
        ("src/worker.ts", include_str!("../../../orca-plugin/kurocat-bridge/src/worker.ts")),
    ];
    const STAMP_NAME: &str = ".install-stamp";

    let version = serde_json::from_str::<serde_json::Value>(PAYLOADS[0].1)
        .ok()?.get("version")?.as_str()?.to_string();

    let plugin_dir = install_dir();
    std::fs::create_dir_all(&plugin_dir).ok()?;

    let write_if_changed = |path: &std::path::Path, content: &str| -> std::io::Result<()> {
        if std::fs::read(path).is_ok_and(|c| c == content.as_bytes()) { return Ok(()); }
        if let Some(parent) = path.parent() { std::fs::create_dir_all(parent)?; }
        let staging = path.with_extension("staging");
        std::fs::write(&staging, content)?;
        std::fs::rename(&staging, path)
    };

    for (name, body) in PAYLOADS {
        write_if_changed(&plugin_dir.join(name), body).ok()?;
    }

    let mut hashed = Vec::new();
    for (index, (_, body)) in PAYLOADS.iter().enumerate() {
        if index > 0 { hashed.push(0); }
        hashed.extend_from_slice(body.as_bytes());
    }
    let stamp = format!(
        "# KuroCat Orca bridge install stamp (mirrored in scripts/verify-installed-bridge.mjs).\nversion={version}\nsha256={}\n",
        crate::updater::sha256_hex(&hashed)
    );
    write_if_changed(&plugin_dir.join(STAMP_NAME), &stamp).ok()?;
    Some(plugin_dir)
}

#[cfg(not(test))]
fn install_dir() -> std::path::PathBuf {
    crate::config::app_data_dir().join("orca-plugin").join("kurocat-bridge")
}

#[cfg(test)]
thread_local! { static TEST_INSTALL_DIR: std::cell::RefCell<Option<std::path::PathBuf>> = const { std::cell::RefCell::new(None) }; }

#[cfg(test)]
fn install_dir() -> std::path::PathBuf {
    TEST_INSTALL_DIR.with(|d| d.borrow().clone()).unwrap_or_else(|| std::env::temp_dir().join("kurocat-orca-bridge-install-test"))
}

#[cfg(test)]
fn point_install_dir_at(dir: std::path::PathBuf) { TEST_INSTALL_DIR.with(|s| *s.borrow_mut() = Some(dir)); }

const ORCA_AGENT_ENV_MARKERS: [&str; 3] = ["ORCA_PANE_KEY", "ORCA_STRUCTURED_SESSION", "ORCA_AGENT_SESSION_ID"];

pub(crate) fn has_orca_agent_marker(lookup: impl Fn(&str) -> Option<String>) -> bool {
    ORCA_AGENT_ENV_MARKERS.iter().any(|k| lookup(k).is_some_and(|v| !v.trim().is_empty()))
}

pub(crate) fn in_orca_agent_environment() -> bool {
    has_orca_agent_marker(|key| std::env::var(key).ok())
}

pub(crate) fn emit_mcp_agent_event(port: u16, ev: &AgentCompanionEvent, yield_to_orca_plugin: bool) {
    if yield_to_orca_plugin && ev.kind != "plate" { return; }
    if let Ok(val) = serde_json::to_value(ev) { let _ = post_loopback_json(port, "/agent/event", &val); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;

    #[test]
    fn env_markers_and_temp_dir_guard() {
        for (pairs, want) in [
            (&[][..], false),
            (&[("ORCA_PANE_KEY", "pane:1")][..], true),
            (&[("ORCA_STRUCTURED_SESSION", "1")][..], true),
            (&[("ORCA_AGENT_SESSION_ID", "sess-1")][..], true),
            (&[("ORCA_PANE_KEY", "")][..], false),
            (&[("ORCA_STRUCTURED_SESSION", "   ")][..], false),
            (&[("ORCA_CLI_BIN_DIR", "/Applications/Orca.app"), ("ORCA_PAIRING_CODE", "")][..], false),
        ] {
            assert_eq!(has_orca_agent_marker(|k| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| (*v).into())), want, "{pairs:?}");
        }
        assert!(install_dir().starts_with(std::env::temp_dir()));
    }

    #[test]
    fn materialize_readonly_and_stamp_hash() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("kurocat-bridge-readonly-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let dir = base.join("orca-plugin").join("kurocat-bridge");
        std::fs::create_dir_all(&dir).unwrap();
        let set_mode = |m| { let mut p = std::fs::metadata(&dir).unwrap().permissions(); p.set_mode(m); std::fs::set_permissions(&dir, p).unwrap(); };
        set_mode(0o555);
        point_install_dir_at(dir.clone());
        assert!(ensure_orca_bridge_plugin().is_none());
        set_mode(0o755);
        assert_eq!(ensure_orca_bridge_plugin().unwrap(), dir);
        for e in std::fs::read_dir(&dir).unwrap().flatten() { assert!(!e.file_name().to_string_lossy().ends_with("staging")); }

        let manifest = std::fs::read_to_string(dir.join("orca-plugin.json")).unwrap();
        let parsed: Value = serde_json::from_str(&manifest).unwrap();
        assert_eq!((&parsed["manifestVersion"], &parsed["execution"], &parsed["main"], &parsed["contributes"]["events"][0]["on"]), (&json!(2), &json!("trusted-worker"), &json!("src/worker.ts"), &json!("agent.status.changed")));
        let worker = std::fs::read_to_string(dir.join("src/worker.ts")).unwrap();
        let bridge = std::fs::read_to_string(dir.join("src/kurocat.ts")).unwrap();
        assert!(worker.contains("export default function activate") && bridge.contains("adapter: 'orca'"));
        let stamp = std::fs::read_to_string(dir.join(".install-stamp")).unwrap();
        assert!(stamp.contains(&format!("version={}", parsed["version"].as_str().unwrap())));
        let sha = stamp.lines().find_map(|l| l.strip_prefix("sha256=")).unwrap();
        assert_eq!(sha, crate::updater::sha256_hex([manifest, bridge, worker].join("\0").as_bytes()));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcp_agent_events_yield_inside_orca_and_post_outside_it() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let ev = AgentCompanionEvent {
            kind: "status".into(), status: Some("working".into()), source: Some("Claude".into()),
            session: Some("mcp-session".into()), text: Some("写代码中…".into()), auto_type: Some(true), ts: 1, ..Default::default()
        };
        emit_mcp_agent_event(port, &ev, true);
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);

        listener.set_nonblocking(false).unwrap();
        let server = std::thread::spawn({
            let l = listener.try_clone().unwrap();
            move || {
                let (mut s, _) = l.accept().unwrap();
                let mut r = BufReader::new(s.try_clone().unwrap());
                let mut req = String::new();
                let _ = r.read_line(&mut req);
                let mut line = String::new();
                while r.read_line(&mut line).unwrap_or(0) > 0 && line != "\r\n" { line.clear(); }
                let mut body = String::new();
                let _ = r.read_to_string(&mut body);
                let _ = s.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 10\r\nConnection: close\r\n\r\n{\"ok\":true}");
                (req, body)
            }
        });
        emit_mcp_agent_event(port, &ev, false);
        let (req, body) = server.join().unwrap();
        assert!(req.starts_with("POST /agent/event "));
        let posted: Value = serde_json::from_str(&body).unwrap();
        assert_eq!((&posted["kind"], &posted["status"], &posted["session"]), (&json!("status"), &json!("working"), &json!("mcp-session")));
    }
}
