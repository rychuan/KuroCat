use crate::local::hermes_acp::{
    self, stored_attachments, validate_files, ChatConfig, FileDescriptor, HermesChatState,
    HermesChatStatus, ImageAttachment, StoredMessage, StoredTool,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime};
use tauri::AppHandle;

pub(crate) const ORCA_AGENT_SESSION: &str = "sess_0c0ab07c4a70";
const READ_LIMIT: &str = "100";
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const FIRST_POLL_DELAY: Duration = Duration::from_millis(800);
const WAIT_TIMEOUT: Duration = Duration::from_secs(600);
const TEMP_RETENTION: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_TEMP_FILES: usize = 64;
const MAX_TEMP_BYTES: u64 = 128 * 1024 * 1024;
static NEXT_ACTIVE: AtomicU64 = AtomicU64::new(1);
static REFRESH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaBot {
    pub id: String,
    pub name: String,
    pub agent: String,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub specialty: Option<String>,
    #[serde(default)]
    pub chat_count: u64,
    #[serde(default)]
    pub has_home: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaChat {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub home: bool,
    #[serde(default)]
    pub closed: bool,
    #[serde(default)]
    pub last_activity_at: u64,
    #[serde(default)]
    pub last_turn_state: String,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChatNotice {
    pub code: String,
    pub message: String,
    pub can_open: bool,
}

#[derive(Clone, Debug)]
pub struct OrcaActiveRequest {
    pub id: u64,
    pub generation: u64,
    pub request_id: Option<String>,
    pub optimistic_ids: (String, String),
    pub cancel: Arc<AtomicBool>,
}

#[derive(Clone, Debug, Default)]
pub struct OrcaRuntime {
    pub bots: Vec<OrcaBot>,
    pub chats: Vec<OrcaChat>,
    pub messages: Vec<StoredMessage>,
    pub history_state: String,
    pub active: Option<OrcaActiveRequest>,
    pub notice: Option<ChatNotice>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliOutput {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliError {
    pub code: String,
    pub message: String,
}

impl CliError {
    fn new(code: &str, message: &str) -> Self {
        Self { code: code.into(), message: message.into() }
    }
}

pub trait CliRunner: Send + Sync {
    fn run(&self, args: &[String], timeout: Duration, cancel: Option<Arc<AtomicBool>>) -> Result<CliOutput, CliError>;
}

struct ProcessRunner;

fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        bytes
    })
}

fn collect(mut child: Child, timeout: Duration, cancel: Option<Arc<AtomicBool>>) -> Result<CliOutput, CliError> {
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let outcome = crate::local::process::wait_with_deadline_or_cancel(&mut child, timeout, cancel);
    let status = match outcome {
        crate::local::process::WaitOutcome::Exited(status) => status,
        crate::local::process::WaitOutcome::Cancelled => return Err(CliError::new("cancelled", "local wait cancelled")),
        crate::local::process::WaitOutcome::TimedOut => return Err(CliError::new("timed_out", "orca CLI timed out")),
        crate::local::process::WaitOutcome::HandleError => return Err(CliError::new("cli_failed", "could not wait for orca CLI")),
    };
    let out = stdout.join().unwrap_or_default();
    let err = stderr.join().unwrap_or_default();
    Ok(CliOutput {
        code: status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&out).into_owned(),
        stderr: String::from_utf8_lossy(&err).into_owned(),
    })
}

impl CliRunner for ProcessRunner {
    fn run(&self, args: &[String], timeout: Duration, cancel: Option<Arc<AtomicBool>>) -> Result<CliOutput, CliError> {
        for program in crate::local::orca_bridge::orca_cli_candidates() {
            let child = match Command::new(program)
                .args(args)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
            {
                Ok(child) => child,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(CliError::new("cli_failed", "could not start orca CLI")),
            };
            return collect(child, timeout, cancel);
        }
        Err(CliError::new("cli_missing", "orca CLI was not found"))
    }
}

fn runner() -> &'static dyn CliRunner {
    &ProcessRunner
}

fn args(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_string()).collect()
}

pub(crate) fn send_arguments(session_id: &str, text: &str) -> Vec<String> {
    vec![
        "agent".into(),
        "send".into(),
        "--id".into(),
        session_id.into(),
        format!("--text={text}"),
        "--json".into(),
    ]
}

fn output_json(output: &CliOutput) -> Option<Value> {
    [&output.stdout, &output.stderr].into_iter().find_map(|text| serde_json::from_str(text.trim()).ok())
}

fn classify_text(text: &str) -> CliError {
    let lower = text.to_ascii_lowercase();
    let code = if lower.contains("timed_out") || lower.contains("timed out") {
        "timed_out"
    } else if lower.contains("refused") && !lower.contains("connection refused") {
        "refused"
    } else if lower.contains("paused") {
        "bot_paused"
    } else if lower.contains("not running") || lower.contains("connection refused") || lower.contains("econnrefused") {
        "orca_offline"
    } else if lower.contains("fenced") {
        "fenced"
    } else if lower.contains("unproven") {
        "unproven"
    } else {
        "cli_failed"
    };
    CliError::new(code, "orca CLI request failed")
}

fn classify_value(value: &Value) -> CliError {
    if let Some(code) = value.pointer("/error/code").and_then(Value::as_str).map(str::trim).filter(|code| !code.is_empty()) {
        return CliError::new(code, "orca CLI request failed");
    }
    classify_text(&value.to_string())
}

fn result_json(output: CliOutput) -> Result<Value, CliError> {
    let Some(value) = output_json(&output) else {
        return if output.code == 0 { Err(CliError::new("invalid_response", "orca CLI returned invalid JSON")) } else { Err(classify_text(&format!("{}\n{}", output.stdout, output.stderr))) };
    };
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(classify_value(&value));
    }
    if output.code != 0 {
        return Err(classify_value(&value));
    }
    value.get("result").cloned().ok_or_else(|| CliError::new("invalid_response", "orca CLI response has no result"))
}

fn extract_send_request_id(value: &Value) -> Option<String> {
    for pointer in ["/receipt/requestId", "/mutation/requestId"] {
        if let Some(id) = value.pointer(pointer).and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()) {
            return Some(id.to_string());
        }
    }
    value.get("requestId").and_then(Value::as_str).map(str::trim).filter(|id| !id.is_empty()).map(str::to_string)
}

fn accepted_without_request_id(value: &Value) -> bool {
    value.get("status").and_then(Value::as_str) == Some("accepted") && extract_send_request_id(value).is_none()
}

fn parse_wait_output(output: CliOutput) -> Result<Value, CliError> {
    if let Some(value) = output_json(&output) {
        if value.get("ok").and_then(Value::as_bool) == Some(true) {
            if let Some(result) = value.get("result").filter(|result| result.is_object()) {
                return Ok(result.clone());
            }
        }
        if value.get("ok").and_then(Value::as_bool) == Some(false) {
            return Err(classify_value(&value));
        }
    }
    result_json(output)
}

fn wait_outcome(value: &Value) -> &str {
    value.pointer("/outcome/kind").and_then(Value::as_str)
        .or_else(|| value.pointer("/turn/outcome").and_then(Value::as_str))
        .or_else(|| value.get("outcome").and_then(Value::as_str))
        .unwrap_or("")
}

fn evaluate_wait_result(value: &Value) -> Result<(), CliError> {
    let status = value.get("status").or_else(|| value.get("state")).and_then(Value::as_str).unwrap_or("");
    let outcome = wait_outcome(value);
    if (status == "done" && outcome == "success") || status == "shared" {
        return Ok(());
    }
    let stage = value.get("stage").and_then(Value::as_str).unwrap_or("");
    let reason = value.get("reason").and_then(Value::as_str).unwrap_or("");
    let detail = if !stage.is_empty() { stage } else if !reason.is_empty() { reason } else { "未知阶段" };
    let (code, message) = match status {
        "timed_out" => ("timed_out", format!("Orca 等待超时（{detail}），可刷新或在 Orca 打开查看")),
        "refused" => ("refused", format!("Orca Bot 拒绝了本次消息（{detail}）")),
        "fenced" => ("fenced", format!("Orca 会话已被替换（{detail}），请刷新后重试")),
        "unproven" => ("unproven", format!("Orca 无法确认本次回执（{detail}），请刷新或在 Orca 打开查看")),
        _ if !outcome.is_empty() => (outcome, format!("Orca 本轮未成功完成（{outcome}）")),
        _ => ("cli_failed", "Orca 本轮未成功完成".into()),
    };
    Err(CliError { code: code.into(), message })
}

fn call(run: &dyn CliRunner, argv: Vec<String>, timeout: Duration, cancel: Option<Arc<AtomicBool>>) -> Result<Value, CliError> {
    result_json(run.run(&argv, timeout, cancel)?)
}

pub(crate) fn parse_bots(value: &Value) -> Result<Vec<OrcaBot>, CliError> {
    let entries = value.get("bots").and_then(Value::as_array).ok_or_else(|| CliError::new("invalid_response", "bot list has no bots"))?;
    Ok(entries
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.trim();
            let name = entry.get("name")?.as_str()?.trim();
            if id.is_empty() || name.is_empty() {
                return None;
            }
            Some(OrcaBot {
                id: id.into(),
                name: name.into(),
                agent: entry.get("agent").and_then(Value::as_str).unwrap_or("unknown").into(),
                paused: entry.get("paused").and_then(Value::as_bool).unwrap_or(false),
                specialty: entry.get("specialty").and_then(Value::as_str).map(str::to_string),
                chat_count: entry.pointer("/chats/count").and_then(Value::as_u64).unwrap_or(0),
                has_home: entry.pointer("/chats/home").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect())
}

pub(crate) fn parse_chats(value: &Value) -> Result<Vec<OrcaChat>, CliError> {
    let entries = value.get("chats").and_then(Value::as_array).ok_or_else(|| CliError::new("invalid_response", "bot chats has no chats"))?;
    let mut chats: Vec<OrcaChat> = entries
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.trim();
            if id.is_empty() {
                return None;
            }
            Some(OrcaChat {
                id: id.into(),
                title: entry.get("title").and_then(Value::as_str).unwrap_or("Chat").into(),
                home: entry.get("home").and_then(Value::as_bool).unwrap_or(false),
                closed: entry.get("closed").and_then(Value::as_bool).unwrap_or(false),
                last_activity_at: entry.get("lastActivityAt").and_then(Value::as_u64).unwrap_or(0),
                last_turn_state: entry.pointer("/lastTurn/state").and_then(Value::as_str).unwrap_or("").into(),
            })
        })
        .filter(|chat| !chat.closed)
        .collect();
    chats.sort_by(|a, b| b.last_activity_at.cmp(&a.last_activity_at));
    Ok(chats)
}

pub(crate) fn default_chat<'a>(chats: &'a [OrcaChat]) -> Option<&'a OrcaChat> {
    chats.iter().find(|chat| chat.home).or_else(|| chats.first())
}

fn fingerprint(session_id: &str, value: &Value, occurrence: usize) -> String {
    let mut hasher = DefaultHasher::new();
    session_id.hash(&mut hasher);
    value.to_string().hash(&mut hasher);
    occurrence.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn tool_status(state: &str) -> String {
    match state {
        "completed" | "done" => "done",
        "running" | "in_progress" => "running",
        "pending" => "pending",
        "cancelled" | "canceled" => "denied",
        "failed" | "error" => "error",
        other => other,
    }
    .into()
}

pub(crate) fn map_history(session_id: &str, value: &Value) -> Result<(Vec<StoredMessage>, String), CliError> {
    let entries = value.get("entries").and_then(Value::as_array).ok_or_else(|| CliError::new("invalid_response", "agent read has no entries"))?;
    let mut occurrences: HashMap<String, usize> = HashMap::new();
    let mut messages: Vec<StoredMessage> = Vec::new();
    let mut pending_tools: Vec<StoredTool> = Vec::new();
    let mut last_assistant: Option<usize> = None;
    for entry in entries {
        let canonical = entry.to_string();
        let occurrence = occurrences.entry(canonical).or_default();
        let id = fingerprint(session_id, entry, *occurrence);
        *occurrence += 1;
        match entry.get("kind").and_then(Value::as_str) {
            Some("tool") => {
                let name = entry.get("name").and_then(Value::as_str).unwrap_or("tool");
                let state = entry.get("state").and_then(Value::as_str).unwrap_or("running");
                let tool = StoredTool { id: format!("tool-{id}"), name: name.into(), detail: String::new(), status: tool_status(state) };
                if let Some(index) = last_assistant {
                    messages[index].tools.push(tool);
                } else {
                    pending_tools.push(tool);
                }
            }
            Some("message") => {
                let role = entry.get("role").and_then(Value::as_str).unwrap_or("");
                if role != "user" && role != "assistant" {
                    continue;
                }
                if role == "user" {
                    last_assistant = None;
                }
                let tools = if role == "assistant" { std::mem::take(&mut pending_tools) } else { Vec::new() };
                messages.push(StoredMessage {
                    id: format!("{role}-{id}"),
                    role: role.into(),
                    text: entry.get("text").and_then(Value::as_str).unwrap_or("").into(),
                    image_count: 0,
                    attachments: Vec::new(),
                    thought: None,
                    tools,
                    at: 0,
                });
                if role == "assistant" {
                    last_assistant = Some(messages.len() - 1);
                }
            }
            _ => {}
        }
    }
    if !pending_tools.is_empty() {
        messages.push(StoredMessage {
            id: format!("assistant-pending-{}", fingerprint(session_id, value, messages.len())),
            role: "assistant".into(),
            text: String::new(),
            image_count: 0,
            attachments: Vec::new(),
            thought: None,
            tools: pending_tools,
            at: 0,
        });
    }
    Ok((messages, value.get("state").and_then(Value::as_str).unwrap_or("").into()))
}

pub(crate) fn compose_orca_prompt(text: &str, paths: &[String]) -> Result<String, CliError> {
    let mut body = if text.trim().is_empty() && !paths.is_empty() { "请读取并处理以下本地文件。".to_string() } else { text.trim().to_string() };
    if body.is_empty() {
        return Err(CliError::new("nothing_to_send", "nothing to send"));
    }
    if !paths.is_empty() {
        let encoded = serde_json::to_string(paths).map_err(|_| CliError::new("attachment_failed", "could not encode attachment paths"))?;
        body.push_str("\n\n本地附件（JSON 数组，请自行读取）：\n");
        body.push_str(&encoded);
    }
    if body.contains('\0') {
        return Err(CliError::new("attachment_failed", "message contains a NUL character"));
    }
    Ok(body)
}

fn decode_base64(text: &str) -> Result<Vec<u8>, CliError> {
    if text.is_empty() || text.len() % 4 != 0 {
        return Err(CliError::new("attachment_failed", "invalid base64 image"));
    }
    let mut output = Vec::with_capacity(text.len() / 4 * 3);
    let chunk_count = text.len() / 4;
    for (chunk_index, chunk) in text.as_bytes().chunks_exact(4).enumerate() {
        let mut values = [0u8; 4];
        let mut padding = 0;
        for (index, byte) in chunk.iter().copied().enumerate() {
            values[index] = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' if chunk_index + 1 == chunk_count && index >= 2 && (index == 3 || chunk[3] == b'=') => {
                    padding += 1;
                    0
                }
                _ => return Err(CliError::new("attachment_failed", "invalid base64 image")),
            };
        }
        if padding > 2 {
            return Err(CliError::new("attachment_failed", "invalid base64 image"));
        }
        let n = (u32::from(values[0]) << 18) | (u32::from(values[1]) << 12) | (u32::from(values[2]) << 6) | u32::from(values[3]);
        output.push((n >> 16) as u8);
        if padding < 2 {
            output.push((n >> 8) as u8);
        }
        if padding == 0 {
            output.push(n as u8);
        }
    }
    Ok(output)
}

fn valid_magic(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "image/gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "image/webp" => bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

fn temp_root() -> PathBuf {
    crate::config::app_data_dir().join("chat-attachments")
}

fn cleanup_temp(root: &Path, now: SystemTime, protected: &[PathBuf]) {
    let mut files: Vec<(PathBuf, u64, SystemTime)> = std::fs::read_dir(root)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let path = entry.path();
            if protected.contains(&path) {
                return None;
            }
            let metadata = entry.metadata().ok()?;
            metadata.is_file().then(|| (path, metadata.len(), metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH)))
        })
        .collect();
    files.retain(|(path, _, modified)| {
        let expired = now.duration_since(*modified).unwrap_or_default() > TEMP_RETENTION;
        if expired {
            let _ = std::fs::remove_file(path);
        }
        !expired
    });
    files.sort_by_key(|(_, _, modified)| *modified);
    let mut total: u64 = files.iter().map(|(_, size, _)| *size).sum();
    let mut count = files.len();
    for (path, size, _) in files {
        if count <= MAX_TEMP_FILES && total <= MAX_TEMP_BYTES {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            count -= 1;
            total = total.saturating_sub(size);
        }
    }
}

fn materialize_images(images: &[ImageAttachment], root: &Path) -> Result<Vec<ImageAttachment>, CliError> {
    std::fs::create_dir_all(root).map_err(|_| CliError::new("attachment_failed", "could not create attachment directory"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700));
    }
    cleanup_temp(root, SystemTime::now(), &[]);
    let mut created = Vec::new();
    let attempt = |created: &mut Vec<PathBuf>| -> Result<Vec<ImageAttachment>, CliError> {
        let mut result = Vec::new();
        for (index, image) in images.iter().enumerate() {
            if let Some(raw) = image.path.as_deref() {
                let descriptor = hermes_acp::describe_file(raw).map_err(|_| CliError::new("attachment_failed", "image path is not readable"))?;
                if hermes_acp::image_mime_for_path(Path::new(&descriptor.path)) != Some(image.mime_type.as_str()) {
                    return Err(CliError::new("attachment_failed", "image MIME does not match its path"));
                }
                if descriptor.size > hermes_acp::MAX_IMAGE_BYTES as u64 {
                    return Err(CliError::new("attachment_failed", "image is larger than 8 MB"));
                }
                let mut resolved = image.clone();
                resolved.path = Some(descriptor.path);
                result.push(resolved);
                continue;
            }
            let bytes = decode_base64(&image.data)?;
            if bytes.len() > hermes_acp::MAX_IMAGE_BYTES || !valid_magic(&image.mime_type, &bytes) {
                return Err(CliError::new("attachment_failed", "image bytes do not match their MIME type"));
            }
            let extension = match image.mime_type.as_str() {
                "image/png" => "png",
                "image/jpeg" => "jpg",
                "image/gif" => "gif",
                "image/webp" => "webp",
                _ => return Err(CliError::new("attachment_failed", "unsupported image MIME")),
            };
            let id = NEXT_ACTIVE.fetch_add(1, Ordering::Relaxed);
            let path = root.join(format!("{}-{id}-{index}.{extension}", crate::mcp::now_epoch_ms()));
            let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&path)
                .map_err(|_| CliError::new("attachment_failed", "could not create pasted image"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
            }
            if std::io::Write::write_all(&mut file, &bytes).is_err() {
                let _ = std::fs::remove_file(&path);
                return Err(CliError::new("attachment_failed", "could not write pasted image"));
            }
            created.push(path.clone());
            let mut resolved = image.clone();
            resolved.path = Some(path.to_string_lossy().into_owned());
            result.push(resolved);
        }
        Ok(result)
    };
    let result = attempt(&mut created);
    if result.is_err() {
        for path in created {
            let _ = std::fs::remove_file(path);
        }
    }
    result
}

fn expanded_legacy_path(cwd: &str, home: &Path) -> PathBuf {
    cwd.strip_prefix("~/").map_or_else(|| PathBuf::from(cwd), |rest| home.join(rest))
}

pub(crate) fn is_legacy_bot_path(cwd: &str, home: &Path) -> bool {
    expanded_legacy_path(cwd, home).starts_with(home.join(".orca").join("bots"))
}

pub(crate) fn reject_legacy_bot_cwd(cwd: &Path, home: &Path) -> Result<(), String> {
    if is_legacy_bot_path(&cwd.to_string_lossy(), home) {
        Err("Orca Bot directories cannot be used as a Hermes cwd; select Orca in the chat header".into())
    } else {
        Ok(())
    }
}

pub(crate) fn legacy_bot_cwd(cwd: &str, home: &Path) -> bool {
    let root = home.join(".orca").join("bots");
    let expanded = expanded_legacy_path(cwd, home);
    expanded.parent() == Some(root.as_path()) && expanded.file_name().is_some()
}

pub(crate) fn migrate_legacy_config(config: &mut ChatConfig, home: &Path) -> bool {
    config.recent_cwds.retain(|cwd| !is_legacy_bot_path(cwd, home));
    let legacy = config.cwd.as_deref().is_some_and(|cwd| legacy_bot_cwd(cwd, home));
    if !legacy {
        return false;
    }
    config.backend = "orca".into();
    config.cwd = None;
    config.orca_bot_id = None;
    config.orca_bot_name = None;
    config.orca_session_id = None;
    true
}

fn notice(code: &str, message: &str, can_open: bool) -> Option<ChatNotice> {
    Some(ChatNotice { code: code.into(), message: message.into(), can_open })
}

fn error_notice(error: &CliError) -> Option<ChatNotice> {
    notice(&error.code, &error.message, true)
}

pub(crate) fn advance_target(generation: &mut u64, read_revision: &mut u64, applied_revision: &mut u64) -> u64 {
    *generation += 1;
    *read_revision += 1;
    *applied_revision = *read_revision;
    *generation
}

pub(crate) fn begin_read(read_revision: &mut u64) -> u64 {
    *read_revision += 1;
    *read_revision
}

pub(crate) fn can_apply_read(current_generation: u64, generation: u64, revision: u64, applied_revision: u64) -> bool {
    current_generation == generation && revision > applied_revision
}

pub(crate) fn snapshot(app: &AppHandle) -> HermesChatState {
    hermes_acp::remember_app(app);
    hermes_acp::with_state(|state| {
        let active = state.orca.active.is_some();
        let external_busy = state.orca.history_state == "working";
        let streaming = if active { state.orca.messages.iter().rev().find(|message| message.role == "assistant").map(|message| message.id.clone()) } else { None };
        let bot_name = state.config.orca_bot_name.clone().unwrap_or_default();
        HermesChatState {
            backend: "orca".into(),
            generation: state.generation,
            revision: state.applied_revision,
            state: state.state.into(),
            busy: active || external_busy,
            streaming_id: streaming,
            permission: None,
            identity: hermes_acp::IdentityView { bot_name, cwd: String::new(), profile: String::new() },
            messages: state.orca.messages.clone(),
            hide_on_blur: state.config.hide_on_blur,
            supported: cfg!(target_os = "macos"),
            locale: crate::i18n::effective_locale(&crate::config::load_settings().language).to_string(),
            bots: state.orca.bots.clone(),
            profiles: Vec::new(),
            general: false,
            hotkey: state.config.hotkey.clone(),
            controls: hermes_acp::HermesSessionControls { source: "unavailable".into(), ..Default::default() },
            window: state.config.window.clone(),
            recent_models: Vec::new(),
            recent_cwds: state.config.recent_cwds.clone(),
            chats: state.orca.chats.clone(),
            selected_bot_id: state.config.orca_bot_id.clone(),
            selected_session_id: state.config.orca_session_id.clone(),
            can_cancel: active,
            notice: state.orca.notice.clone(),
        }
    })
}

pub(crate) fn status(_app: &AppHandle, message: &str) -> HermesChatStatus {
    hermes_acp::with_state(|state| HermesChatStatus {
        backend: "orca".into(),
        supported: cfg!(target_os = "macos"),
        availability: if state.orca.active.is_some() || state.orca.history_state == "working" { "busy".into() } else { state.state.into() },
        message: if message.is_empty() { state.orca.notice.as_ref().map(|item| item.message.clone()).unwrap_or_default() } else { message.into() },
        identity: hermes_acp::IdentityView { bot_name: state.config.orca_bot_name.clone().unwrap_or_default(), cwd: String::new(), profile: String::new() },
        bots: state.orca.bots.clone(),
        profiles: Vec::new(),
        ask_enabled: crate::mcp::is_ask_enabled(),
        hide_on_blur: state.config.hide_on_blur,
        general: false,
        message_count: state.orca.messages.len(),
        hotkey: state.config.hotkey.clone(),
        chats: state.orca.chats.clone(),
        selected_bot_id: state.config.orca_bot_id.clone(),
        selected_session_id: state.config.orca_session_id.clone(),
        can_cancel: state.orca.active.is_some(),
    })
}

fn emit(app: &AppHandle) {
    if hermes_acp::with_state(|state| state.config.backend == "orca") {
        hermes_acp::emit_chat(app, &hermes_acp::ChatEvent::Replace { snapshot: Box::new(snapshot(app)) });
        hermes_acp::emit_menu_status(app);
    } else {
        hermes_acp::emit_state_sync(app);
    }
}

fn compact_label(raw: &str, max_chars: usize) -> String {
    let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = clean.chars().count();
    if count <= max_chars {
        return clean;
    }
    if max_chars == 0 {
        return String::new();
    }
    let mut out = clean.chars().take(max_chars.saturating_sub(1)).collect::<String>();
    out.push('…');
    out
}

pub(crate) fn format_bubble_source(bot_name: Option<&str>, chat: Option<&OrcaChat>) -> String {
    let raw_bot = bot_name.unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    let bot = if raw_bot.is_empty() { "Orca".into() } else { compact_label(&raw_bot, 14) };
    let Some(chat) = chat else {
        return bot;
    };
    let title = chat.title.split_whitespace().collect::<Vec<_>>().join(" ");
    let default_home = chat.home && title.eq_ignore_ascii_case("home");
    if title.is_empty() || title.eq_ignore_ascii_case("chat") || title == raw_bot || title == bot || default_home {
        return bot;
    }
    let remaining = 24usize.saturating_sub(bot.chars().count() + 3).clamp(8, 14);
    let chat_short = compact_label(&title, remaining);
    if chat_short.is_empty() { bot } else { format!("{bot} · {chat_short}") }
}

fn emit_agent(app: &AppHandle, status: &str, tool: Option<&str>) {
    let source = hermes_acp::with_state(|state| {
        let chat = state.config.orca_session_id.as_ref().and_then(|id| state.orca.chats.iter().find(|chat| &chat.id == id));
        format_bubble_source(state.config.orca_bot_name.as_deref(), chat)
    });
    hermes_acp::emit_agent_for(app, &source, ORCA_AGENT_SESSION, status, tool);
}

fn begin_target(backend: &str) -> Result<u64, String> {
    hermes_acp::with_state(|state| {
        hermes_acp::ensure_switch_idle(state.turn.is_some() || state.orca.active.is_some())?;
        advance_target(&mut state.generation, &mut state.read_revision, &mut state.applied_revision);
        state.config.backend = backend.into();
        state.orca.messages.clear();
        state.orca.chats.clear();
        state.orca.history_state.clear();
        state.orca.notice = None;
        state.orca.active = None;
        Ok(state.generation)
    })
}

pub(crate) fn select_backend(app: &AppHandle, backend: String) -> Result<HermesChatState, String> {
    if backend != "hermes" && backend != "orca" {
        return Err("unknown chat backend".into());
    }
    begin_target(&backend)?;
    if backend == "orca" {
        hermes_acp::recycle_client(app, "backend_orca");
    }
    hermes_acp::persist();
    set_ready(app);
    if backend == "hermes" {
        emit_agent(app, "ready", None);
        hermes_acp::emit_agent_for(app, "Hermes", "hermes-chat", "ready", None);
        hermes_acp::emit_state_sync(app);
        return Ok(hermes_acp::local_hermes_state(app.clone()));
    }
    emit_agent(app, "ready", None);
    emit(app);
    refresh(app)
}

fn require_orca_backend() -> Result<(), String> {
    hermes_acp::with_state(|state| {
        if state.config.backend == "orca" { Ok(()) } else { Err("Orca backend is not selected".into()) }
    })
}

pub(crate) fn prepare(app: &AppHandle) -> Result<HermesChatState, String> {
    require_orca_backend()?;
    refresh(app)
}

pub(crate) fn poll(app: &AppHandle) -> Result<HermesChatState, String> {
    require_orca_backend()?;
    let generation = hermes_acp::with_state(|state| state.generation);
    read_and_commit(app, generation, None)
}

fn set_ready(app: &AppHandle) {
    hermes_acp::set_state(app, "ready");
}

fn refresh_lock() -> &'static Mutex<()> {
    REFRESH_LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn refresh(app: &AppHandle) -> Result<HermesChatState, String> {
    require_orca_backend()?;
    let _guard = refresh_lock().lock().unwrap_or_else(|error| error.into_inner());
    let generation = hermes_acp::with_state(|state| state.generation);
    let bots_result = call(runner(), args(&["bot", "list", "--json"]), Duration::from_secs(3), None);
    let bots = match bots_result {
        Ok(value) => parse_bots(&value).map_err(|error| error.message)?,
        Err(error) => return finish_error(app, generation, error),
    };
    let selected = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return None;
        }
        state.orca.bots = bots.clone();
        let selected = state.config.orca_bot_id.as_ref().and_then(|id| bots.iter().find(|bot| &bot.id == id).cloned());
        if let Some(bot) = selected.as_ref() {
            state.config.orca_bot_name = Some(bot.name.clone());
        }
        selected
    });
    let Some(bot) = selected else {
        return finish_without_bot(app, generation);
    };
    let chats_value = match call(runner(), vec!["bot".into(), "chats".into(), "--bot".into(), bot.name.clone(), "--json".into()], Duration::from_secs(3), None) {
        Ok(value) => value,
        Err(error) => return finish_error(app, generation, error),
    };
    let chats = parse_chats(&chats_value).map_err(|error| error.message)?;
    let generation = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return generation;
        }
        state.orca.chats = chats.clone();
        let current = state.config.orca_session_id.as_ref().and_then(|id| chats.iter().find(|chat| &chat.id == id));
        if current.is_none() {
            let next = default_chat(&chats).map(|chat| chat.id.clone());
            if next != state.config.orca_session_id && state.orca.active.is_none() {
                state.generation += 1;
                state.config.orca_session_id = next;
                state.orca.messages.clear();
                state.orca.history_state.clear();
            }
        }
        state.generation
    });
    hermes_acp::persist();
    read_and_commit(app, generation, None)
}

fn finish_without_bot(app: &AppHandle, generation: u64) -> Result<HermesChatState, String> {
    let valid = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return false;
        }
        state.config.orca_bot_id = None;
        state.config.orca_bot_name = None;
        state.config.orca_session_id = None;
        state.orca.chats.clear();
        state.orca.messages.clear();
        state.orca.history_state.clear();
        state.orca.notice = notice("select_bot", "请选择一个 Orca Bot；旧的 Bot 目录身份已移除。", false);
        true
    });
    if valid {
        hermes_acp::persist();
        set_ready(app);
        emit_agent(app, "ready", None);
        emit(app);
    }
    Ok(snapshot(app))
}

fn finish_error(app: &AppHandle, generation: u64, error: CliError) -> Result<HermesChatState, String> {
    let valid = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return false;
        }
        state.orca.history_state.clear();
        state.orca.notice = error_notice(&error);
        true
    });
    if valid {
        hermes_acp::set_state(app, if error.code == "bot_paused" { "ready" } else { "error" });
        emit_agent(app, if error.code == "bot_paused" { "ready" } else { "error" }, None);
        emit(app);
    }
    Ok(snapshot(app))
}

fn read_and_commit(app: &AppHandle, generation: u64, cancel: Option<Arc<AtomicBool>>) -> Result<HermesChatState, String> {
    let (session, revision, current) = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return (None, 0, false);
        }
        let revision = begin_read(&mut state.read_revision);
        (state.config.orca_session_id.clone(), revision, true)
    });
    if !current {
        return Err("discarded stale Orca read".into());
    }
    let Some(session) = session else {
        hermes_acp::with_state(|state| {
            if state.generation == generation {
                state.orca.messages.clear();
                state.orca.history_state.clear();
            }
        });
        set_ready(app);
        emit(app);
        return Ok(snapshot(app));
    };
    let value = match call(runner(), vec!["agent".into(), "read".into(), session.clone(), "--limit".into(), READ_LIMIT.into(), "--json".into()], Duration::from_secs(5), cancel) {
        Ok(value) => value,
        Err(error) if error.code == "cancelled" => return Ok(snapshot(app)),
        Err(error) => {
            let message = error.message.clone();
            let _ = finish_error(app, generation, error)?;
            return Err(message);
        }
    };
    let (messages, history_state) = match map_history(&session, &value) {
        Ok(history) => history,
        Err(error) => {
            let message = error.message.clone();
            let _ = finish_error(app, generation, error)?;
            return Err(message);
        }
    };
    let applied = hermes_acp::with_state(|state| {
        if !can_apply_read(state.generation, generation, revision, state.applied_revision) {
            return false;
        }
        state.applied_revision = revision;
        state.orca.messages = messages;
        state.orca.history_state = history_state.clone();
        state.orca.notice = None;
        true
    });
    if applied {
        let working = history_state == "working";
        let active = hermes_acp::with_state(|state| state.orca.active.is_some());
        hermes_acp::set_state(app, if active && !working { "busy" } else if working { "working" } else { "ready" });
        emit_agent(app, if active && !working { "thinking" } else if working { "working" } else { "ready" }, None);
        emit(app);
    }
    Ok(snapshot(app))
}

pub(crate) fn select_bot(app: &AppHandle, bot_id: String) -> Result<HermesChatState, String> {
    require_orca_backend()?;
    let generation = begin_target("orca")?;
    hermes_acp::with_state(|state| {
        state.config.orca_bot_id = Some(bot_id);
        state.config.orca_bot_name = state.orca.bots.iter().find(|bot| Some(&bot.id) == state.config.orca_bot_id.as_ref()).map(|bot| bot.name.clone());
        state.config.orca_session_id = None;
    });
    hermes_acp::persist();
    emit(app);
    let _ = generation;
    refresh(app)
}

pub(crate) fn select_chat(app: &AppHandle, session_id: String) -> Result<HermesChatState, String> {
    require_orca_backend()?;
    let chats = hermes_acp::with_state(|state| state.orca.chats.clone());
    if !chats.iter().any(|chat| chat.id == session_id) {
        return Err("unknown or closed Orca chat".into());
    }
    begin_target("orca")?;
    hermes_acp::with_state(|state| {
        state.orca.chats = chats;
        state.config.orca_session_id = Some(session_id);
    });
    hermes_acp::persist();
    emit(app);
    read_and_commit(app, hermes_acp::with_state(|state| state.generation), None)
}

pub(crate) async fn open_current(_app: &AppHandle) -> Result<(), String> {
    require_orca_backend()?;
    let (session, bot) = hermes_acp::with_state(|state| (state.config.orca_session_id.clone(), state.config.orca_bot_name.clone()));
    let (Some(session), Some(bot)) = (session, bot) else {
        return Err("select an Orca Bot chat first".into());
    };
    let argv = vec!["bot".into(), "chats".into(), "open".into(), session, "--bot".into(), bot, "--focus".into(), "--json".into()];
    let result = tauri::async_runtime::spawn_blocking(move || call(runner(), argv, Duration::from_secs(5), None));
    result.await.map_err(|error| format!("open task failed: {error}"))?.map(|_| ()).map_err(|error| error.message)
}

pub(crate) fn send(app: &AppHandle, text: String, images: Vec<ImageAttachment>, files: Vec<FileDescriptor>) -> Result<(), String> {
    hermes_acp::with_state(|state| {
        if state.config.backend != "orca" {
            return Err("Orca backend is not selected".to_string());
        }
        if state.orca.active.is_some() || state.orca.history_state == "working" {
            return Err("Orca Bot is still answering".to_string());
        }
        if state.config.orca_session_id.is_none() {
            return Err("select an Orca chat first".to_string());
        }
        if state.config.orca_bot_id.as_ref().and_then(|id| state.orca.bots.iter().find(|bot| &bot.id == id)).is_some_and(|bot| bot.paused) {
            return Err("Orca Bot is paused".to_string());
        }
        Ok(())
    })?;
    if images.len() > hermes_acp::MAX_IMAGES {
        return Err("at most 4 images".into());
    }
    let draft = (text.clone(), images.clone(), files.clone());
    let files = validate_files(&files).map_err(|error| error.to_string())?;
    let images = materialize_images(&images, &temp_root()).map_err(|error| error.message)?;
    let mut paths: Vec<String> = images.iter().filter_map(|image| image.path.clone()).collect();
    paths.extend(files.iter().map(|file| file.path.clone()));
    paths.sort();
    paths.dedup();
    let body = compose_orca_prompt(&text, &paths).map_err(|error| error.message)?;
    let (id, generation, cancel) = hermes_acp::with_state(|state| {
        if state.config.backend != "orca" {
            return Err("Orca backend is not selected".to_string());
        }
        if state.orca.active.is_some() || state.orca.history_state == "working" {
            return Err("Orca Bot is still answering".to_string());
        }
        if state.config.orca_session_id.is_none() {
            return Err("select an Orca chat first".to_string());
        }
        let bot = state.config.orca_bot_id.as_ref().and_then(|id| state.orca.bots.iter().find(|bot| &bot.id == id));
        if bot.is_some_and(|bot| bot.paused) {
            state.orca.notice = notice("bot_paused", "Bot 已暂停，请在 Orca 中恢复后再发送。", true);
            return Err("Orca Bot is paused".to_string());
        }
        let id = NEXT_ACTIVE.fetch_add(1, Ordering::Relaxed);
        let cancel = Arc::new(AtomicBool::new(false));
        let now = crate::mcp::now_epoch_ms();
        let optimistic_ids = (format!("orca-user-{now}"), format!("orca-assistant-{now}"));
        let user = StoredMessage {
            id: optimistic_ids.0.clone(),
            role: "user".into(),
            text: body.clone(),
            image_count: images.len() as u32,
            attachments: stored_attachments(&images, &files),
            thought: None,
            tools: Vec::new(),
            at: now,
        };
        let assistant = StoredMessage {
            id: optimistic_ids.1.clone(),
            role: "assistant".into(),
            text: String::new(),
            image_count: 0,
            attachments: Vec::new(),
            thought: None,
            tools: Vec::new(),
            at: now + 1,
        };
        state.orca.messages.push(user);
        state.orca.messages.push(assistant);
        state.orca.active = Some(OrcaActiveRequest { id, generation: state.generation, request_id: None, optimistic_ids, cancel: cancel.clone() });
        state.orca.notice = None;
        state.state = "busy";
        Ok((id, state.generation, cancel))
    })?;
    emit_agent(app, "thinking", None);
    emit(app);
    let app = app.clone();
    std::thread::spawn(move || send_flow(app, id, generation, cancel, body, draft));
    Ok(())
}

fn wait_result(receiver: &Receiver<Result<Value, CliError>>) -> Option<Result<Value, CliError>> {
    match receiver.try_recv() {
        Ok(result) => Some(result),
        Err(TryRecvError::Empty) => None,
        Err(TryRecvError::Disconnected) => Some(Err(CliError::new("cli_failed", "wait worker disconnected"))),
    }
}

type OutgoingDraft = (String, Vec<ImageAttachment>, Vec<FileDescriptor>);

fn remove_optimistic(messages: &mut Vec<StoredMessage>, ids: &(String, String)) {
    messages.retain(|message| message.id != ids.0 && message.id != ids.1);
}

fn restore_failed_draft(app: &AppHandle, id: u64, generation: u64, error: CliError, draft: OutgoingDraft) {
    let restored = hermes_acp::with_state(|state| {
        if state.generation != generation {
            return false;
        }
        let Some(active) = state.orca.active.take().filter(|active| active.id == id) else {
            return false;
        };
        remove_optimistic(&mut state.orca.messages, &active.optimistic_ids);
        state.orca.history_state.clear();
        state.orca.notice = error_notice(&error);
        state.state = "error";
        true
    });
    if restored {
        emit_agent(app, "error", None);
        emit(app);
        hermes_acp::emit_chat(app, &hermes_acp::ChatEvent::RestoreDraft { text: draft.0, images: draft.1, files: draft.2, message: error.message, rollback_ids: Vec::new() });
    }
}

fn finish_accepted_untracked(app: &AppHandle, id: u64, generation: u64) {
    let finished = hermes_acp::with_state(|state| {
        if state.generation != generation || !state.orca.active.as_ref().is_some_and(|active| active.id == id) {
            return false;
        }
        state.orca.active = None;
        state.orca.history_state.clear();
        state.orca.notice = notice("accepted_untracked", "消息已送达 Orca，未拿到回执 ID，可点击刷新或在 Orca 打开查看。", true);
        state.state = "ready";
        true
    });
    if finished {
        emit_agent(app, "ready", None);
        emit(app);
    }
}

fn send_flow(app: AppHandle, id: u64, generation: u64, cancel: Arc<AtomicBool>, body: String, draft: OutgoingDraft) {
    let session = hermes_acp::with_state(|state| state.config.orca_session_id.clone()).unwrap_or_default();
    let sent = call(runner(), send_arguments(&session, &body), Duration::from_secs(10), Some(cancel.clone()));
    let request_id = match sent {
        Ok(value) => match extract_send_request_id(&value) {
            Some(id) => id,
            None if accepted_without_request_id(&value) => {
                let _ = read_and_commit(&app, generation, Some(cancel.clone()));
                finish_accepted_untracked(&app, id, generation);
                return;
            }
            None => String::new(),
        },
        Err(error) => {
            restore_failed_draft(&app, id, generation, error, draft);
            return;
        }
    };
    if request_id.is_empty() {
        restore_failed_draft(&app, id, generation, CliError::new("invalid_response", "agent send returned no requestId"), draft);
        return;
    }
    hermes_acp::with_state(|state| {
        if let Some(active) = state.orca.active.as_mut().filter(|active| active.id == id && active.generation == generation) {
            active.request_id = Some(request_id.clone());
        }
    });
    if cancel.load(Ordering::Acquire) {
        finish_turn(&app, id, generation, Err(CliError::new("cancelled", "local wait cancelled")));
        return;
    }
    let (tx, rx) = channel();
    let wait_cancel = cancel.clone();
    let wait_request = request_id.clone();
    let wait = std::thread::spawn(move || {
        let argv = vec!["agent".into(), "wait".into(), wait_request, "--timeout".into(), "600".into(), "--json".into()];
        let result = runner().run(&argv, WAIT_TIMEOUT, Some(wait_cancel)).and_then(parse_wait_output);
        let _ = tx.send(result);
    });
    let mut finished = None;
    for _ in 0..(FIRST_POLL_DELAY.as_millis() / 100) {
        if cancel.load(Ordering::Acquire) {
            break;
        }
        if let Some(result) = wait_result(&rx) {
            finished = Some(result);
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    while finished.is_none() {
        if cancel.load(Ordering::Acquire) {
            break;
        }
        let _ = read_and_commit(&app, generation, Some(cancel.clone()));
        for _ in 0..(POLL_INTERVAL.as_millis() / 100) {
            if cancel.load(Ordering::Acquire) {
                break;
            }
            if let Some(result) = wait_result(&rx) {
                finished = Some(result);
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    if finished.is_none() {
        if let Some(result) = wait_result(&rx) {
            finished = Some(result);
        }
    }
    if cancel.load(Ordering::Acquire) {
        finished = Some(Err(CliError::new("cancelled", "local wait cancelled")));
    }
    let _ = wait.join();
    if !cancel.load(Ordering::Acquire) {
        if let Err(error) = read_and_commit(&app, generation, Some(cancel.clone())) {
            finish_turn(&app, id, generation, Err(CliError::new("read_failed", &error)));
            return;
        }
    }
    let result = finished.unwrap_or_else(|| Err(CliError::new("cancelled", "local wait cancelled")));
    match result {
        Ok(value) => finish_turn(&app, id, generation, evaluate_wait_result(&value)),
        Err(error) => finish_turn(&app, id, generation, Err(error)),
    }
}

fn finish_turn(app: &AppHandle, id: u64, generation: u64, result: Result<(), CliError>) {
    let finish = hermes_acp::with_state(|state| {
        if state.generation != generation || !state.orca.active.as_ref().is_some_and(|active| active.id == id) {
            return None;
        }
        state.orca.active = None;
        state.orca.history_state.clear();
        let outcome = match result {
            Ok(()) => (None, "done"),
            Err(error) if error.code == "cancelled" => {
                (notice("detached", "已停止等待；Orca 侧可能仍在运行，可点在 Orca 打开查看。", true), "ready")
            }
            Err(error) => (error_notice(&error), "error"),
        };
        state.orca.notice = outcome.0;
        state.state = if outcome.1 == "error" { "error" } else { "ready" };
        Some(outcome.1)
    });
    if let Some(status) = finish {
        emit_agent(app, status, None);
        emit(app);
    }
}

pub(crate) fn cancel(app: &AppHandle) {
    let cancel = hermes_acp::with_state(|state| {
        let Some(active) = state.orca.active.take() else {
            return None;
        };
        active.cancel.store(true, Ordering::Release);
        advance_target(&mut state.generation, &mut state.read_revision, &mut state.applied_revision);
        state.orca.history_state.clear();
        state.orca.notice = notice("detached", "已停止等待；Orca 侧可能仍在运行，可点在 Orca 打开查看。", true);
        state.state = "ready";
        Some(active.cancel)
    });
    if cancel.is_some() {
        emit_agent(app, "ready", None);
        emit(app);
    }
}

#[tauri::command]
pub async fn local_chat_select_backend(app: AppHandle, backend: String) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || select_backend(&app, backend))
        .await
        .map_err(|error| format!("backend switch task failed: {error}"))?
}

#[tauri::command]
pub async fn local_orca_select_bot(app: AppHandle, bot_id: String) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || select_bot(&app, bot_id))
        .await
        .map_err(|error| format!("bot switch task failed: {error}"))?
}

#[tauri::command]
pub async fn local_orca_select_chat(app: AppHandle, session_id: String) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || select_chat(&app, session_id))
        .await
        .map_err(|error| format!("chat switch task failed: {error}"))?
}

#[tauri::command]
pub async fn local_orca_refresh(app: AppHandle) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || refresh(&app))
        .await
        .map_err(|error| format!("Orca refresh task failed: {error}"))?
}

#[tauri::command]
pub async fn local_orca_poll(app: AppHandle) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || poll(&app))
        .await
        .map_err(|error| format!("Orca poll task failed: {error}"))?
}

#[tauri::command]
pub async fn local_orca_open(app: AppHandle) -> Result<(), String> {
    open_current(&app).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn send_text_cannot_be_reparsed_as_a_flag() {
        for text in ["- foo", "--help", "- 列表项", "普通文本"] {
            let argv = send_arguments("session id", text);
            assert_eq!(argv[0..4], ["agent", "send", "--id", "session id"]);
            assert_eq!(argv[4], format!("--text={text}"));
            assert_eq!(argv[5], "--json");
            assert!(!argv.iter().any(|arg| arg == "--now"));
        }
    }

    #[test]
    fn parses_real_bot_and_chat_shapes_without_filtering_engines() {
        let bots = parse_bots(&json!({"bots":[
            {"id":"1","name":"小马哥","agent":"hermes","paused":false,"chats":{"count":2,"home":true}},
            {"id":"2","name":"改造人","agent":"antigravity","paused":true,"specialty":"code","chats":{"count":1,"home":false}},
            {"id":"3","name":"Pi","agent":"pi","chats":{}}
        ]})).unwrap();
        assert_eq!(bots.iter().map(|bot| bot.agent.as_str()).collect::<Vec<_>>(), ["hermes", "antigravity", "pi"]);
        assert!(bots[1].paused && bots[0].has_home);
        let chats = parse_chats(&json!({"chats":[
            {"id":"old","title":"Old","lastActivityAt":1,"home":false,"closed":false},
            {"id":"home","title":"Home","lastActivityAt":2,"home":true,"closed":false},
            {"id":"closed","title":"Closed","lastActivityAt":3,"closed":true}
        ]})).unwrap();
        assert_eq!(chats.len(), 2);
        assert_eq!(default_chat(&chats).unwrap().id, "home");
        let without_home: Vec<OrcaChat> = chats.into_iter().filter(|chat| !chat.home).collect();
        assert_eq!(default_chat(&without_home).unwrap().id, "old");
    }

    #[test]
    fn history_maps_repeated_tools_and_messages_without_duplicate_entries() {
        let value = json!({"state":"working","entries":[
            {"kind":"message","role":"user","text":"go"},
            {"kind":"tool","name":"bash","state":"running"},
            {"kind":"tool","name":"bash","state":"running"},
            {"kind":"message","role":"assistant","text":"first"},
            {"kind":"tool","name":"read","state":"completed"},
            {"kind":"message","role":"assistant","text":"second"}
        ]});
        let (messages, state) = map_history("s", &value).unwrap();
        assert_eq!(state, "working");
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[1].tools.len(), 3);
        assert_ne!(messages[1].tools[0].id, messages[1].tools[1].id);
        assert_eq!(messages[1].tools[2].status, "done");
        assert!(messages[2].tools.is_empty());
        let (again, _) = map_history("s", &value).unwrap();
        assert_eq!(messages.iter().map(|m| m.id.clone()).collect::<Vec<_>>(), again.iter().map(|m| m.id.clone()).collect::<Vec<_>>());
        let trailing = map_history("s", &json!({"entries":[{"kind":"tool","name":"bash","state":"running"}]})).unwrap().0;
        assert_eq!(trailing.len(), 1);
        assert_eq!(trailing[0].role, "assistant");
        let second_turn = map_history("s", &json!({"entries":[
            {"kind":"message","role":"assistant","text":"old"},
            {"kind":"message","role":"user","text":"new"},
            {"kind":"tool","name":"bash","state":"running"},
            {"kind":"message","role":"assistant","text":"new answer"}
        ]})).unwrap().0;
        assert!(second_turn[0].tools.is_empty(), "新用户轮次的工具写回了旧 assistant");
        assert_eq!(second_turn[2].tools.len(), 1);
    }

    #[test]
    fn prompt_uses_json_paths_and_supports_attachment_only_messages() {
        let paths = vec!["/tmp/a b/中文 \"图\".png".into(), "/tmp/x.rs".into()];
        let prompt = compose_orca_prompt("hello", &paths).unwrap();
        assert!(prompt.starts_with("hello\n\n"));
        assert!(prompt.contains("a b/中文 \\\"图\\\".png"));
        let only = compose_orca_prompt("", &paths).unwrap();
        assert!(only.starts_with("请读取并处理以下本地文件。"));
        assert!(compose_orca_prompt("", &[]).is_err());
    }

    #[test]
    fn pasted_images_validate_real_bytes_and_survive_cleanup_retention() {
        let root = std::env::temp_dir().join(format!("kurocat-orca-images-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let png = hermes_acp::encode_base64(b"\x89PNG\r\n\x1a\nrest");
        let images = materialize_images(&[ImageAttachment { mime_type: "image/png".into(), data: png, ..Default::default() }], &root).unwrap();
        let path = PathBuf::from(images[0].path.clone().unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), b"\x89PNG\r\n\x1a\nrest");
        cleanup_temp(&root, SystemTime::now(), &[path.clone()]);
        assert!(path.exists());
        cleanup_temp(&root, SystemTime::now() + TEMP_RETENTION + Duration::from_secs(1), &[]);
        assert!(!path.exists());
        let fake = ImageAttachment { mime_type: "image/png".into(), data: hermes_acp::encode_base64(b"not a png"), ..Default::default() };
        assert!(materialize_images(&[fake.clone()], &root).is_err());
        let valid = ImageAttachment { mime_type: "image/png".into(), data: hermes_acp::encode_base64(b"\x89PNG\r\n\x1a\nrest"), ..Default::default() };
        assert!(materialize_images(&[valid, fake], &root).is_err());
        assert_eq!(std::fs::read_dir(&root).map(|entries| entries.count()).unwrap_or(0), 0, "失败时没有回滚本次已落盘图片");
        assert!(decode_base64("AA=A").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn legacy_migration_never_guesses_a_bot_and_preserves_hermes_history() {
        let home = Path::new("/Users/test");
        let mut config = ChatConfig::default();
        config.cwd = Some("/Users/test/.orca/bots/pony".into());
        config.recent_cwds = vec![config.cwd.clone().unwrap(), "/tmp/project".into()];
        config.sessions.insert("default|/Users/test/.orca/bots/pony".into(), Default::default());
        assert!(migrate_legacy_config(&mut config, home));
        assert_eq!(config.backend, "orca");
        assert_eq!(config.cwd, None);
        assert_eq!(config.orca_bot_id, None);
        assert_eq!(config.recent_cwds, ["/tmp/project"]);
        assert_eq!(config.sessions.len(), 1);
        let mut normal = ChatConfig::default();
        normal.cwd = Some("/tmp/project".into());
        assert!(!migrate_legacy_config(&mut normal, home));
        assert_eq!(normal.backend, "hermes");
        let mut tilde = ChatConfig::default();
        tilde.cwd = Some("~/.orca/bots/pony".into());
        tilde.recent_cwds = vec!["~/.orca/bots/pony".into()];
        assert!(migrate_legacy_config(&mut tilde, home));
        assert!(tilde.recent_cwds.is_empty());
        let mut home_config = ChatConfig::default();
        home_config.recent_cwds = vec![
            "/Users/test".into(),
            "/Users/test/.orca/bots/pony".into(),
            "~/.orca/bots/other".into(),
            "/tmp/project".into(),
        ];
        assert!(!migrate_legacy_config(&mut home_config, home), "只有 cwd 是 Bot 目录才应迁移 backend");
        assert_eq!(home_config.backend, "hermes");
        assert_eq!(home_config.recent_cwds, ["/Users/test", "/tmp/project"]);
        assert!(reject_legacy_bot_cwd(Path::new("/Users/test/.orca/bots/pony"), home).is_err());
        assert!(reject_legacy_bot_cwd(Path::new("~/.orca/bots/pony"), home).is_err());
        assert!(reject_legacy_bot_cwd(Path::new("/Users/test/.orca/bots"), home).is_err());
        assert!(reject_legacy_bot_cwd(Path::new("/tmp/project"), home).is_ok());
    }

    #[test]
    fn failed_send_removes_only_its_optimistic_messages() {
        let (mut messages, _) = map_history("s", &json!({"entries":[{"kind":"message","role":"user","text":"server"}]})).unwrap();
        let server_id = messages[0].id.clone();
        for id in ["draft-user", "draft-assistant"] {
            messages.push(StoredMessage { id: id.into(), role: "user".into(), text: "draft".into(), image_count: 0, attachments: Vec::new(), thought: None, tools: Vec::new(), at: 1 });
        }
        remove_optimistic(&mut messages, &("draft-user".into(), "draft-assistant".into()));
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].id, server_id);
    }

    #[test]
    fn target_generations_and_read_revisions_drop_stale_completion() {
        let (mut generation, mut read, mut applied) = (0, 0, 0);
        let a = advance_target(&mut generation, &mut read, &mut applied);
        let b = advance_target(&mut generation, &mut read, &mut applied);
        let slow_a = begin_read(&mut read);
        assert!(!can_apply_read(b, a, slow_a, applied), "A Bot 的慢 read 覆盖了 B Bot");
        let fast_b = begin_read(&mut read);
        assert!(can_apply_read(b, b, fast_b, applied));
        applied = fast_b;
        let refresh_1 = begin_read(&mut read);
        let refresh_2 = begin_read(&mut read);
        assert!(can_apply_read(b, b, refresh_2, applied));
        applied = refresh_2;
        assert!(!can_apply_read(b, b, refresh_1, applied), "旧 refresh 覆盖了新 refresh");
        assert!(can_apply_read(b, b, begin_read(&mut read), applied), "refresh 不该取消同目标后续读取");
    }

    #[test]
    fn bubble_source_uses_unicode_safe_bot_and_chat_names() {
        let chat = |title: &str, home: bool| OrcaChat { title: title.into(), home, ..Default::default() };
        assert_eq!(format_bubble_source(Some("KuroCat 改造人"), Some(&chat("飞书私聊", false))), "KuroCat 改造人 · 飞书私聊");
        assert_eq!(format_bubble_source(Some("小马哥"), Some(&chat("Home", true))), "小马哥");
        assert_eq!(format_bubble_source(Some("小马哥"), Some(&chat("小马哥", false))), "小马哥");
        assert_eq!(format_bubble_source(Some("小马哥"), Some(&chat("cHaT", false))), "小马哥");
        assert_eq!(format_bubble_source(None, None), "Orca");
        assert_eq!(format_bubble_source(Some("  \n\t"), Some(&chat("named", false))), "Orca · named");
        let long = format_bubble_source(Some("一个名字特别特别特别长的🤖机器人"), Some(&chat("🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀🚀", false)));
        assert!(long.contains('…'));
        assert!(long.ends_with('…'));
        assert!(!long.contains('\u{fffd}'));
        assert!(!long.starts_with("一个名字特别特别特别长的🤖机器人 · "));
        assert_eq!(ORCA_AGENT_SESSION, "sess_0c0ab07c4a70");
        assert_eq!(ORCA_AGENT_SESSION.len(), 17);
        assert!(ORCA_AGENT_SESSION.strip_prefix("sess_").unwrap().chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    }

    const ORCA_14329_SEND: &str = r#"{
      "id":"301d26b4-53e8-4f5c-9c29-ee7ffb2d3b32",
      "ok":true,
      "result":{
        "status":"accepted",
        "receipt":{"v":1,"kind":"chat","orcaSessionId":"fa32270e-7a51-4e63-aa3e-01f5787d34ba","requestId":"60189fe8-2ab5-4a9d-a50b-16be1878e208","delivery":"admitted_queued"},
        "mutation":{"requestId":"60189fe8-2ab5-4a9d-a50b-16be1878e208","replayed":false}
      }
    }"#;

    const ORCA_14329_TIMED_OUT: &str = r#"{
      "id":"40b7c432-0cde-4e14-8621-f3c05a1dba4f",
      "ok":true,
      "result":{"requestId":"60189fe8-2ab5-4a9d-a50b-16be1878e208","orcaSessionId":"fa32270e-7a51-4e63-aa3e-01f5787d34ba","status":"timed_out","stage":"queued"}
    }"#;

    #[test]
    fn orca_14329_send_receipt_uses_nested_request_id_never_envelope_id() {
        let result = result_json(CliOutput { code: 0, stdout: ORCA_14329_SEND.into(), stderr: String::new() }).unwrap();
        assert_eq!(extract_send_request_id(&result).as_deref(), Some("60189fe8-2ab5-4a9d-a50b-16be1878e208"));
        assert_ne!(extract_send_request_id(&result).as_deref(), Some("301d26b4-53e8-4f5c-9c29-ee7ffb2d3b32"));
        let without_mutation = serde_json::from_str::<Value>(ORCA_14329_SEND).unwrap();
        let receipt = without_mutation.get("result").unwrap();
        assert_eq!(extract_send_request_id(receipt).as_deref(), Some("60189fe8-2ab5-4a9d-a50b-16be1878e208"));
        assert!(accepted_without_request_id(&json!({"status":"accepted"})));
        assert!(!accepted_without_request_id(&json!({"status":"accepted","receipt":{"requestId":"r1"}})));
        assert!(!accepted_without_request_id(&json!({"status":"error"})));
    }

    #[test]
    fn orca_14329_wait_preserves_structured_results_for_every_exit_code() {
        let timeout = parse_wait_output(CliOutput { code: 2, stdout: ORCA_14329_TIMED_OUT.into(), stderr: String::new() }).unwrap();
        let error = evaluate_wait_result(&timeout).unwrap_err();
        assert_eq!(error.code, "timed_out");
        assert!(error.message.contains("queued"));

        let shared = parse_wait_output(CliOutput { code: 1, stdout: json!({"ok":true,"result":{"status":"shared"}}).to_string(), stderr: String::new() }).unwrap();
        assert!(evaluate_wait_result(&shared).is_ok());
        let unproven = parse_wait_output(CliOutput { code: 1, stdout: json!({"ok":true,"result":{"status":"unproven","reason":"receipt missing"}}).to_string(), stderr: String::new() }).unwrap();
        assert_eq!(evaluate_wait_result(&unproven).unwrap_err().code, "unproven");
        let nested = parse_wait_output(CliOutput { code: 0, stdout: json!({"ok":true,"result":{"status":"done","outcome":{"kind":"success"}}}).to_string(), stderr: String::new() }).unwrap();
        assert!(evaluate_wait_result(&nested).is_ok());
        let turn_nested = parse_wait_output(CliOutput { code: 0, stdout: json!({"ok":true,"result":{"status":"done","turn":{"outcome":"success"}}}).to_string(), stderr: String::new() }).unwrap();
        assert!(evaluate_wait_result(&turn_nested).is_ok());
    }

    #[test]
    fn structured_error_code_and_stale_generation_are_not_erased() {
        let error = result_json(CliOutput { code: 1, stdout: json!({"ok":false,"error":{"code":"agent_unknown","message":"secret detail"}}).to_string(), stderr: String::new() }).unwrap_err();
        assert_eq!(error.code, "agent_unknown");
        assert!(!error.message.contains("secret"));
        assert!(!can_apply_read(4, 3, 8, 2), "过期 generation 仍被允许改写 busy/state");
    }

    #[test]
    fn cli_errors_are_classified_without_leaking_stderr() {
        assert_eq!(classify_text("connection refused").code, "orca_offline");
        assert_eq!(classify_text("timed_out").code, "timed_out");
        assert_eq!(classify_text("refused").code, "refused");
        assert_eq!(classify_text("paused").code, "bot_paused");
        let error = classify_text("token=secret refused");
        assert!(!error.message.contains("secret"));
    }
}
