use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const STATUS_TIMEOUT: Duration = Duration::from_millis(1_500);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(10);
const BUNDLED_ORCA_CLI: &str = "/Applications/Orca.app/Contents/Resources/bin/orca";
const EMBEDDED_MANIFEST: &str = include_str!("../../../orca-plugin/kurocat-bridge/orca-plugin.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BridgeAvailability {
    Ready,
    NotLoaded,
    PluginUnavailable,
    CliMissing,
    StatusUnsupported,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrcaBridgeStatus {
    pub(crate) availability: BridgeAvailability,
    pub(crate) embedded_version: String,
    pub(crate) installed_version: Option<String>,
    pub(crate) running_version: Option<String>,
    pub(crate) scope: Option<String>,
    pub(crate) focused_workspace: Option<String>,
    pub(crate) focused_workspace_id: Option<String>,
    pub(crate) message: String,
}

impl OrcaBridgeStatus {
    fn new(embedded: String, installed: Option<String>) -> Self {
        Self {
            availability: BridgeAvailability::Error,
            embedded_version: embedded,
            installed_version: installed,
            running_version: None,
            scope: None,
            focused_workspace: None,
            focused_workspace_id: None,
            message: String::new(),
        }
    }
    fn current() -> Self {
        let dir = plugin_dir();
        let installed = std::fs::read_to_string(dir.join("orca-plugin.json")).ok().and_then(|s| manifest_str(&s, "version"));
        Self::new(manifest_str(EMBEDDED_MANIFEST, "version").unwrap_or_else(|| "unknown".into()), installed)
    }
    fn with(mut self, availability: BridgeAvailability, message: &str) -> Self {
        self.availability = availability;
        self.message = message.to_string();
        self
    }
}

fn manifest_str(raw: &str, key: &str) -> Option<String> {
    serde_json::from_str::<Value>(raw).ok()?.get(key)?.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn plugin_dir() -> PathBuf {
    crate::config::app_data_dir().join("orca-plugin").join("kurocat-bridge")
}

fn strs(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

fn compare_versions(left: &str, right: &str) -> Ordering {
    let parse = |v: &str| {
        v.trim().trim_start_matches('v').split('-').next().unwrap_or("")
            .split('.').map(|p| p.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>()
    };
    let (l, r) = (parse(left), parse(right));
    (0..l.len().max(r.len()))
        .map(|i| l.get(i).unwrap_or(&0).cmp(r.get(i).unwrap_or(&0)))
        .find(|o| *o != Ordering::Equal)
        .unwrap_or(Ordering::Equal)
}

fn version_message(embedded: &str, installed: Option<&str>, running: Option<&str>) -> String {
    if installed.is_some_and(|v| compare_versions(v, embedded) == Ordering::Less) { return "restart_cat".into(); }
    if running.is_some_and(|v| compare_versions(v, embedded) == Ordering::Less) { return "reload_bridge".into(); }
    String::new()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum QueryTarget { PluginKey(String), Directory(PathBuf) }

impl QueryTarget {
    fn arg(&self) -> String {
        match self { Self::PluginKey(k) => k.clone(), Self::Directory(p) => p.to_string_lossy().to_string() }
    }
}

fn query_targets(manifest: &str, dir: &Path) -> Vec<QueryTarget> {
    let mut targets = Vec::with_capacity(2);
    if let Some(id) = manifest_str(manifest, "id") { targets.push(QueryTarget::PluginKey(format!("local.{id}"))); }
    targets.push(QueryTarget::Directory(dir.to_path_buf()));
    targets
}

fn status_arguments(target: &QueryTarget) -> Vec<String> {
    strs(&["plugin", "dev", "request", &target.arg(), "status", "--json"])
}

fn set_scope_arguments(target: &QueryTarget, scope: &str) -> Vec<String> {
    strs(&["plugin", "dev", "request", &target.arg(), "setScope", "--data", &serde_json::json!({ "mode": scope }).to_string(), "--json"])
}

fn load_arguments(dir: &Path, fingerprint: Option<&str>) -> Vec<String> {
    let dir_s = dir.to_string_lossy();
    let mut args = strs(&["plugin", "dev", "load", &dir_s]);
    if let Some(fp) = fingerprint { args.extend(strs(&["--approve", fp])); }
    args.push("--json".into());
    args
}

fn valid_scope(mode: &str) -> Option<&str> {
    matches!(mode, "focused" | "all").then_some(mode)
}

fn is_plugin_not_found(value: &Value) -> bool {
    value.get("ok").and_then(Value::as_bool) == Some(false)
        && value.pointer("/error/code").and_then(Value::as_str) == Some("plugin_not_found")
}

fn next_query_index(targets: &[QueryTarget], index: usize, value: &Value) -> Option<usize> {
    (index == 0 && matches!(targets.first(), Some(QueryTarget::PluginKey(_))) && targets.len() > 1 && is_plugin_not_found(value)).then_some(1)
}

fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(mut p) = pipe { let _ = p.read_to_end(&mut out); }
        out
    })
}

fn classify_error(base: OrcaBridgeStatus, stdout: &str, stderr: &str) -> OrcaBridgeStatus {
    let mut s = format!("{stdout}\n{stderr}").to_lowercase();
    for text in [stdout, stderr] {
        if let Ok(v) = serde_json::from_str::<Value>(text.trim()) {
            for ptr in ["/error/code", "/error/message", "/code", "/message"] {
                if let Some(t) = v.pointer(ptr).and_then(Value::as_str) { s.push('\n'); s.push_str(&t.to_lowercase()); }
            }
        }
    }
    if s.contains("unknown_method") || s.contains("unknown method") {
        let action = version_message(&base.embedded_version, base.installed_version.as_deref(), None);
        let msg = if action.is_empty() { "reload_bridge" } else { &action };
        return base.with(BridgeAvailability::StatusUnsupported, msg);
    }
    if ["approval_required", "approval required", "approval_stale", "plugin_not_found", "plugin_disabled", "not loaded", "not running", "unknown plugin"]
        .iter().any(|n| s.contains(n))
    {
        return base.with(BridgeAvailability::PluginUnavailable, "plugin_unavailable");
    }
    base.with(BridgeAvailability::Error, "request_failed")
}

fn parse_status_value(value: &Value, mut base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    let mut result = value;
    for depth in 0..=2 {
        if result.get("ok").and_then(Value::as_bool) == Some(false) {
            return classify_error(base, &value.to_string(), "");
        }
        if depth > 0 && result.get("version").is_some() && result.get("scope").is_some() { break; }
        let Some(nested) = result.get("result") else { return base.with(BridgeAvailability::Error, "invalid_response"); };
        result = nested;
    }
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return if result.get("ok").and_then(Value::as_bool) == Some(false) {
            classify_error(base, &value.to_string(), "")
        } else {
            base.with(BridgeAvailability::Error, "invalid_response")
        };
    }
    let (Some(version), Some(scope @ ("focused" | "all"))) = (
        result.get("version").and_then(Value::as_str),
        result.get("scope").and_then(Value::as_str),
    ) else {
        return base.with(BridgeAvailability::Error, "invalid_response");
    };
    let opt_str = |k: &str| result.get(k).and_then(Value::as_str).filter(|t| !t.is_empty()).map(str::to_string);
    base.running_version = Some(version.into());
    base.scope = Some(scope.into());
    base.focused_workspace = opt_str("focusedWorkspace");
    base.focused_workspace_id = opt_str("focusedWorkspaceId");
    base.message = version_message(&base.embedded_version, base.installed_version.as_deref(), Some(version));
    base.availability = BridgeAvailability::Ready;
    base
}

fn output_json(stdout: &str, stderr: &str) -> Option<Value> {
    [stdout, stderr].into_iter().find_map(|t| serde_json::from_str::<Value>(t.trim()).ok())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CliOutput { code: i32, stdout: String, stderr: String }

/// `orca` from `PATH` first, then the app bundle copy (shared with `orca_jump.rs`).
pub(crate) fn orca_cli_candidates() -> &'static [&'static str] {
    if cfg!(target_os = "macos") { &["orca", BUNDLED_ORCA_CLI] } else { &["orca"] }
}

fn collect_output(mut child: Child, timeout: Duration) -> Option<CliOutput> {
    let (stdout, stderr) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let status = match crate::local::process::wait_with_deadline(&mut child, timeout) {
        crate::local::process::WaitOutcome::Exited(s) => Some(s),
        _ => None,
    };
    let (out, err) = (stdout.join().unwrap_or_default(), stderr.join().unwrap_or_default());
    status.map(|s| CliOutput {
        code: s.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out).into_owned(),
        stderr: String::from_utf8_lossy(&err).into_owned(),
    })
}

fn run_cli(args: &[String], base: OrcaBridgeStatus, timeout: Duration) -> Result<CliOutput, OrcaBridgeStatus> {
    for &program in orca_cli_candidates() {
        let child = match Command::new(program).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
            Ok(c) => c,
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(base.with(BridgeAvailability::Error, "spawn_failed")),
        };
        return collect_output(child, timeout).ok_or_else(|| base.with(BridgeAvailability::Error, "timeout"));
    }
    Err(base.with(BridgeAvailability::CliMissing, "cli_missing"))
}

fn request_with_runner(
    dir: &Path,
    base: OrcaBridgeStatus,
    arguments: impl Fn(&QueryTarget) -> Vec<String>,
    runner: &mut dyn FnMut(&[String], Duration) -> Result<CliOutput, OrcaBridgeStatus>,
) -> OrcaBridgeStatus {
    let targets = query_targets(EMBEDDED_MANIFEST, dir);
    let deadline = Instant::now() + STATUS_TIMEOUT;
    for (index, target) in targets.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() { return base.with(BridgeAvailability::Error, "timeout"); }
        let output = match runner(&arguments(target), remaining) { Ok(o) => o, Err(s) => return s };
        let Some(value) = output_json(&output.stdout, &output.stderr) else {
            return if output.code == 0 { base.with(BridgeAvailability::Error, "invalid_response") } else { classify_error(base, &output.stdout, &output.stderr) };
        };
        if next_query_index(&targets, index, &value).is_some() { continue; }
        let mut status = parse_status_value(&value, base);
        if index == 1 && matches!(targets.first(), Some(QueryTarget::PluginKey(_))) && is_plugin_not_found(&value) {
            status = status.with(BridgeAvailability::NotLoaded, "not_loaded");
        }
        return status;
    }
    base.with(BridgeAvailability::Error, "invalid_response")
}

fn with_cli_runner<T>(base: OrcaBridgeStatus, f: impl FnOnce(OrcaBridgeStatus, &mut dyn FnMut(&[String], Duration) -> Result<CliOutput, OrcaBridgeStatus>) -> T) -> T {
    let runner_base = base.clone();
    let mut runner = |args: &[String], timeout: Duration| run_cli(args, runner_base.clone(), timeout);
    f(base, &mut runner)
}

fn approval_fingerprint(text: &str) -> Option<String> {
    let allowed = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-');
    let bytes = text.as_bytes();
    let mut candidates = std::collections::BTreeSet::new();
    for (start, _) in text.match_indices("ap1-") {
        if start > 0 && allowed(bytes[start - 1]) { continue; }
        let mut end = start + 4;
        while end < bytes.len() && allowed(bytes[end]) { end += 1; }
        if (6..=256).contains(&(end - start)) { candidates.insert(text[start..end].to_string()); }
    }
    (candidates.len() == 1).then(|| candidates.into_iter().next()).flatten()
}

fn install_with_runner(
    dir: &Path,
    base: OrcaBridgeStatus,
    runner: &mut dyn FnMut(&[String], Duration) -> Result<CliOutput, OrcaBridgeStatus>,
) -> OrcaBridgeStatus {
    let preflight = request_with_runner(dir, base.clone(), status_arguments, runner);
    if preflight.availability != BridgeAvailability::NotLoaded { return preflight; }
    let output = match runner(&load_arguments(dir, None), INSTALL_TIMEOUT) { Ok(o) => o, Err(s) => return s };
    if output.code == 0 { return request_with_runner(dir, base, status_arguments, runner); }
    if output.code != 3 { return base.with(BridgeAvailability::Error, "load_failed"); }
    let Some(fp) = approval_fingerprint(&format!("{}\n{}", output.stdout, output.stderr)) else {
        return base.with(BridgeAvailability::Error, "fingerprint_missing_or_ambiguous");
    };
    let approved = match runner(&load_arguments(dir, Some(&fp)), INSTALL_TIMEOUT) { Ok(o) => o, Err(s) => return s };
    if approved.code != 0 { return base.with(BridgeAvailability::Error, "approve_failed"); }
    request_with_runner(dir, base, status_arguments, runner)
}

async fn run_blocking(f: impl FnOnce() -> OrcaBridgeStatus + Send + 'static) -> OrcaBridgeStatus {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|_| OrcaBridgeStatus::current().with(BridgeAvailability::Error, "task_failed"))
}

#[tauri::command]
pub async fn local_orca_bridge_status() -> OrcaBridgeStatus {
    run_blocking(|| with_cli_runner(OrcaBridgeStatus::current(), |b, r| request_with_runner(&plugin_dir(), b, status_arguments, r))).await
}

#[tauri::command]
pub async fn local_orca_bridge_set_scope(mode: String) -> OrcaBridgeStatus {
    run_blocking(move || {
        let base = OrcaBridgeStatus::current();
        let Some(scope) = valid_scope(&mode) else { return base.with(BridgeAvailability::Error, "invalid_scope"); };
        with_cli_runner(base, |b, r| request_with_runner(&plugin_dir(), b, |t| set_scope_arguments(t, scope), r))
    }).await
}

#[tauri::command]
pub async fn local_orca_bridge_install() -> OrcaBridgeStatus {
    run_blocking(|| with_cli_runner(OrcaBridgeStatus::current(), |b, r| install_with_runner(&plugin_dir(), b, r))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const DIR: &str = "/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge";
    const WS_ID: &str = "identity:wt2:local:66917128-a0b6-4c15-ac41-c1643faf799a";

    fn base() -> OrcaBridgeStatus { OrcaBridgeStatus::new("0.2.8".into(), Some("0.2.8".into())) }
    fn ok_reply(name: &str, scope: &str) -> Value {
        json!({ "ok": true, "result": { "pluginKey": "local.kurocat-bridge", "name": name, "result": { "ok": true, "scope": scope, "version": "0.2.8", "focusedWorkspace": "sockeye", "focusedWorkspaceId": WS_ID } } })
    }
    fn not_found() -> Value { json!({ "ok": false, "error": { "code": "plugin_not_found", "message": "not loaded" } }) }
    fn cli(code: i32, stdout: String) -> CliOutput { CliOutput { code, stdout, stderr: String::new() } }

    #[test]
    fn collect_output_drains_large_stdout_and_kills_stuck_child() {
        let talkative = Command::new("/bin/sh").args(["-c", "yes | head -c 400000"]).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let t0 = Instant::now();
        let out = collect_output(talkative, Duration::from_secs(5)).expect("exits inside deadline");
        assert_eq!((out.code, out.stdout.len(), out.stderr.is_empty()), (0, 400_000, true));
        assert!(t0.elapsed() < Duration::from_secs(4));

        let stuck = Command::new("/bin/sleep").arg("30").stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let t1 = Instant::now();
        assert!(collect_output(stuck, Duration::from_millis(300)).is_none());
        assert!(t1.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn versions_and_cli_argv_rules() {
        for (l, r, ord) in [("0.2.10", "0.2.9", Ordering::Greater), ("0.2.8", "0.2.8", Ordering::Equal), ("0.2.7", "0.2.8", Ordering::Less), ("0.2.8", "0.2.8.1", Ordering::Less)] {
            assert_eq!(compare_versions(l, r), ord, "{l} vs {r}");
        }
        assert_eq!(version_message("0.2.10", Some("0.2.9"), Some("0.2.9")), "restart_cat");
        assert_eq!(version_message("0.2.10", Some("0.2.10"), Some("0.2.9")), "reload_bridge");
        assert_eq!(version_message("0.2.8", Some("0.2.8"), Some("0.2.8")), "");

        let target = QueryTarget::Directory(Path::new("/tmp/Kuro Cat/Orca bridge").to_path_buf());
        assert_eq!(status_arguments(&target), ["plugin", "dev", "request", "/tmp/Kuro Cat/Orca bridge", "status", "--json"]);
        assert_eq!(set_scope_arguments(&target, "all"), ["plugin", "dev", "request", "/tmp/Kuro Cat/Orca bridge", "setScope", "--data", "{\"mode\":\"all\"}", "--json"]);
        assert_eq!(load_arguments(Path::new("/tmp/Kuro Cat/Orca bridge"), Some("ap1-good_1")), ["plugin", "dev", "load", "/tmp/Kuro Cat/Orca bridge", "--approve", "ap1-good_1", "--json"]);
        assert_eq!((valid_scope("focused"), valid_scope("all")), (Some("focused"), Some("all")));
        for bad in ["", "ALL", "focused ", "everything"] { assert_eq!(valid_scope(bad), None); }
    }

    #[test]
    fn parse_replies_and_error_classification() {
        let s = parse_status_value(&ok_reply("status", "focused"), base());
        assert_eq!((s.availability, s.running_version.as_deref(), s.scope.as_deref(), s.focused_workspace.as_deref(), s.focused_workspace_id.as_deref(), s.message.as_str()),
            (BridgeAvailability::Ready, Some("0.2.8"), Some("focused"), Some("sockeye"), Some(WS_ID), ""));

        let flat = parse_status_value(&json!({"ok":true,"result":{"ok":true,"scope":"all","version":"0.2.8","focusedWorkspace":"KuroCat › sockeye","focusedWorkspaceId":"id:1"}}), base());
        assert_eq!((flat.availability, flat.scope.as_deref(), flat.focused_workspace.as_deref()), (BridgeAvailability::Ready, Some("all"), Some("KuroCat › sockeye")));

        let scoped = parse_status_value(&ok_reply("setScope", "all"), base());
        assert_eq!((scoped.availability, scoped.scope.as_deref()), (BridgeAvailability::Ready, Some("all")));

        let old = parse_status_value(&json!({"ok":false,"error":{"code":"plugin_request_failed","message":"unknown_method"}}), base());
        assert_eq!((old.availability, old.message.as_str()), (BridgeAvailability::StatusUnsupported, "reload_bridge"));
        let unloaded = classify_error(base(), "", r#"{"ok":false,"error":{"code":"approval_required"}}"#);
        assert_eq!(unloaded.availability, BridgeAvailability::PluginUnavailable);
        let failed = classify_error(base(), "", "stderr with sensitive details");
        assert_eq!((failed.availability, failed.message.as_str()), (BridgeAvailability::Error, "request_failed"));
        let cli_missing = base().with(BridgeAvailability::CliMissing, "cli_missing");
        assert_eq!((cli_missing.availability, cli_missing.message.as_str()), (BridgeAvailability::CliMissing, "cli_missing"));
        assert_eq!(output_json("not json", ""), None);
        let incomplete = parse_status_value(&json!({"result":{"name":"status","result":{"ok":true}}}), base());
        assert_eq!((incomplete.availability, incomplete.message.as_str()), (BridgeAvailability::Error, "invalid_response"));
    }

    #[test]
    fn target_fallback_and_not_loaded_semantics() {
        let dir = Path::new(DIR);
        let targets = query_targets(EMBEDDED_MANIFEST, dir);
        assert_eq!(targets, [QueryTarget::PluginKey("local.kurocat-bridge".into()), QueryTarget::Directory(dir.to_path_buf())]);
        assert_eq!(next_query_index(&targets, 0, &ok_reply("status", "focused")), None);
        assert_eq!(next_query_index(&targets, 0, &not_found()), Some(1));
        assert_eq!(next_query_index(&targets, 1, &not_found()), None);
        assert_eq!(query_targets("{\"version\":\"0.2.8\"}", dir), [QueryTarget::Directory(dir.to_path_buf())]);
        assert_eq!(next_query_index(&query_targets("{\"version\":\"0.2.8\"}", dir), 0, &not_found()), None);

        let mut calls = 0;
        let mut both_missing = |_: &[String], _: Duration| { calls += 1; Ok(cli(1, not_found().to_string())) };
        let s = request_with_runner(dir, base(), status_arguments, &mut both_missing);
        assert_eq!((calls, s.availability, s.message.as_str()), (2, BridgeAvailability::NotLoaded, "not_loaded"));

        calls = 0;
        let mut dir_timeout = |_: &[String], _: Duration| {
            calls += 1;
            if calls == 1 { Ok(cli(1, not_found().to_string())) } else { Err(base().with(BridgeAvailability::Error, "timeout")) }
        };
        let s = request_with_runner(dir, base(), status_arguments, &mut dir_timeout);
        assert_eq!((calls, s.availability), (2, BridgeAvailability::Error));
    }

    fn scripted_install(load_code: i32, load_text: &str, approve_code: i32) -> (OrcaBridgeStatus, Vec<Vec<String>>) {
        let (mut loaded, mut calls) = (false, Vec::<Vec<String>>::new());
        let mut runner = |args: &[String], _: Duration| {
            calls.push(args.to_vec());
            if args[2] == "request" { return Ok(cli(0, if loaded { ok_reply("status", "focused") } else { not_found() }.to_string())); }
            if args.iter().any(|a| a == "--approve") { if approve_code == 0 { loaded = true; } return Ok(cli(approve_code, String::new())); }
            if load_code == 0 { loaded = true; }
            Ok(cli(load_code, load_text.into()))
        };
        (install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut runner), calls)
    }

    #[test]
    fn install_preflight_exit_codes_and_fingerprints() {
        let long_ok = format!("ap1-{}", "x".repeat(252));
        for (input, want) in [
            ("ap1-good_1", Some("ap1-good_1")), ("ap1-good_1 and ap1-good_1", Some("ap1-good_1")),
            ("ap1-one1 ap1-two2", None), ("no fingerprint", None), ("ap1-a", None),
            ("xap1-good", None), (long_ok.as_str(), Some(long_ok.as_str())),
        ] {
            assert_eq!(approval_fingerprint(input).as_deref(), want, "{input}");
        }
        assert_eq!(approval_fingerprint(&format!("ap1-{}", "x".repeat(300))), None);

        // Preflight ready blocks load (direct and directory fallback).
        let mut calls = Vec::<Vec<String>>::new();
        let s1 = install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut |a, _| { calls.push(a.to_vec()); Ok(cli(0, ok_reply("status", "focused").to_string())) });
        assert_eq!((s1.availability, calls.len()), (BridgeAvailability::Ready, 1));
        calls.clear();
        let s2 = install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut |a, _| {
            calls.push(a.to_vec());
            Ok(cli(if calls.len() == 1 { 1 } else { 0 }, if calls.len() == 1 { not_found() } else { ok_reply("status", "focused") }.to_string()))
        });
        assert_eq!((s2.availability, calls.len()), (BridgeAvailability::Ready, 2));
        assert!(calls.iter().all(|a| a[2] == "request"));

        let (ok0, c0) = scripted_install(0, "", 0);
        assert_eq!((ok0.availability, c0.iter().filter(|a| a[2] == "load").count()), (BridgeAvailability::Ready, 1));
        assert!(!c0.iter().flatten().any(|a| a == "--approve"));
        for code in [1, 2] {
            let (err, c) = scripted_install(code, "{}", 0);
            assert_eq!((err.availability, err.message.as_str(), c.iter().filter(|a| a[2] == "load").count()), (BridgeAvailability::Error, "load_failed", 1));
        }
        let (ok3, c3) = scripted_install(3, "rerun with --approve ap1-good_1 --json", 0);
        assert_eq!((ok3.availability, c3.iter().filter(|a| a[2] == "load").count(), c3.iter().flatten().filter(|a| a.as_str() == "--approve").count()), (BridgeAvailability::Ready, 2, 1));
        for output in ["no candidate", "ap1-one1 and ap1-two2"] {
            let (bad, c) = scripted_install(3, output, 0);
            assert_eq!((bad.availability, bad.message.as_str()), (BridgeAvailability::Error, "fingerprint_missing_or_ambiguous"));
            assert!(!c.iter().flatten().any(|a| a == "--approve"));
        }
    }
}
