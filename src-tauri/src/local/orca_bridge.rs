use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::io::ErrorKind;
use std::io::Read;
use std::thread::JoinHandle;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const STATUS_TIMEOUT: Duration = Duration::from_millis(1_500);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(10);
const STATUS_POLL_STEP: Duration = Duration::from_millis(10);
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
    /// Stable, non-stderr summary code; the menu owns the localized presentation.
    pub(crate) message: String,
}

fn embedded_version() -> String {
    serde_json::from_str::<Value>(EMBEDDED_MANIFEST)
        .ok()
        .and_then(|manifest| manifest.get("version")?.as_str().map(str::to_string))
        .unwrap_or_else(|| "unknown".to_string())
}

fn plugin_dir() -> PathBuf {
    crate::config::app_data_dir()
        .join("orca-plugin")
        .join("kurocat-bridge")
}

fn installed_version(dir: &Path) -> Option<String> {
    let manifest = std::fs::read_to_string(dir.join("orca-plugin.json")).ok()?;
    serde_json::from_str::<Value>(&manifest)
        .ok()?
        .get("version")?
        .as_str()
        .map(str::to_string)
}

fn base_status(embedded: String, installed: Option<String>) -> OrcaBridgeStatus {
    OrcaBridgeStatus {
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

fn current_base() -> OrcaBridgeStatus {
    let dir = plugin_dir();
    base_status(embedded_version(), installed_version(&dir))
}

fn error_status(mut base: OrcaBridgeStatus, message: &str) -> OrcaBridgeStatus {
    base.availability = BridgeAvailability::Error;
    base.message = message.to_string();
    base
}

fn compare_versions(left: &str, right: &str) -> Ordering {
    let numeric = |version: &str| {
        version
            .trim()
            .trim_start_matches('v')
            .split('-')
            .next()
            .unwrap_or("")
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect::<Vec<_>>()
    };
    let left = numeric(left);
    let right = numeric(right);
    for index in 0..left.len().max(right.len()) {
        let ordering = left.get(index).unwrap_or(&0).cmp(right.get(index).unwrap_or(&0));
        if ordering != Ordering::Equal {
            return ordering;
        }
    }
    Ordering::Equal
}

fn version_message(
    embedded: &str,
    installed: Option<&str>,
    running: Option<&str>,
) -> String {
    if installed.is_some_and(|version| compare_versions(version, embedded) == Ordering::Less) {
        return "restart_cat".to_string();
    }
    if running.is_some_and(|version| compare_versions(version, embedded) == Ordering::Less) {
        return "reload_bridge".to_string();
    }
    String::new()
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum QueryTarget {
    PluginKey(String),
    Directory(PathBuf),
}

impl QueryTarget {
    fn argument(&self) -> String {
        match self {
            Self::PluginKey(key) => key.clone(),
            Self::Directory(path) => path.to_string_lossy().to_string(),
        }
    }
}

fn query_targets(manifest: &str, dir: &Path) -> Vec<QueryTarget> {
    let id = serde_json::from_str::<Value>(manifest)
        .ok()
        .and_then(|value| value.get("id")?.as_str().map(str::trim).map(str::to_string))
        .filter(|id| !id.is_empty());
    let mut targets = Vec::with_capacity(2);
    if let Some(id) = id {
        targets.push(QueryTarget::PluginKey(format!("local.{id}")));
    }
    targets.push(QueryTarget::Directory(dir.to_path_buf()));
    targets
}

fn status_arguments(target: &QueryTarget) -> Vec<String> {
    ["plugin", "dev", "request"]
        .into_iter()
        .map(str::to_string)
        .chain([target.argument(), "status".to_string(), "--json".to_string()])
        .collect()
}

fn set_scope_arguments(target: &QueryTarget, scope: &str) -> Vec<String> {
    [
        "plugin".to_string(),
        "dev".to_string(),
        "request".to_string(),
        target.argument(),
        "setScope".to_string(),
        "--data".to_string(),
        serde_json::json!({ "mode": scope }).to_string(),
        "--json".to_string(),
    ]
    .into_iter()
    .collect()
}

fn valid_scope(mode: &str) -> Option<&str> {
    match mode {
        "focused" | "all" => Some(mode),
        _ => None,
    }
}

fn is_plugin_not_found(value: &Value) -> bool {
    value.get("ok").and_then(Value::as_bool) == Some(false)
        && value.pointer("/error/code").and_then(Value::as_str) == Some("plugin_not_found")
}

fn next_query_index(targets: &[QueryTarget], index: usize, value: &Value) -> Option<usize> {
    (index == 0
        && matches!(targets.first(), Some(QueryTarget::PluginKey(_)))
        && targets.len() > 1
        && is_plugin_not_found(value))
    .then_some(1)
}

/// Waits for the child to exit by itself, up to `timeout`; `None` means it was killed instead.
fn wait_with_deadline(mut child: Child, timeout: Duration) -> Option<std::process::ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(STATUS_POLL_STEP),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Err(_) => return None,
        }
    }
}

/// Reads one pipe to its end on its own thread, so the child is never blocked on a full pipe.
fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut out);
        }
        out
    })
}

/// Runs a child to completion with both pipes drained while it runs.
///
/// The pipes have to be read while the child is alive. A child that writes more than a pipe holds
/// (64 KiB on macOS) blocks on the full pipe as long as nobody reads; it never exits, is killed at
/// the deadline, and was then reported as a timeout although it had finished its work (audit of
/// local/5.3.1-2). The readers are always joined, so they end as soon as the child is gone.
fn wait_draining(
    mut child: Child,
    timeout: Duration,
    stdout: JoinHandle<Vec<u8>>,
    stderr: JoinHandle<Vec<u8>>,
) -> Option<(std::process::ExitStatus, Vec<u8>, Vec<u8>)> {
    let status = wait_with_deadline(child, timeout);
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    status.map(|status| (status, stdout, stderr))
}

fn classify_error(mut base: OrcaBridgeStatus, stdout: &str, stderr: &str) -> OrcaBridgeStatus {
    let mut searchable = format!("{stdout}\n{stderr}").to_lowercase();
    for text in [stdout, stderr] {
        if let Ok(value) = serde_json::from_str::<Value>(text.trim()) {
            for pointer in ["/error/code", "/error/message", "/code", "/message"] {
                if let Some(text) = value.pointer(pointer).and_then(Value::as_str) {
                    searchable.push('\n');
                    searchable.push_str(&text.to_lowercase());
                }
            }
        }
    }
    if searchable.contains("unknown_method") || searchable.contains("unknown method") {
        base.availability = BridgeAvailability::StatusUnsupported;
        let action = version_message(
            &base.embedded_version,
            base.installed_version.as_deref(),
            None,
        );
        base.message = if action.is_empty() { "reload_bridge".to_string() } else { action };
        return base;
    }
    if [
        "approval_required",
        "approval required",
        "approval_stale",
        "plugin_not_found",
        "plugin_disabled",
        "not loaded",
        "not running",
        "unknown plugin",
    ]
    .iter()
    .any(|needle| searchable.contains(needle))
    {
        base.availability = BridgeAvailability::PluginUnavailable;
        base.message = "plugin_unavailable".to_string();
        return base;
    }
    error_status(base, "request_failed")
}

fn parse_status_value(value: &Value, mut base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        return classify_error(base, &value.to_string(), "");
    }
    let mut result = value.get("result").unwrap_or(value);
    for _ in 0..2 {
        if result.get("ok").and_then(Value::as_bool) == Some(false) {
            return classify_error(base, &value.to_string(), "");
        }
        if result.get("version").is_some() && result.get("scope").is_some() {
            break;
        }
        let Some(nested) = result.get("result") else {
            return error_status(base, "invalid_response");
        };
        result = nested;
    }
    if result.get("ok").and_then(Value::as_bool) == Some(false) {
        return classify_error(base, &value.to_string(), "");
    }
    let version = result.get("version").and_then(Value::as_str);
    let scope = result.get("scope").and_then(Value::as_str);
    let (Some(version), Some(scope @ ("focused" | "all"))) = (version, scope) else {
        return error_status(base, "invalid_response");
    };
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        return error_status(base, "invalid_response");
    }
    base.running_version = Some(version.to_string());
    base.scope = Some(scope.to_string());
    base.focused_workspace = result
        .get("focusedWorkspace")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    base.focused_workspace_id = result
        .get("focusedWorkspaceId")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    base.message = version_message(
        &base.embedded_version,
        base.installed_version.as_deref(),
        Some(version),
    );
    base.availability = BridgeAvailability::Ready;
    base
}

fn output_json(stdout: &str, stderr: &str) -> Option<Value> {
    [stdout, stderr]
        .into_iter()
        .find_map(|text| serde_json::from_str::<Value>(text.trim()).ok())
}

fn cli_missing_status(mut base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    base.availability = BridgeAvailability::CliMissing;
    base.message = "cli_missing".to_string();
    base
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CliOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

/// `orca` from the login `PATH` first, then the copy inside the app bundle. Shared with
/// `orca_jump.rs`, so the fallback is spelled once.
pub(crate) fn orca_cli_candidates() -> Vec<String> {
    let mut candidates = vec!["orca".to_string()];
    if cfg!(target_os = "macos") {
        candidates.push(BUNDLED_ORCA_CLI.to_string());
    }
    candidates
}

fn run_cli(
    args: &[String],
    base: OrcaBridgeStatus,
    timeout: Duration,
) -> Result<CliOutput, OrcaBridgeStatus> {
    let mut candidates = orca_cli_candidates();
    for program in candidates {
        let spawned = Command::new(program)
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let child = match spawned {
            Ok(child) => child,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(_) => return Err(error_status(base, "spawn_failed")),
        };
        return collect_output(child, timeout).ok_or_else(|| error_status(base, "timeout"));
    }
    Err(cli_missing_status(base))
}

/// Runs a spawned CLI child to the end and returns what it printed, or `None` if it had to be
/// killed at the deadline.
fn collect_output(mut child: Child, timeout: Duration) -> Option<CliOutput> {
    let (stdout, stderr) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let (status, stdout, stderr) = wait_draining(child, timeout, stdout, stderr)?;
    Some(CliOutput {
        code: status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
    })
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
        if remaining.is_zero() {
            return error_status(base, "timeout");
        }
        let output = match runner(&arguments(target), remaining) {
            Ok(output) => output,
            Err(status) => return status,
        };
        let Some(value) = output_json(&output.stdout, &output.stderr) else {
            return if output.code == 0 {
                error_status(base, "invalid_response")
            } else {
                classify_error(base, &output.stdout, &output.stderr)
            };
        };
        if next_query_index(&targets, index, &value).is_some() {
            continue;
        }
        let mut status = parse_status_value(&value, base);
        if index == 1
            && matches!(targets.first(), Some(QueryTarget::PluginKey(_)))
            && is_plugin_not_found(&value)
        {
            status.availability = BridgeAvailability::NotLoaded;
            status.message = "not_loaded".to_string();
        }
        return status;
    }
    error_status(base, "invalid_response")
}

fn request_blocking(
    dir: &Path,
    base: OrcaBridgeStatus,
    arguments: impl Fn(&QueryTarget) -> Vec<String>,
) -> OrcaBridgeStatus {
    let runner_base = base.clone();
    let mut runner = |args: &[String], timeout: Duration| run_cli(args, runner_base.clone(), timeout);
    request_with_runner(dir, base, arguments, &mut runner)
}

fn status_blocking() -> OrcaBridgeStatus {
    request_blocking(&plugin_dir(), current_base(), status_arguments)
}

fn set_scope_blocking(mode: String) -> OrcaBridgeStatus {
    let Some(scope) = valid_scope(&mode) else {
        return error_status(current_base(), "invalid_scope");
    };
    request_blocking(&plugin_dir(), current_base(), |target| {
        set_scope_arguments(target, scope)
    })
}

fn load_arguments(dir: &Path, fingerprint: Option<&str>) -> Vec<String> {
    let mut args = vec![
        "plugin".to_string(),
        "dev".to_string(),
        "load".to_string(),
        dir.to_string_lossy().to_string(),
    ];
    if let Some(fingerprint) = fingerprint {
        args.extend(["--approve".to_string(), fingerprint.to_string()]);
    }
    args.push("--json".to_string());
    args
}

fn approval_fingerprint(text: &str) -> Option<String> {
    fn allowed(byte: u8) -> bool {
        byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
    }
    let bytes = text.as_bytes();
    let mut candidates = std::collections::BTreeSet::new();
    for (start, _) in text.match_indices("ap1-") {
        if start > 0 && allowed(bytes[start - 1]) {
            continue;
        }
        let mut end = start + 4;
        while end < bytes.len() && allowed(bytes[end]) {
            end += 1;
        }
        let length = end - start;
        if (6..=256).contains(&length) {
            candidates.insert(text[start..end].to_string());
        }
    }
    if candidates.len() == 1 {
        candidates.into_iter().next()
    } else {
        None
    }
}

fn install_with_runner(
    dir: &Path,
    base: OrcaBridgeStatus,
    runner: &mut dyn FnMut(&[String], Duration) -> Result<CliOutput, OrcaBridgeStatus>,
) -> OrcaBridgeStatus {
    let preflight = request_with_runner(dir, base.clone(), status_arguments, runner);
    if preflight.availability != BridgeAvailability::NotLoaded {
        return preflight;
    }
    let output = match runner(&load_arguments(dir, None), INSTALL_TIMEOUT) {
        Ok(output) => output,
        Err(status) => return status,
    };
    if output.code == 0 {
        return request_with_runner(dir, base, status_arguments, runner);
    }
    if output.code != 3 {
        return error_status(base, "load_failed");
    }
    let Some(fingerprint) = approval_fingerprint(&format!("{}\n{}", output.stdout, output.stderr)) else {
        return error_status(base, "fingerprint_missing_or_ambiguous");
    };
    let approved = match runner(&load_arguments(dir, Some(&fingerprint)), INSTALL_TIMEOUT) {
        Ok(output) => output,
        Err(status) => return status,
    };
    if approved.code != 0 {
        return error_status(base, "approve_failed");
    }
    request_with_runner(dir, base, status_arguments, runner)
}

fn install_blocking() -> OrcaBridgeStatus {
    let dir = plugin_dir();
    let base = current_base();
    let runner_base = base.clone();
    let mut runner = |args: &[String], timeout: Duration| run_cli(args, runner_base.clone(), timeout);
    install_with_runner(&dir, base, &mut runner)
}

#[tauri::command]
pub async fn local_orca_bridge_status() -> OrcaBridgeStatus {
    tauri::async_runtime::spawn_blocking(status_blocking)
        .await
        .unwrap_or_else(|_| error_status(current_base(), "task_failed"))
}

#[tauri::command]
pub async fn local_orca_bridge_set_scope(mode: String) -> OrcaBridgeStatus {
    tauri::async_runtime::spawn_blocking(move || set_scope_blocking(mode))
        .await
        .unwrap_or_else(|_| error_status(current_base(), "task_failed"))
}

#[tauri::command]
pub async fn local_orca_bridge_install() -> OrcaBridgeStatus {
    tauri::async_runtime::spawn_blocking(install_blocking)
        .await
        .unwrap_or_else(|_| error_status(current_base(), "task_failed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> OrcaBridgeStatus {
        base_status("0.2.8".to_string(), Some("0.2.8".to_string()))
    }

    fn real_success() -> Value {
        serde_json::json!({
            "ok": true,
            "result": {
                "pluginKey": "local.kurocat-bridge",
                "name": "status",
                "result": {
                    "ok": true,
                    "scope": "focused",
                    "version": "0.2.8",
                    "focusedWorkspace": "sockeye",
                    "focusedWorkspaceId": "identity:wt2:local:66917128-a0b6-4c15-ac41-c1643faf799a"
                }
            }
        })
    }

    fn real_set_scope(scope: &str) -> Value {
        serde_json::json!({
            "ok": true,
            "result": {
                "pluginKey": "local.kurocat-bridge",
                "name": "setScope",
                "result": {
                    "ok": true,
                    "scope": scope,
                    "version": "0.2.8",
                    "focusedWorkspace": "sockeye",
                    "focusedWorkspaceId": "identity:wt2:local:66917128-a0b6-4c15-ac41-c1643faf799a"
                }
            }
        })
    }

    fn real_plugin_not_found() -> Value {
        serde_json::json!({
            "ok": false,
            "error": {
                "code": "plugin_not_found",
                "message": "That is not a loaded development plugin.",
                "data": {
                    "loaded": ["/Users/rychuan/orca/workspaces/KuroCat/sockeye/orca-plugin/kurocat-bridge"],
                    "nextSteps": ["Pass the folder or the plugin key of a development plugin, or load it first."]
                }
            }
        })
    }

    fn cli_value(code: i32, value: Value) -> CliOutput {
        CliOutput { code, stdout: value.to_string(), stderr: String::new() }
    }

    fn cli_text(code: i32, text: &str) -> CliOutput {
        CliOutput { code, stdout: text.to_string(), stderr: String::new() }
    }

    /// A child that writes far more than a pipe holds still gets to finish, and is not reported
    /// as a timeout.
    #[test]
    fn a_talkative_child_is_not_mistaken_for_a_timeout() {
        let child = Command::new("/bin/sh")
            .args(["-c", "yes | head -c 400000"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn a child that writes 400 KB");
        let started = Instant::now();
        let output = collect_output(child, Duration::from_secs(5)).expect("the child exits well inside the deadline");
        assert_eq!(output.code, 0, "exit code {}", output.code);
        assert_eq!(output.stdout.len(), 400_000, "the output was cut short");
        assert!(output.stderr.is_empty());
        assert!(started.elapsed() < Duration::from_secs(4), "took longer than the pipe problem explains");
    }

    /// A child that never exits is still killed at the deadline, and its readers end with it.
    #[test]
    fn a_stuck_child_is_still_killed_at_the_deadline() {
        let child = Command::new("/bin/sleep").arg("30").stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().expect("spawn");
        let started = Instant::now();
        let done = collect_output(child, Duration::from_millis(300));
        assert!(done.is_none(), "a child that does not exit must not be waited on past the deadline");
        assert!(started.elapsed() < Duration::from_secs(3), "the deadline is not honoured");
    }

    #[test]
    fn versions_compare_by_numeric_segments_and_drive_version_messages() {
        assert_eq!(compare_versions("0.2.10", "0.2.9"), Ordering::Greater);
        assert_eq!(compare_versions("0.2.8", "0.2.8"), Ordering::Equal);
        assert_eq!(compare_versions("0.2.7", "0.2.8"), Ordering::Less);
        assert_eq!(compare_versions("0.2.8", "0.2.8.1"), Ordering::Less);
        assert_eq!(
            version_message("0.2.10", Some("0.2.9"), Some("0.2.9")),
            "restart_cat"
        );
        assert_eq!(
            version_message("0.2.10", Some("0.2.10"), Some("0.2.9")),
            "reload_bridge"
        );
        assert_eq!(version_message("0.2.8", Some("0.2.8"), Some("0.2.8")), "");
    }

    #[test]
    fn status_arguments_keep_a_spaced_path_in_one_argv() {
        let target = QueryTarget::Directory(Path::new("/tmp/Kuro Cat/Orca bridge").to_path_buf());
        let args = status_arguments(&target);
        assert_eq!(args, [
            "plugin", "dev", "request", "/tmp/Kuro Cat/Orca bridge", "status", "--json"
        ]);
        assert_eq!(args.len(), 6, "the path is one argv entry; no shell is involved");
    }

    #[test]
    fn real_status_reply_parses_scope_focus_and_versions() {
        let status = parse_status_value(&real_success(), base());
        assert_eq!(status.availability, BridgeAvailability::Ready);
        assert_eq!(status.running_version.as_deref(), Some("0.2.8"));
        assert_eq!(status.scope.as_deref(), Some("focused"));
        assert_eq!(status.focused_workspace.as_deref(), Some("sockeye"));
        assert_eq!(
            status.focused_workspace_id.as_deref(),
            Some("identity:wt2:local:66917128-a0b6-4c15-ac41-c1643faf799a")
        );
        assert_eq!(status.message, "");
    }

    #[test]
    fn status_data_directly_under_the_first_result_still_parses() {
        let value = serde_json::json!({
            "ok": true,
            "result": {
                "ok": true,
                "scope": "all",
                "version": "0.2.8",
                "focusedWorkspace": "KuroCat › sockeye",
                "focusedWorkspaceId": "identity:wt2:local:1"
            }
        });
        let status = parse_status_value(&value, base());
        assert_eq!(status.availability, BridgeAvailability::Ready);
        assert_eq!(status.scope.as_deref(), Some("all"));
        assert_eq!(status.focused_workspace.as_deref(), Some("KuroCat › sockeye"));
    }

    #[test]
    fn plugin_key_success_does_not_query_the_directory() {
        let dir = Path::new("/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge");
        let targets = query_targets(EMBEDDED_MANIFEST, dir);
        assert_eq!(targets, [
            QueryTarget::PluginKey("local.kurocat-bridge".to_string()),
            QueryTarget::Directory(dir.to_path_buf())
        ]);
        let key_args = status_arguments(&targets[0]);
        assert_eq!(key_args[3], "local.kurocat-bridge");
        assert_eq!(next_query_index(&targets, 0, &real_success()), None);
        let status = parse_status_value(&real_success(), base());
        assert_eq!(status.availability, BridgeAvailability::Ready);
    }

    #[test]
    fn real_plugin_not_found_falls_back_to_the_directory_once() {
        let dir = Path::new("/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge");
        let targets = query_targets(EMBEDDED_MANIFEST, dir);
        assert!(is_plugin_not_found(&real_plugin_not_found()));
        assert_eq!(next_query_index(&targets, 0, &real_plugin_not_found()), Some(1));
        let path_args = status_arguments(&targets[1]);
        assert_eq!(path_args[3], dir.to_string_lossy());
        let path_success = parse_status_value(&real_success(), base());
        assert_eq!(path_success.availability, BridgeAvailability::Ready);
    }

    #[test]
    fn plugin_not_found_from_both_targets_is_not_loaded() {
        let dir = Path::new("/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge");
        let targets = query_targets(EMBEDDED_MANIFEST, dir);
        assert_eq!(next_query_index(&targets, 1, &real_plugin_not_found()), None);
        let mut calls = 0;
        let mut runner = |_: &[String], _: Duration| {
            calls += 1;
            Ok(cli_value(1, real_plugin_not_found()))
        };
        let status = request_with_runner(dir, base(), status_arguments, &mut runner);
        assert_eq!(calls, 2);
        assert_eq!(status.availability, BridgeAvailability::NotLoaded);
        assert_eq!(status.message, "not_loaded");
    }

    #[test]
    fn a_manifest_without_an_id_uses_only_the_directory() {
        let dir = Path::new("/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge");
        let targets = query_targets("{\"version\":\"0.2.8\"}", dir);
        assert_eq!(targets, [QueryTarget::Directory(dir.to_path_buf())]);
        assert_eq!(next_query_index(&targets, 0, &real_plugin_not_found()), None);
    }

    #[test]
    fn set_scope_validation_accepts_only_the_two_known_modes() {
        assert_eq!(valid_scope("focused"), Some("focused"));
        assert_eq!(valid_scope("all"), Some("all"));
        for invalid in ["", "ALL", "focused ", "everything"] {
            assert_eq!(valid_scope(invalid), None, "invalid scope must stop before spawning");
        }
    }

    #[test]
    fn set_scope_arguments_keep_json_and_a_spaced_path_as_single_argv_entries() {
        let target = QueryTarget::Directory(Path::new("/tmp/Kuro Cat/Orca bridge").to_path_buf());
        let args = set_scope_arguments(&target, "all");
        assert_eq!(args, [
            "plugin", "dev", "request", "/tmp/Kuro Cat/Orca bridge", "setScope", "--data",
            "{\"mode\":\"all\"}", "--json"
        ]);
        assert_eq!(args.len(), 8, "--data and its JSON are separate argv entries; no shell");
    }

    #[test]
    fn real_set_scope_reply_parses_and_uses_the_same_path_fallback() {
        let status = parse_status_value(&real_set_scope("focused"), base());
        assert_eq!(status.availability, BridgeAvailability::Ready);
        assert_eq!(status.scope.as_deref(), Some("focused"));
        assert_eq!(status.focused_workspace.as_deref(), Some("sockeye"));

        let targets = query_targets(EMBEDDED_MANIFEST, Path::new("/tmp/Kuro Cat/app-data"));
        assert_eq!(next_query_index(&targets, 0, &real_plugin_not_found()), Some(1));
        let path_status = parse_status_value(&real_set_scope("all"), base());
        assert_eq!(path_status.availability, BridgeAvailability::Ready);
        assert_eq!(path_status.scope.as_deref(), Some("all"));
    }

    #[test]
    fn availability_classification_distinguishes_old_unloaded_and_other_errors() {
        let old = parse_status_value(&serde_json::json!({
            "ok": false,
            "error": {
                "code": "plugin_request_failed",
                "message": "local.kurocat-bridge answered nosuchRequest with unknown_method: no panel handler named nosuchRequest",
                "data": {
                    "requestCode": "unknown_method",
                    "nextSteps": ["Register it in the worker with orca.panels.handle('nosuchRequest', …);"]
                }
            }
        }), base());
        assert_eq!(old.availability, BridgeAvailability::StatusUnsupported);
        assert_eq!(old.message, "reload_bridge");

        let unloaded = classify_error(base(), "", "{\"ok\":false,\"error\":{\"code\":\"approval_required\"}}");
        assert_eq!(unloaded.availability, BridgeAvailability::PluginUnavailable);

        let failed = classify_error(base(), "", "stderr with sensitive details");
        assert_eq!(failed.availability, BridgeAvailability::Error);
        assert_eq!(failed.message, "request_failed");
        assert!(!failed.message.contains("sensitive"), "raw stderr must not become UI copy");

        let cli = cli_missing_status(base());
        assert_eq!(cli.availability, BridgeAvailability::CliMissing);
        assert_eq!(cli.message, "cli_missing");
    }

    #[test]
    fn a_directory_timeout_after_key_not_found_is_not_proven_unloaded() {
        let mut calls = 0;
        let mut runner = |_: &[String], _: Duration| {
            calls += 1;
            if calls == 1 {
                Ok(cli_value(1, real_plugin_not_found()))
            } else {
                Err(error_status(base(), "timeout"))
            }
        };
        let status = request_with_runner(
            Path::new("/tmp/Kuro Cat/app-data"),
            base(),
            status_arguments,
            &mut runner,
        );
        assert_eq!(calls, 2);
        assert_eq!(status.availability, BridgeAvailability::Error);
        assert_ne!(status.availability, BridgeAvailability::NotLoaded);
    }

    #[test]
    fn install_rechecks_and_does_not_load_when_the_bridge_is_already_ready() {
        let mut calls: Vec<Vec<String>> = Vec::new();
        let mut runner = |args: &[String], _: Duration| {
            calls.push(args.to_vec());
            Ok(cli_value(0, real_success()))
        };
        let status = install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut runner);
        assert_eq!(status.availability, BridgeAvailability::Ready);
        assert_eq!(calls.len(), 1, "the fresh ready answer is enough; no load follows");
        assert_eq!(calls[0][2], "request");
    }

    #[test]
    fn directory_success_after_key_not_found_also_blocks_install() {
        let mut calls: Vec<Vec<String>> = Vec::new();
        let mut runner = |args: &[String], _: Duration| {
            calls.push(args.to_vec());
            if calls.len() == 1 {
                Ok(cli_value(1, real_plugin_not_found()))
            } else {
                Ok(cli_value(0, real_success()))
            }
        };
        let status = install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut runner);
        assert_eq!(status.availability, BridgeAvailability::Ready);
        assert_eq!(calls.len(), 2);
        assert!(calls.iter().all(|args| args[2] == "request"));
    }

    fn scripted_install(load_code: i32, load_text: &str, approve_code: i32) -> (OrcaBridgeStatus, Vec<Vec<String>>) {
        let mut loaded = false;
        let mut calls: Vec<Vec<String>> = Vec::new();
        let mut runner = |args: &[String], _: Duration| {
            calls.push(args.to_vec());
            if args[2] == "request" {
                return Ok(cli_value(0, if loaded { real_success() } else { real_plugin_not_found() }));
            }
            if args.iter().any(|arg| arg == "--approve") {
                if approve_code == 0 {
                    loaded = true;
                }
                return Ok(cli_text(approve_code, ""));
            }
            if load_code == 0 {
                loaded = true;
            }
            Ok(cli_text(load_code, load_text))
        };
        let status = install_with_runner(Path::new("/tmp/Kuro Cat/app-data"), base(), &mut runner);
        (status, calls)
    }

    #[test]
    fn install_exit_codes_zero_one_two_and_three_follow_their_distinct_paths() {
        let (loaded, calls) = scripted_install(0, "", 0);
        assert_eq!(loaded.availability, BridgeAvailability::Ready);
        assert_eq!(calls.iter().filter(|args| args[2] == "load").count(), 1);
        assert!(!calls.iter().flatten().any(|arg| arg == "--approve"));

        for code in [1, 2] {
            let (failed, calls) = scripted_install(code, "{}", 0);
            assert_eq!(failed.availability, BridgeAvailability::Error);
            assert_eq!(failed.message, "load_failed");
            assert_eq!(calls.iter().filter(|args| args[2] == "load").count(), 1);
            assert!(!calls.iter().flatten().any(|arg| arg == "--approve"));
        }

        let (approved, calls) = scripted_install(3, "rerun with --approve ap1-good_1 --json", 0);
        assert_eq!(approved.availability, BridgeAvailability::Ready);
        assert_eq!(calls.iter().filter(|args| args[2] == "load").count(), 2);
        assert_eq!(calls.iter().flatten().filter(|arg| arg.as_str() == "--approve").count(), 1);
    }

    #[test]
    fn approval_requires_exactly_one_distinct_valid_fingerprint() {
        assert_eq!(approval_fingerprint("ap1-good_1"), Some("ap1-good_1".to_string()));
        assert_eq!(
            approval_fingerprint("ap1-good_1 and ap1-good_1"),
            Some("ap1-good_1".to_string()),
            "the same candidate twice is still one"
        );
        assert_eq!(approval_fingerprint("ap1-one1 ap1-two2"), None);
        assert_eq!(approval_fingerprint("no fingerprint"), None);
        assert_eq!(approval_fingerprint("ap1-a"), None, "shorter than six is rejected");
        assert_eq!(approval_fingerprint("xap1-good"), None, "an embedded lookalike is rejected");
        assert_eq!(approval_fingerprint(&format!("ap1-{}", "x".repeat(300))), None);
        assert_eq!(
            approval_fingerprint(&format!("ap1-{}", "x".repeat(252))),
            Some(format!("ap1-{}", "x".repeat(252))),
            "256 bytes is still valid"
        );
    }

    #[test]
    fn missing_or_ambiguous_fingerprints_never_trigger_approval() {
        for output in ["no candidate", "ap1-one1 and ap1-two2"] {
            let (failed, calls) = scripted_install(3, output, 0);
            assert_eq!(failed.availability, BridgeAvailability::Error);
            assert_eq!(failed.message, "fingerprint_missing_or_ambiguous");
            assert!(!calls.iter().flatten().any(|arg| arg == "--approve"));
        }
    }

    #[test]
    fn load_arguments_keep_a_spaced_directory_and_fingerprint_as_argv_entries() {
        let args = load_arguments(Path::new("/tmp/Kuro Cat/Orca bridge"), Some("ap1-good_1"));
        assert_eq!(args, [
            "plugin", "dev", "load", "/tmp/Kuro Cat/Orca bridge", "--approve", "ap1-good_1", "--json"
        ]);
    }

    #[test]
    fn malformed_or_incomplete_success_is_not_reported_as_ready() {
        assert_eq!(output_json("not json", ""), None);
        let incomplete = parse_status_value(
            &serde_json::json!({"result": {"name": "status", "result": {"ok": true}}}),
            base(),
        );
        assert_eq!(incomplete.availability, BridgeAvailability::Error);
        assert_eq!(incomplete.message, "invalid_response");
    }
}
