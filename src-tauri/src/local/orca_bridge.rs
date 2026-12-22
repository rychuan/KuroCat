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

fn status_arguments(dir: &Path) -> Vec<String> {
    ["plugin", "dev", "request"]
        .into_iter()
        .map(str::to_string)
        .chain([dir.to_string_lossy().to_string(), "status".to_string(), "--json".to_string()])
        .collect()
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

fn parse_success_output(stdout: &str, stderr: &str, base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    for text in [stdout, stderr] {
        if let Ok(value) = serde_json::from_str::<Value>(text.trim()) {
            return parse_status_value(&value, base);
        }
    }
    error_status(base, "invalid_response")
}

fn cli_missing_status(mut base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    base.availability = BridgeAvailability::CliMissing;
    base.message = "cli_missing".to_string();
    base
}

fn query_status(dir: &Path, base: OrcaBridgeStatus) -> OrcaBridgeStatus {
    let args = status_arguments(dir);
    let mut candidates = vec!["orca".to_string()];
    if cfg!(target_os = "macos") {
        candidates.push(BUNDLED_ORCA_CLI.to_string());
    }
    for program in candidates {
        let spawned = Command::new(program)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        let child = match spawned {
            Ok(child) => child,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(_) => return error_status(base, "spawn_failed"),
        };
        let Some(output) = wait_with_deadline(child, STATUS_TIMEOUT) else {
            return error_status(base, "timeout");
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        if output.status.success() {
            return parse_success_output(&stdout, &stderr, base);
        }
        return classify_error(base, &stdout, &stderr);
    }
    cli_missing_status(base)
}

fn status_blocking() -> OrcaBridgeStatus {
    query_status(&plugin_dir(), current_base())
}

#[tauri::command]
pub async fn local_orca_bridge_status() -> OrcaBridgeStatus {
    tauri::async_runtime::spawn_blocking(status_blocking)
        .await
        .unwrap_or_else(|_| error_status(current_base(), "task_failed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> OrcaBridgeStatus {
        base_status("0.2.8".to_string(), Some("0.2.8".to_string()))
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
        let args = status_arguments(Path::new("/tmp/Kuro Cat/Orca bridge"));
        assert_eq!(args, [
            "plugin", "dev", "request", "/tmp/Kuro Cat/Orca bridge", "status", "--json"
        ]);
        assert_eq!(args.len(), 6, "the path is one argv entry; no shell is involved");
    }

    #[test]
    fn real_status_reply_parses_scope_focus_and_versions() {
        let value = serde_json::json!({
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
        });
        let status = parse_status_value(&value, base());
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
        let invalid = parse_success_output("not json", "", base());
        assert_eq!(invalid.availability, BridgeAvailability::Error);
        assert_eq!(invalid.message, "invalid_response");
        let incomplete = parse_status_value(
            &serde_json::json!({"result": {"name": "status", "result": {"ok": true}}}),
            base(),
        );
        assert_eq!(incomplete.availability, BridgeAvailability::Error);
        assert_eq!(incomplete.message, "invalid_response");
    }
}
