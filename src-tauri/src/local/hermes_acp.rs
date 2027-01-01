//! LOCAL FORK — Hermes ACP client behind the agent-chat window: one resident `hermes acp`
//! subprocess per Hermes profile, a stored transcript per identity, and the bridge from ACP
//! permission requests to the desktop ask bubble.

use crate::mcp::AgentCompanionEvent;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const CHAT_EVENT: &str = "kuro-chat-event";

const SOURCE: &str = "Hermes";
const AGENT_SESSION: &str = "hermes-chat";
const STATE_FILE: &str = "hermes-chat.json";
const ASK_TIMEOUT_MS: u64 = 60_000;
const MAX_STORED_MESSAGES: usize = 200;
pub const MAX_IMAGES: usize = 4;
pub const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const IMAGE_MIMES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(40);
const SESSION_TIMEOUT: Duration = Duration::from_secs(120);
const ASK_DETAIL_MAX_CHARS: usize = 240;
const TOOL_DETAIL_MAX_CHARS: usize = 120;
const STDERR_TAIL_CHARS: usize = 2000;
const EXTRA_PATH: [&str; 5] = [
    "/Applications/Orca.app/Contents/Resources/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ".local/bin",
    ".cargo/bin",
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredTool {
    pub id: String,
    pub name: String,
    pub detail: String,
    pub status: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessage {
    pub id: String,
    pub role: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub image_count: u32,
    #[serde(default)]
    pub thought: Option<String>,
    #[serde(default)]
    pub tools: Vec<StoredTool>,
    #[serde(default)]
    pub at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StoredSession {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub messages: Vec<StoredMessage>,
    #[serde(default)]
    pub updated_at: u64,
}

impl Default for StoredSession {
    fn default() -> Self {
        Self { id: String::new(), messages: Vec::new(), updated_at: 0 }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatConfig {
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default = "default_true")]
    pub hide_on_blur: bool,
    #[serde(default)]
    pub sessions: BTreeMap<String, StoredSession>,
}

fn default_true() -> bool {
    true
}

impl Default for ChatConfig {
    fn default() -> Self {
        Self { cwd: None, profile: None, hide_on_blur: true, sessions: BTreeMap::new() }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachment {
    pub mime_type: String,
    pub data: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdentityView {
    pub bot_name: String,
    pub cwd: String,
    pub profile: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HermesChatState {
    pub state: String,
    pub busy: bool,
    pub identity: IdentityView,
    pub messages: Vec<StoredMessage>,
    pub hide_on_blur: bool,
    pub supported: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HermesChatStatus {
    pub supported: bool,
    pub availability: String,
    pub message: String,
    pub identity: IdentityView,
    pub bots: Vec<Choice>,
    pub profiles: Vec<Choice>,
    pub ask_enabled: bool,
    pub hide_on_blur: bool,
    pub general: bool,
    pub message_count: usize,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChatEvent {
    Status { state: String },
    Turn { user: StoredMessage, assistant: StoredMessage },
    Delta { id: String, text: String },
    Thought { id: String, text: String },
    Tool { id: String, tool: StoredTool },
    Info { title: Option<String>, used: Option<u64>, size: Option<u64> },
    Permission { waiting: bool, title: String, detail: String },
    Done { message: StoredMessage, stop_reason: String },
    Error { message: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum UpdateEffect {
    None,
    Message,
    Thought,
    Tool(usize),
    Usage,
}

pub(crate) fn identity_key(profile: Option<&str>, cwd: &str) -> String {
    format!("{}|{}", profile.unwrap_or("default"), cwd)
}

pub(crate) fn is_valid_profile_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn truncate_chars(raw: &str, max: usize) -> String {
    let mut out: String = raw.chars().take(max).collect();
    if raw.chars().count() > max {
        out.push('…');
    }
    out
}

pub(crate) fn is_valid_image(mime: &str, data: &str) -> bool {
    if !IMAGE_MIMES.contains(&mime) || data.is_empty() || data.len() % 4 != 0 {
        return false;
    }
    let max_chars = MAX_IMAGE_BYTES.div_ceil(3) * 4;
    if data.len() > max_chars {
        return false;
    }
    data.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
}

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { TABLE[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[n as usize & 63] as char } else { '=' });
    }
    out
}

pub(crate) fn image_mime_for_path(path: &Path) -> Option<&'static str> {
    match path.extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref()? {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// A dropped or picked file, read as the pair the prompt needs. Tauri hands drops over as paths.
#[tauri::command]
pub fn local_hermes_read_image(path: String) -> Result<ImageAttachment, String> {
    let path = PathBuf::from(path);
    let mime = image_mime_for_path(&path).ok_or("unsupported image type")?;
    let bytes = std::fs::read(&path).map_err(|e| format!("could not read image: {e}"))?;
    if bytes.is_empty() {
        return Err("image is empty".into());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("image is larger than 8 MB".into());
    }
    Ok(ImageAttachment { mime_type: mime.into(), data: encode_base64(&bytes) })
}

pub(crate) fn prompt_blocks(text: &str, images: &[ImageAttachment]) -> Value {
    let mut blocks = Vec::new();
    if !text.trim().is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    for image in images {
        blocks.push(json!({ "type": "image", "data": image.data, "mimeType": image.mime_type }));
    }
    Value::Array(blocks)
}

fn first_text(content: &Value) -> Option<String> {
    content.as_array().and_then(|items| {
        items.iter().find_map(|item| {
            item.get("content").and_then(|c| c.get("text")).and_then(Value::as_str).map(str::to_string)
        })
    })
}

pub(crate) fn tool_detail(tool_call: &Value) -> String {
    let raw = tool_call.get("rawInput");
    let pick = |key: &str| raw.and_then(|r| r.get(key)).and_then(Value::as_str).map(str::to_string);
    let detail = pick("command")
        .or_else(|| pick("cmd"))
        .or_else(|| pick("path"))
        .or_else(|| pick("file_path"))
        .or_else(|| pick("filePath"))
        .or_else(|| first_text(tool_call.get("content").unwrap_or(&Value::Null)))
        .or_else(|| tool_call.get("title").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    truncate_chars(detail.trim(), TOOL_DETAIL_MAX_CHARS)
}

pub(crate) fn tool_name(tool_call: &Value) -> String {
    let title = tool_call.get("title").and_then(Value::as_str).unwrap_or("");
    let kind = tool_call.get("kind").and_then(Value::as_str).unwrap_or("other");
    let name = match kind {
        "execute" => "Bash",
        "edit" => "Edit",
        "read" => "Read",
        "search" => "Search",
        "think" => "Think",
        "fetch" => "Fetch",
        other => return if title.is_empty() { other.to_string() } else { title.chars().take(24).collect() },
    };
    if title.is_empty() { name.to_string() } else { format!("{name} · {}", truncate_chars(title, 48)) }
}

impl StoredTool {
    pub(crate) fn from_tool_call(tool_call: &Value) -> Self {
        Self {
            id: tool_call.get("toolCallId").and_then(Value::as_str).unwrap_or("").to_string(),
            name: tool_name(tool_call),
            detail: tool_detail(tool_call),
            status: "running".into(),
        }
    }

    pub(crate) fn apply_status(&mut self, tool_call: &Value) {
        self.status = match tool_call.get("status").and_then(Value::as_str).unwrap_or("") {
            "completed" => "done",
            "failed" => "error",
            "cancelled" => "denied",
            _ => return,
        }
        .into();
    }
}

pub(crate) fn apply_update(update: &Value, turn: &mut StoredMessage) -> UpdateEffect {
    match update.get("sessionUpdate").and_then(Value::as_str).unwrap_or("") {
        "agent_message_chunk" => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                turn.text.push_str(text);
            }
            UpdateEffect::Message
        }
        "agent_thought_chunk" => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                turn.thought.get_or_insert_with(String::new).push_str(text);
            }
            UpdateEffect::Thought
        }
        "tool_call" => {
            let tool = StoredTool::from_tool_call(update.get("toolCall").unwrap_or(&Value::Null));
            turn.tools.push(tool);
            UpdateEffect::Tool(turn.tools.len() - 1)
        }
        "tool_call_update" => {
            let call = update.get("toolCall").unwrap_or(&Value::Null);
            let id = call.get("toolCallId").and_then(Value::as_str).unwrap_or("");
            match turn.tools.iter().position(|tool| tool.id == id && !id.is_empty()) {
                Some(index) => {
                    turn.tools[index].apply_status(call);
                    UpdateEffect::Tool(index)
                }
                None => {
                    let mut tool = StoredTool::from_tool_call(call);
                    tool.apply_status(call);
                    turn.tools.push(tool);
                    UpdateEffect::Tool(turn.tools.len() - 1)
                }
            }
        }
        "usage_update" => UpdateEffect::Usage,
        _ => UpdateEffect::None,
    }
}

pub(crate) fn permission_option_ids(options: &Value) -> (Option<String>, Option<String>) {
    let ids: Vec<(String, String)> = options
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|o| {
                    Some((
                        o.get("optionId")?.as_str()?.to_string(),
                        o.get("kind").and_then(Value::as_str).unwrap_or("").to_string(),
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    let pick = |preferred: &str, accepted: &[&str]| {
        if ids.iter().any(|(id, _)| id == preferred) {
            return Some(preferred.to_string());
        }
        ids.iter().find(|(_, kind)| accepted.contains(&kind.as_str())).map(|(id, _)| id.clone())
    };
    (
        pick("allow_once", &["allow_always", "allow_session"]),
        pick("deny", &["reject_once", "reject_always", "deny_always"]),
    )
}

pub(crate) fn plate_text(tool_call: &Value) -> String {
    match tool_call.get("kind").and_then(Value::as_str).unwrap_or("") {
        "execute" => "Bash?",
        "edit" => "Edit?",
        "read" => "Read?",
        "search" => "Read?",
        "fetch" => "Web?",
        _ => "Hermes?",
    }
    .to_string()
}

pub(crate) fn ask_request(tool_call: &Value, zh: bool) -> Value {
    json!({
        "question": if zh { "允许 Hermes 执行这一步吗？" } else { "Allow Hermes to run this step?" },
        "detail": truncate_chars(&tool_detail(tool_call), ASK_DETAIL_MAX_CHARS),
        "source": SOURCE,
        "options": if zh { json!(["拒绝", "允许"]) } else { json!(["Deny", "Allow"]) },
        "primaryIndex": 1,
        "plateText": plate_text(tool_call),
        "timeoutMs": ASK_TIMEOUT_MS,
    })
}

pub(crate) fn permission_outcome(reply: &Value, allow: Option<&str>, deny: Option<&str>) -> Value {
    let selected = |option_id: &str| json!({ "outcome": { "outcome": "selected", "optionId": option_id } });
    let cancelled = json!({ "outcome": { "outcome": "cancelled" } });
    let Some(allow) = allow else { return cancelled };
    if deny.is_none() {
        return cancelled;
    }
    match reply.get("ok").and_then(Value::as_bool) {
        Some(true) => match reply.get("index").and_then(Value::as_u64) {
            Some(1) => selected(allow),
            Some(_) => selected(deny.unwrap_or("deny")),
            None => cancelled,
        },
        _ => cancelled,
    }
}

pub(crate) fn trim_messages(messages: &mut Vec<StoredMessage>) {
    let excess = messages.len().saturating_sub(MAX_STORED_MESSAGES);
    if excess > 0 {
        messages.drain(..excess);
    }
}

pub(crate) fn scan_bots(root: &Path) -> Vec<Choice> {
    let mut out: Vec<Choice> = std::fs::read_dir(root)
        .map(|entries| {
            entries
                .filter_map(|entry| {
                    let path = entry.ok()?.path();
                    let text = std::fs::read_to_string(path.join("bot.json")).ok()?;
                    let value: Value = serde_json::from_str(&text).ok()?;
                    (value.get("agent").and_then(Value::as_str) == Some("hermes")).then(|| Choice {
                        name: value.get("name").and_then(Value::as_str).unwrap_or("?").to_string(),
                        id: path.to_string_lossy().into_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub(crate) fn scan_profiles(root: &Path) -> Vec<Choice> {
    let markers = ["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"];
    let mut out: Vec<Choice> = std::fs::read_dir(root)
        .map(|entries| {
            entries
                .filter_map(|entry| {
                    let path = entry.ok()?.path();
                    if !path.is_dir() {
                        return None;
                    }
                    let id = path.file_name()?.to_string_lossy().into_owned();
                    // `_backup-*` and hidden folders sit next to the profiles and are not profiles.
                    if id.starts_with('_') || id.starts_with('.') || !is_valid_profile_name(&id) {
                        return None;
                    }
                    markers.iter().any(|m| path.join(m).exists()).then(|| Choice { name: id.clone(), id })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub(crate) fn bot_name_for(cwd: &str, bots: &[Choice]) -> Option<String> {
    bots.iter().find(|bot| bot.id == cwd).map(|bot| bot.name.clone())
}

struct State {
    app: Option<AppHandle>,
    config: ChatConfig,
    client: Option<Arc<Client>>,
    client_profile: Option<String>,
    turn: Option<StoredMessage>,
    turn_key: Option<String>,
    state: &'static str,
}

static STATE: OnceLock<Mutex<State>> = OnceLock::new();
static CONNECT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static NEXT_ID: AtomicU64 = AtomicU64::new(10);

fn state() -> &'static Mutex<State> {
    STATE.get_or_init(|| Mutex::new(State {
        app: None,
        config: load_config().unwrap_or_default(),
        client: None,
        client_profile: None,
        turn: None,
        turn_key: None,
        state: "offline",
    }))
}

fn with_state<T>(f: impl FnOnce(&mut State) -> T) -> T {
    let mut guard = state().lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

fn state_path() -> PathBuf {
    crate::config::app_data_dir().join(STATE_FILE)
}

fn load_config() -> Option<ChatConfig> {
    serde_json::from_str(&std::fs::read_to_string(state_path()).ok()?).ok()
}

fn persist_locked(config: &ChatConfig) {
    let path = state_path();
    if let Some(dir) = path.parent() {
        if std::fs::create_dir_all(dir).is_err() {
            return;
        }
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(config).unwrap_or_default();
    if std::fs::write(&tmp, body).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn persist() {
    with_state(|s| persist_locked(&s.config));
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

fn resolve_cwd(cwd: &Option<String>) -> String {
    cwd.as_deref()
        .filter(|c| !c.trim().is_empty())
        .map(|c| PathBuf::from(shellexpand(c)))
        .filter(|p| p.is_dir())
        .unwrap_or_else(home_dir)
        .to_string_lossy()
        .into_owned()
}

fn shellexpand(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("~/") {
        return home_dir().join(rest).to_string_lossy().into_owned();
    }
    raw.to_string()
}

fn profile_dir(name: &str) -> Option<PathBuf> {
    is_valid_profile_name(name).then(|| home_dir().join(".hermes").join("profiles").join(name))
}

fn hermes_bin() -> Option<PathBuf> {
    let home = home_dir();
    [home.join(".local/bin/hermes"), home.join(".hermes/hermes-agent/.hermes/bin/hermes")]
        .into_iter()
        .find(|path| path.is_file())
}

fn child_path() -> String {
    let current = std::env::var("PATH").unwrap_or_default();
    let home = home_dir();
    let mut parts: Vec<String> = Vec::new();
    for entry in EXTRA_PATH {
        let full = if entry.starts_with('.') { home.join(entry) } else { PathBuf::from(entry) };
        let text = full.to_string_lossy().into_owned();
        if !current.split(':').any(|p| p == text) {
            parts.push(text);
        }
    }
    if parts.is_empty() { current } else { format!("{}:{current}", parts.join(":")) }
}

fn orca_bots_dir() -> PathBuf {
    home_dir().join(".orca").join("bots")
}

fn hermes_profiles_dir() -> PathBuf {
    home_dir().join(".hermes").join("profiles")
}

fn identity_view(cwd: &str) -> IdentityView {
    IdentityView {
        bot_name: bot_name_for(cwd, &scan_bots(&orca_bots_dir())).unwrap_or_default(),
        cwd: cwd.to_string(),
        profile: with_state(|s| s.config.profile.clone()).unwrap_or_else(|| "default".into()),
    }
}

fn current_messages(key: &str) -> Vec<StoredMessage> {
    with_state(|s| s.config.sessions.get(key).map(|x| x.messages.clone()).unwrap_or_default())
}

fn emit_chat(app: &AppHandle, event: &ChatEvent) {
    let _ = app.emit_to(crate::local::chat_window::CHAT_WINDOW_LABEL, CHAT_EVENT, event);
}

fn set_state(app: &AppHandle, new_state: &'static str) {
    let changed = with_state(|s| {
        if s.state == new_state {
            false
        } else {
            s.state = new_state;
            true
        }
    });
    if changed {
        emit_chat(app, &ChatEvent::Status { state: new_state.into() });
    }
}

fn emit_agent(app: &AppHandle, status: &str, tool: Option<&str>) {
    let event = AgentCompanionEvent {
        kind: "status".into(),
        status: Some(status.into()),
        source: Some(SOURCE.into()),
        session: Some(AGENT_SESSION.into()),
        tool: tool.map(str::to_string),
        ts: crate::mcp::now_epoch_ms(),
        ..Default::default()
    };
    let _ = app.emit("kuro-agent-event", &event);
    crate::local::obs_gate::emit_agent_event(&event);
}

fn remember_app(app: &AppHandle) {
    with_state(|s| {
        if s.app.is_none() {
            s.app = Some(app.clone());
        }
    });
}

struct Client {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, SyncSender<Result<Value, String>>>>,
    prompt_id: AtomicU64,
    alive: Arc<AtomicBool>,
    stderr_tail: Arc<Mutex<String>>,
}

impl Client {
    fn send(&self, message: &Value) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        let stdin = guard.as_mut().ok_or_else(|| "hermes acp stdin is closed".to_string())?;
        writeln!(stdin, "{message}").and_then(|_| stdin.flush()).map_err(|e| format!("write to hermes acp: {e}"))
    }

    fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = sync_channel(1);
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        let sent = self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        if let Err(error) = sent {
            self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            return Err(error);
        }
        match rx.recv_timeout(timeout) {
            Ok(reply) => reply,
            Err(_) => {
                self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                Err(format!("hermes acp did not answer {method} in time"))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    fn respond(&self, id: &Value, result: Value) -> Result<(), String> {
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }))
    }

    fn begin_prompt(&self, session_id: &str, prompt: Value) -> Result<(), String> {
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
        self.prompt_id.store(id, Ordering::SeqCst);
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": "session/prompt", "params": { "sessionId": session_id, "prompt": prompt } }))
    }

    fn stop(&self) {
        let _ = self.stdin.lock().unwrap_or_else(|e| e.into_inner()).take();
        let mut child = self.child.lock().unwrap_or_else(|e| e.into_inner());
        let _ = child.kill();
        let _ = child.wait();
        self.alive.store(false, Ordering::SeqCst);
    }
}

fn stderr_note(tail: &Arc<Mutex<String>>) -> String {
    tail.lock().map(|t| t.lines().last().unwrap_or("").chars().take(160).collect()).unwrap_or_default()
}

fn start_client(app: &AppHandle, profile: Option<&str>, cwd: &str) -> Result<Arc<Client>, String> {
    set_state(app, "connecting");
    launch(Some(app.clone()), profile, cwd)
}

/// Starts `hermes acp` and runs the handshake. Without an app the reader only answers requests.
fn launch(app: Option<AppHandle>, profile: Option<&str>, cwd: &str) -> Result<Arc<Client>, String> {
    let bin = hermes_bin().ok_or_else(|| "hermes cli not found".to_string())?;
    let mut command = Command::new(bin);
    command
        .args(["acp", "--accept-hooks"])
        .current_dir(cwd)
        .env("PATH", child_path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = profile.and_then(profile_dir).filter(|p| p.is_dir()) {
        command.env("HERMES_HOME", dir);
    }
    let mut child = command.spawn().map_err(|e| format!("could not start hermes acp: {e}"))?;
    let stdin = child.stdin.take().ok_or("hermes acp stdin missing")?;
    let stdout = child.stdout.take().ok_or("hermes acp stdout missing")?;
    let stderr = child.stderr.take().ok_or("hermes acp stderr missing")?;
    let client = Arc::new(Client {
        child: Mutex::new(child),
        stdin: Mutex::new(Some(stdin)),
        pending: Mutex::new(HashMap::new()),
        prompt_id: AtomicU64::new(0),
        alive: Arc::new(AtomicBool::new(true)),
        stderr_tail: Arc::new(Mutex::new(String::new())),
    });
    spawn_stderr_drain(stderr, Arc::downgrade(&client.stderr_tail));
    spawn_reader(app, client.clone(), stdout);
    match client.request("initialize", json!({ "protocolVersion": 1, "clientCapabilities": {}, "clientInfo": { "name": "kurocat", "version": env!("CARGO_PKG_VERSION") } }), HANDSHAKE_TIMEOUT) {
        Ok(_) => Ok(client),
        Err(error) => {
            client.stop();
            Err(format!("{error}; {}", stderr_note(&client.stderr_tail)))
        }
    }
}

fn spawn_stderr_drain(stderr: std::process::ChildStderr, tail: std::sync::Weak<Mutex<String>>) {
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if let Some(tail) = tail.upgrade() {
                if let Ok(mut guard) = tail.lock() {
                    guard.push_str(&line);
                    guard.push('\n');
                    let len = guard.chars().count();
                    if len > STDERR_TAIL_CHARS {
                        let skip = guard.char_indices().nth(len - STDERR_TAIL_CHARS).map(|(i, _)| i).unwrap_or(0);
                        guard.drain(..skip);
                    }
                }
            }
        }
    });
}

fn spawn_reader(app: Option<AppHandle>, client: Arc<Client>, stdout: std::process::ChildStdout) {
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if message.get("method").is_some() && message.get("id").is_some() {
                match &app {
                    Some(app) => handle_server_request(app, &client, &message),
                    None => {
                        if let Some(id) = message.get("id") {
                            let _ = client.respond(id, json!({ "error": { "code": -32601, "message": "method not supported by kurocat" } }));
                        }
                    }
                }
            } else if let Some(id) = message.get("id").and_then(Value::as_u64) {
                dispatch_response(app.as_ref(), &client, id, message);
            } else if message.get("method").and_then(Value::as_str) == Some("session/update") {
                if let Some(app) = &app {
                    handle_update(app, message.get("params").unwrap_or(&Value::Null));
                }
            }
        }
        client.alive.store(false, Ordering::SeqCst);
        let Some(app) = app else { return };
        let still_current = with_state(|s| {
            if s.client.as_ref().is_some_and(|c| Arc::ptr_eq(c, &client)) {
                s.client = None;
                s.client_profile = None;
                true
            } else {
                false
            }
        });
        if still_current {
            fail_turn(&app, "hermes acp exited");
            set_state(&app, "offline");
        }
    });
}

fn dispatch_response(app: Option<&AppHandle>, client: &Client, id: u64, message: Value) {
    if id == client.prompt_id.load(Ordering::SeqCst) && id != 0 {
        client.prompt_id.store(0, Ordering::SeqCst);
        if let Some(app) = app {
            finish_turn(app, result_of(message));
        }
        return;
    }
    let sender = client.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    if let Some(sender) = sender {
        let _ = sender.send(result_of(message));
    }
}

fn result_of(message: Value) -> Result<Value, String> {
    match (message.get("result"), message.get("error")) {
        (Some(result), _) => Ok(result.clone()),
        (None, Some(error)) => Err(error.get("message").and_then(Value::as_str).unwrap_or("hermes acp error").to_string()),
        _ => Err("malformed hermes acp response".into()),
    }
}

fn handle_server_request(app: &AppHandle, client: &Arc<Client>, message: &Value) {
    let Some(id) = message.get("id").cloned() else { return };
    if message.get("method").and_then(Value::as_str) != Some("session/request_permission") {
        let _ = client.respond(&id, json!({ "error": { "code": -32601, "message": "method not supported by kurocat" } }));
        return;
    }
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let client = client.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
        let (allow, deny) = permission_option_ids(params.get("options").unwrap_or(&Value::Null));
        let detail = truncate_chars(&tool_detail(&tool_call), ASK_DETAIL_MAX_CHARS);
        let title = tool_name(&tool_call);
        if allow.is_some() {
            mark_waiting_tool(&app, &tool_call, true);
            set_state(&app, "waiting");
            emit_agent(&app, "waiting", Some(&title));
            emit_chat(&app, &ChatEvent::Permission { waiting: true, title: title.clone(), detail: detail.clone() });
        }
        let zh = crate::i18n::effective_locale(&crate::config::load_settings().language).to_ascii_lowercase().starts_with("zh");
        let reply = crate::local::decision_mcp::execute_ask_blocking(&ask_request(&tool_call, zh));
        let outcome = permission_outcome(&reply.unwrap_or(Value::Null), allow.as_deref(), deny.as_deref());
        if allow.is_some() {
            mark_waiting_tool(&app, &tool_call, false);
            set_state(&app, "working");
            emit_chat(&app, &ChatEvent::Permission { waiting: false, title, detail });
        }
        let _ = client.respond(&id, outcome);
    });
}

fn mark_waiting_tool(app: &AppHandle, tool_call: &Value, waiting: bool) {
    let id = tool_call.get("toolCallId").and_then(Value::as_str).unwrap_or("").to_string();
    let event = with_state(|s| {
        let turn = s.turn.as_mut()?;
        let index = turn.tools.iter().position(|t| t.id == id && !id.is_empty())?;
        turn.tools[index].status = if waiting { "pending".into() } else { "running".into() };
        Some(ChatEvent::Tool { id: turn.id.clone(), tool: turn.tools[index].clone() })
    });
    if let Some(event) = event {
        emit_chat(app, &event);
    }
}

fn handle_update(app: &AppHandle, params: &Value) {
    let Some(update) = params.get("update") else { return };
    let title = update.get("title").and_then(Value::as_str).map(str::to_string);
    let used = update.get("used").and_then(Value::as_u64);
    let size = update.get("size").and_then(Value::as_u64);
    let (turn_id, effect, tool) = with_state(|s| match s.turn.as_mut() {
        Some(turn) => {
            let effect = apply_update(update, turn);
            let tool = match effect {
                UpdateEffect::Tool(index) => turn.tools.get(index).cloned(),
                _ => None,
            };
            (turn.id.clone(), effect, tool)
        }
        None => (String::new(), UpdateEffect::None, None),
    });
    if turn_id.is_empty() {
        return;
    }
    match effect {
        UpdateEffect::Message => {
            let text = update.pointer("/content/text").and_then(Value::as_str).unwrap_or("").to_string();
            emit_chat(app, &ChatEvent::Delta { id: turn_id, text });
        }
        UpdateEffect::Thought => {
            let text = update.pointer("/content/text").and_then(Value::as_str).unwrap_or("").to_string();
            emit_chat(app, &ChatEvent::Thought { id: turn_id, text });
        }
        UpdateEffect::Tool(_) => {
            if let Some(tool) = tool {
                set_state(app, "working");
                emit_agent(app, "working", Some(&tool.name));
                emit_chat(app, &ChatEvent::Tool { id: turn_id, tool });
            }
        }
        UpdateEffect::Usage => emit_chat(app, &ChatEvent::Info { title, used, size }),
        UpdateEffect::None => {}
    }
}

fn connect(app: &AppHandle) -> Result<(Arc<Client>, String), String> {
    let _guard = CONNECT_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner());
    let (profile, configured_cwd) = with_state(|s| (s.config.profile.clone(), s.config.cwd.clone()));
    let cwd = resolve_cwd(&configured_cwd);
    let key = identity_key(profile.as_deref(), &cwd);
    let existing = with_state(|s| {
        s.client
            .as_ref()
            .filter(|c| c.alive.load(Ordering::SeqCst) && s.client_profile == profile)
            .cloned()
    });
    let client = match existing {
        Some(client) => client,
        None => {
            if let Some(old) = with_state(|s| s.client.take()) {
                old.stop();
            }
            let client = start_client(app, profile.as_deref(), &cwd)?;
            with_state(|s| {
                s.client = Some(client.clone());
                s.client_profile = profile.clone();
            });
            client
        }
    };
    let session_id = ensure_session(&client, &key, &cwd)?;
    let busy = with_state(|s| s.turn.is_some());
    if !busy {
        set_state(app, "ready");
    }
    Ok((client, session_id))
}

fn ensure_session(client: &Client, key: &str, cwd: &str) -> Result<String, String> {
    let stored = with_state(|s| s.config.sessions.get(key).filter(|x| !x.id.is_empty()).map(|x| x.id.clone()));
    if let Some(id) = stored {
        let loaded = client.request("session/load", json!({ "sessionId": id, "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT);
        if loaded.is_ok() {
            return Ok(id);
        }
        with_state(|s| {
            s.config.sessions.insert(key.to_string(), StoredSession::default());
        });
        persist();
    }
    let reply = client.request("session/new", json!({ "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT)?;
    let id = reply.get("sessionId").and_then(Value::as_str).ok_or("hermes acp session/new returned no sessionId")?.to_string();
    with_state(|s| {
        let session = s.config.sessions.entry(key.to_string()).or_default();
        session.id = id.clone();
        session.updated_at = crate::mcp::now_epoch_ms();
    });
    persist();
    Ok(id)
}

fn fail_turn(app: &AppHandle, message: &str) {
    let (turn, key) = with_state(|s| (s.turn.take(), s.turn_key.take()));
    let Some(turn) = turn else { return };
    if let Some(key) = key {
        with_state(|s| {
            let session = s.config.sessions.entry(key).or_default();
            session.messages.push(turn.clone());
            trim_messages(&mut session.messages);
            session.updated_at = crate::mcp::now_epoch_ms();
        });
        persist();
    }
    emit_chat(app, &ChatEvent::Done { message: turn, stop_reason: "error".into() });
    emit_chat(app, &ChatEvent::Error { message: message.into() });
    emit_agent(app, "error", None);
}

fn finish_turn(app: &AppHandle, reply: Result<Value, String>) {
    let (turn, key) = with_state(|s| (s.turn.take(), s.turn_key.take()));
    let Some(turn) = turn else { return };
    let stop_reason = reply.as_ref().ok().and_then(|r| r.get("stopReason")).and_then(Value::as_str).unwrap_or("error").to_string();
    with_state(|s| {
        if let Some(key) = &key {
            let session = s.config.sessions.entry(key.clone()).or_default();
            session.messages.push(turn.clone());
            trim_messages(&mut session.messages);
            session.updated_at = crate::mcp::now_epoch_ms();
        }
    });
    persist();
    emit_chat(app, &ChatEvent::Done { message: turn, stop_reason: stop_reason.clone() });
    if let Err(error) = &reply {
        emit_chat(app, &ChatEvent::Error { message: error.clone() });
        emit_agent(app, "error", None);
    } else {
        emit_agent(app, "done", None);
    }
    set_state(app, "ready");
}

fn send_flow(app: AppHandle, text: String, images: Vec<ImageAttachment>) {
    let (user, assistant) = with_state(|s| {
        let cwd = resolve_cwd(&s.config.cwd);
        let key = identity_key(s.config.profile.as_deref(), &cwd);
        let now = crate::mcp::now_epoch_ms();
        let user = StoredMessage {
            id: format!("u-{now}"),
            role: "user".into(),
            text: text.clone(),
            image_count: images.len() as u32,
            thought: None,
            tools: Vec::new(),
            at: now,
        };
        let assistant = StoredMessage {
            id: format!("m-{now}"),
            role: "assistant".into(),
            text: String::new(),
            image_count: 0,
            thought: None,
            tools: Vec::new(),
            at: now + 1,
        };
        let session = s.config.sessions.entry(key.clone()).or_default();
        session.messages.push(user.clone());
        trim_messages(&mut session.messages);
        session.updated_at = now;
        s.turn = Some(assistant.clone());
        s.turn_key = Some(key.clone());
        s.state = "busy";
        (user, assistant)
    });
    persist();
    emit_chat(&app, &ChatEvent::Status { state: "busy".into() });
    emit_chat(&app, &ChatEvent::Turn { user, assistant });
    emit_agent(&app, "thinking", None);
    let connected = connect(&app);
    let sent = match &connected {
        Ok((client, session_id)) => client.begin_prompt(session_id, prompt_blocks(&text, &images)),
        Err(error) => Err(error.clone()),
    };
    if let Err(error) = sent {
        fail_turn(&app, &error);
        set_state(&app, "offline");
    }
}

pub fn shutdown() {
    let client = with_state(|s| s.client.take());
    if let Some(client) = client {
        client.stop();
    }
}

#[tauri::command]
pub fn local_hermes_state(app: AppHandle) -> HermesChatState {
    remember_app(&app);
    let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
    let profile = with_state(|s| s.config.profile.clone());
    let key = identity_key(profile.as_deref(), &cwd);
    let (state, busy, hide_on_blur) = with_state(|s| (s.state, s.turn.is_some(), s.config.hide_on_blur));
    HermesChatState {
        state: state.into(),
        busy,
        identity: identity_view(&cwd),
        messages: current_messages(&key),
        hide_on_blur,
        supported: cfg!(target_os = "macos"),
    }
}

#[tauri::command]
pub fn local_hermes_send(app: AppHandle, text: String, images: Vec<ImageAttachment>) -> Result<(), String> {
    remember_app(&app);
    if with_state(|s| s.turn.is_some()) {
        return Err("hermes is still answering the previous message".into());
    }
    if images.len() > MAX_IMAGES {
        return Err(format!("at most {MAX_IMAGES} images"));
    }
    if let Some(bad) = images.iter().find(|image| !is_valid_image(&image.mime_type, &image.data)) {
        return Err(format!("unsupported image {}", bad.mime_type));
    }
    if text.trim().is_empty() && images.is_empty() {
        return Err("nothing to send".into());
    }
    std::thread::spawn(move || send_flow(app, text, images));
    Ok(())
}

#[tauri::command]
pub fn local_hermes_cancel() {
    let (client, key, busy) = with_state(|s| (s.client.clone(), s.turn_key.clone(), s.turn.is_some()));
    if let (Some(client), Some(key), true) = (client, key, busy) {
        let session_id = with_state(|s| s.config.sessions.get(&key).map(|x| x.id.clone())).unwrap_or_default();
        if !session_id.is_empty() {
            let _ = client.notify("session/cancel", json!({ "sessionId": session_id }));
        }
    }
}

fn status_for(app: &AppHandle, message: &str) -> HermesChatStatus {
    remember_app(app);
    let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
    let profile = with_state(|s| s.config.profile.clone());
    let key = identity_key(profile.as_deref(), &cwd);
    let (state, has_client, hide_on_blur) = with_state(|s| (s.state, s.client.is_some(), s.config.hide_on_blur));
    let availability = if !cfg!(target_os = "macos") {
        "unsupported"
    } else if hermes_bin().is_none() {
        "cli_missing"
    } else if has_client {
        match state {
            "busy" | "working" | "waiting" => "busy",
            "ready" => "ready",
            "connecting" => "connecting",
            _ => "offline",
        }
    } else {
        "idle"
    };
    HermesChatStatus {
        supported: cfg!(target_os = "macos"),
        availability: availability.into(),
        message: message.into(),
        identity: identity_view(&cwd),
        bots: scan_bots(&orca_bots_dir()),
        profiles: scan_profiles(&hermes_profiles_dir()),
        ask_enabled: crate::mcp::is_ask_enabled(),
        hide_on_blur,
        general: with_state(|s| resolve_cwd(&s.config.cwd) == home_dir().to_string_lossy().as_ref()),
        message_count: with_state(|s| s.config.sessions.get(&key).map(|x| x.messages.len()).unwrap_or(0)),
    }
}

#[tauri::command]
pub fn local_hermes_status(app: AppHandle) -> HermesChatStatus {
    status_for(&app, "")
}

#[tauri::command]
pub fn local_hermes_connect(app: AppHandle) {
    remember_app(&app);
    std::thread::spawn(move || {
        if connect(&app).is_err() {
            set_state(&app, "offline");
        }
    });
}

#[tauri::command]
pub fn local_hermes_set_cwd(app: AppHandle, cwd: Option<String>) -> Result<HermesChatStatus, String> {
    if with_state(|s| s.turn.is_some()) {
        return Err("wait for Hermes to finish before switching identity".into());
    }
    let resolved = cwd.as_deref().map(str::trim).filter(|c| !c.is_empty()).map(|c| {
        let path = PathBuf::from(shellexpand(c));
        if !path.is_dir() {
            return Err(format!("{} is not a directory", truncate_chars(c, 80)));
        }
        Ok(path.to_string_lossy().into_owned())
    }).transpose()?;
    with_state(|s| {
        s.config.cwd = resolved;
        s.turn = None;
        s.turn_key = None;
    });
    persist();
    Ok(status_for(&app, ""))
}

#[tauri::command]
pub fn local_hermes_set_profile(app: AppHandle, profile: Option<String>) -> Result<HermesChatStatus, String> {
    if let Some(name) = profile.as_deref() {
        if !is_valid_profile_name(name) || profile_dir(name).map_or(true, |p| !p.is_dir()) {
            return Err(format!("unknown Hermes profile {name}"));
        }
    }
    if with_state(|s| s.turn.is_some()) {
        return Err("wait for Hermes to finish before switching profile".into());
    }
    with_state(|s| {
        s.config.profile = profile;
        s.turn = None;
        s.turn_key = None;
    });
    let old = with_state(|s| s.client.take());
    if let Some(old) = old {
        old.stop();
    }
    with_state(|s| s.client_profile = None);
    persist();
    Ok(status_for(&app, ""))
}

#[tauri::command]
pub fn local_hermes_set_hide_on_blur(app: AppHandle, enabled: bool) -> HermesChatStatus {
    with_state(|s| s.config.hide_on_blur = enabled);
    persist();
    status_for(&app, "")
}

#[tauri::command]
pub fn local_hermes_new_session(app: AppHandle) -> Result<HermesChatState, String> {
    if with_state(|s| s.turn.is_some()) {
        return Err("wait for Hermes to finish before starting a new conversation".into());
    }
    let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
    let profile = with_state(|s| s.config.profile.clone());
    let key = identity_key(profile.as_deref(), &cwd);
    let connected = connect(&app).map(|(client, _)| client);
    let fresh = match connected {
        Ok(client) => match client.request("session/new", json!({ "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT) {
            Ok(reply) => reply.get("sessionId").and_then(Value::as_str).map(str::to_string),
            Err(error) => return Err(error),
        },
        Err(error) => {
            set_state(&app, "offline");
            return Err(error);
        }
    };
    with_state(|s| {
        let session = s.config.sessions.entry(key).or_default();
        session.messages.clear();
        if let Some(id) = fresh {
            session.id = id;
        }
        session.updated_at = crate::mcp::now_epoch_ms();
    });
    persist();
    Ok(local_hermes_state(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(id: &str, status: &str, kind: &str, command: Option<&str>) -> Value {
        let mut call = json!({ "toolCallId": id, "title": "run", "kind": kind, "status": status });
        if let Some(command) = command {
            call["rawInput"] = json!({ "command": command });
        }
        call
    }

    #[test]
    fn images_are_size_mime_and_alphabet_checked() {
        assert!(is_valid_image("image/png", "AAAA"));
        assert!(!is_valid_image("image/svg+xml", "AAAA"));
        assert!(!is_valid_image("image/png", "AAA"));
        assert!(!is_valid_image("image/png", "AA A"));
        let too_big = "A".repeat(MAX_IMAGE_BYTES.div_ceil(3) * 4 + 4);
        assert!(!is_valid_image("image/png", &too_big));
        assert!(is_valid_image("image/jpeg", &"A".repeat(MAX_IMAGE_BYTES.div_ceil(3) * 4)));
    }

    #[test]
    fn prompt_carries_text_then_images() {
        let blocks = prompt_blocks("hello", &[ImageAttachment { mime_type: "image/png".into(), data: "AAAA".into() }]);
        assert_eq!(blocks, json!([{ "type": "text", "text": "hello" }, { "type": "image", "data": "AAAA", "mimeType": "image/png" }]));
        assert_eq!(prompt_blocks("  ", &[]), json!([]));
    }

    #[test]
    fn updates_fold_into_the_turn_message() {
        let mut turn = StoredMessage { id: "m1".into(), role: "assistant".into(), text: String::new(), image_count: 0, thought: None, tools: Vec::new(), at: 0 };
        assert_eq!(apply_update(&json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "po" } }), &mut turn), UpdateEffect::Message);
        apply_update(&json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "ng" } }), &mut turn);
        apply_update(&json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "hmm" } }), &mut turn);
        assert_eq!((turn.text.as_str(), turn.thought.as_deref()), ("pong", Some("hmm")));
        assert_eq!(apply_update(&json!({ "sessionUpdate": "tool_call", "toolCall": tool("t1", "in_progress", "execute", Some("ls -la")) }), &mut turn), UpdateEffect::Tool(0));
        assert_eq!((turn.tools[0].name.as_str(), turn.tools[0].detail.as_str(), turn.tools[0].status.as_str()), ("Bash · run", "ls -la", "running"));
        assert_eq!(apply_update(&json!({ "sessionUpdate": "tool_call_update", "toolCall": tool("t1", "completed", "execute", None) }), &mut turn), UpdateEffect::Tool(0));
        assert_eq!(turn.tools[0].status, "done");
        apply_update(&json!({ "sessionUpdate": "tool_call_update", "toolCall": tool("t2", "cancelled", "edit", None) }), &mut turn);
        assert_eq!((turn.tools.len(), turn.tools[1].status.as_str()), (2, "denied"));
        assert_eq!(apply_update(&json!({ "sessionUpdate": "usage_update", "used": 5 }), &mut turn), UpdateEffect::Usage);
        assert_eq!(apply_update(&json!({ "sessionUpdate": "anything_else" }), &mut turn), UpdateEffect::None);
    }

    #[test]
    fn permission_options_and_outcomes_follow_acp_kinds() {
        let options = json!([{ "optionId": "allow_session", "kind": "allow_always", "name": "session" }, { "optionId": "allow_once", "kind": "allow_once", "name": "once" }, { "optionId": "nope", "kind": "reject_once", "name": "deny" }]);
        assert_eq!(permission_option_ids(&options), (Some("allow_once".into()), Some("nope".into())));
        assert_eq!(permission_option_ids(&json!([])), (None, None));
        let (allow, deny): (Option<&str>, Option<&str>) = (Some("allow_once"), Some("deny"));
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 1 }), allow, deny), json!({ "outcome": { "outcome": "selected", "optionId": "allow_once" } }));
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 0 }), allow, deny), json!({ "outcome": { "outcome": "selected", "optionId": "deny" } }));
        for reply in [json!({ "ok": false, "timeout": true }), json!({ "ok": false, "cancelled": true }), json!({ "ok": true }), Value::Null] {
            assert_eq!(permission_outcome(&reply, allow, deny), json!({ "outcome": { "outcome": "cancelled" } }));
        }
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 1 }), None, deny), json!({ "outcome": { "outcome": "cancelled" } }));
        let call = json!({ "toolCallId": "t", "kind": "execute", "rawInput": { "command": "rm -rf dist" } });
        let request = ask_request(&call, true);
        assert_eq!((request["question"].as_str().is_some(), request["detail"].clone(), request["options"].clone(), request["plateText"].clone()), (true, json!("rm -rf dist"), json!(["拒绝", "允许"]), json!("Bash?")));
        assert_eq!(ask_request(&call, false)["options"], json!(["Deny", "Allow"]));
        assert_eq!(plate_text(&json!({ "kind": "edit" })), "Edit?");
    }

    /// Talks to the real `hermes acp` on this machine. Handshake only: no prompt, no model call.
    #[test]
    #[ignore]
    fn live_hermes_acp_handshake() {
        let home = home_dir().to_string_lossy().into_owned();
        let client = launch(None, None, &home).expect("hermes acp should start");
        let init = client.request("initialize", json!({ "protocolVersion": 1, "clientCapabilities": {}, "clientInfo": { "name": "kurocat", "version": "test" } }), HANDSHAKE_TIMEOUT).expect("initialize");
        assert_eq!(init["agentCapabilities"]["loadSession"], json!(true));
        let session = client.request("session/new", json!({ "cwd": home, "mcpServers": [] }), SESSION_TIMEOUT).expect("session/new");
        assert!(session["sessionId"].as_str().is_some_and(|id| !id.is_empty()));
        client.stop();
        assert!(!client.alive.load(Ordering::SeqCst));
    }

    #[test]
    fn base64_matches_the_standard_vectors() {
        for (raw, encoded) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(encode_base64(raw.as_bytes()), encoded);
        }
        for (raw, encoded) in [(&b"\x00\xff\x10"[..], "AP8Q"), (&b"\xfb"[..], "+w=="), (&b"\xff\xff\xff\xfe"[..], "/////g==")] {
            assert_eq!(encode_base64(raw), encoded);
        }
        assert!(is_valid_image("image/png", &encode_base64(&[7u8; 9000])));
        assert_eq!(image_mime_for_path(Path::new("/a/b.PNG")), Some("image/png"));
        assert_eq!(image_mime_for_path(Path::new("/a/b.jpeg")), Some("image/jpeg"));
        assert_eq!(image_mime_for_path(Path::new("/a/b.svg")), None);
        assert_eq!(image_mime_for_path(Path::new("/a/b")), None);
    }

    #[test]
    fn identities_and_scans_are_deterministic() {
        assert_eq!(identity_key(None, "/a"), "default|/a");
        assert_eq!(identity_key(Some("feishuwork"), "/a"), "feishuwork|/a");
        assert!(is_valid_profile_name("feishuwork-2"));
        assert!(!is_valid_profile_name("../x") && !is_valid_profile_name(""));
        let mut messages: Vec<StoredMessage> = (0..MAX_STORED_MESSAGES + 3)
            .map(|i| StoredMessage { id: i.to_string(), role: "user".into(), text: String::new(), image_count: 0, thought: None, tools: Vec::new(), at: i as u64 })
            .collect();
        trim_messages(&mut messages);
        assert_eq!((messages.len(), messages[0].id.as_str()), (MAX_STORED_MESSAGES, "3"));

        let root = std::env::temp_dir().join(format!("kurocat-hermes-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let bots = root.join("bots");
        let profiles = root.join("profiles");
        std::fs::create_dir_all(bots.join("bot-2")).unwrap();
        std::fs::write(bots.join("bot-2/bot.json"), r#"{"name":"小扫","agent":"hermes"}"#).unwrap();
        std::fs::create_dir_all(bots.join("bot")).unwrap();
        std::fs::write(bots.join("bot/bot.json"), r#"{"name":"小马哥","agent":"hermes"}"#).unwrap();
        std::fs::create_dir_all(bots.join("agent-bot")).unwrap();
        std::fs::write(bots.join("agent-bot/bot.json"), r#"{"name":"改造人","agent":"pi"}"#).unwrap();
        std::fs::create_dir_all(bots.join("group-bot")).unwrap();
        let found = scan_bots(&bots);
        assert_eq!(found.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["小扫", "小马哥"]);
        assert!(found.iter().all(|c| Path::new(&c.id).is_absolute()));
        assert_eq!(bot_name_for(&found[1].id, &found).as_deref(), Some("小马哥"));
        std::fs::create_dir_all(profiles.join("feishuwork")).unwrap();
        std::fs::write(profiles.join("feishuwork/config.yaml"), "").unwrap();
        std::fs::create_dir_all(profiles.join("_backup-model-switch-20261013-091850")).unwrap();
        std::fs::write(profiles.join("_backup-model-switch-20261013-091850/config.yaml"), "").unwrap();
        std::fs::create_dir_all(profiles.join("empty")).unwrap();
        assert_eq!(scan_profiles(&profiles).iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["feishuwork"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
