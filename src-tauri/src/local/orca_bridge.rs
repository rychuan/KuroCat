use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

const STATUS_TIMEOUT: Duration = Duration::from_millis(1_500);
const STATUS_POLL_STEP: Duration = Duration::from_millis(10);
const BUNDLED_ORCA_CLI: &str = "/Applications/Orca.app/Contents/Resources/bin/orca";
const EMBEDDED_MANIFEST: &str = include_str!("../../../orca-plugin/kurocat-bridge/orca-plugin.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BridgeAvailability {
    Ready,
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

fn wait_with_deadline(mut child: Child, timeout: Duration) -> Option<Output> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return child.wait_with_output().ok(),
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

fn query_once(
    args: &[String],
    base: OrcaBridgeStatus,
    timeout: Duration,
) -> Result<Value, OrcaBridgeStatus> {
    let mut candidates = vec!["orca".to_string()];
    if cfg!(target_os = "macos") {
        candidates.push(BUNDLED_ORCA_CLI.to_string());
    }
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
        let Some(output) = wait_with_deadline(child, timeout) else {
            return Err(error_status(base, "timeout"));
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if let Some(value) = output_json(&stdout, &stderr) {
            return Ok(value);
        }
        if output.status.success() {
            return Err(error_status(base, "invalid_response"));
        }
        return Err(classify_error(base, &stdout, &stderr));
    }
    Err(cli_missing_status(base))
}

fn request_blocking(
    dir: &Path,
    base: OrcaBridgeStatus,
    arguments: impl Fn(&QueryTarget) -> Vec<String>,
) -> OrcaBridgeStatus {
    let targets = query_targets(EMBEDDED_MANIFEST, dir);
    let deadline = Instant::now() + STATUS_TIMEOUT;
    for (index, target) in targets.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return error_status(base, "timeout");
        }
        match query_once(&arguments(target), base.clone(), remaining) {
            Ok(value) => {
                if next_query_index(&targets, index, &value).is_some() {
                    continue;
                }
                return parse_status_value(&value, base);
            }
            Err(status) => return status,
        }
    }
    error_status(base, "invalid_response")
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
    fn plugin_not_found_from_both_targets_is_plugin_unavailable() {
        let dir = Path::new("/tmp/Kuro Cat/app-data/orca-plugin/kurocat-bridge");
        let targets = query_targets(EMBEDDED_MANIFEST, dir);
        assert_eq!(next_query_index(&targets, 1, &real_plugin_not_found()), None);
        let status = parse_status_value(&real_plugin_not_found(), base());
        assert_eq!(status.availability, BridgeAvailability::PluginUnavailable);
        assert_eq!(status.message, "plugin_unavailable");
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
