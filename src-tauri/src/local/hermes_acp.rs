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
use tauri::{AppHandle, Emitter, Manager};

pub const CHAT_EVENT: &str = "kuro-chat-event";

const SOURCE: &str = "Hermes";
const AGENT_SESSION: &str = "hermes-chat";
const STATE_FILE: &str = "hermes-chat.json";
const ASK_TIMEOUT_MS: u64 = 60_000;
const SILENCE_TIMEOUT_MS: u64 = 180_000;
const HIDDEN_RECYCLE_MS: u64 = 20 * 60 * 1000;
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

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAttachment {
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub extension: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileDescriptor {
    pub name: String,
    #[serde(default)]
    pub extension: String,
    pub size: u64,
    pub mime_type: String,
    pub path: String,
    pub uri: String,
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
    pub attachments: Vec<StoredAttachment>,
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
    pub title: String,
    #[serde(default)]
    pub messages: Vec<StoredMessage>,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub current_model_id: String,
    #[serde(default)]
    pub current_model_name: String,
    #[serde(default)]
    pub current_mode_id: String,
}

impl Default for StoredSession {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            messages: Vec::new(),
            updated_at: 0,
            current_model_id: String::new(),
            current_model_name: String::new(),
            current_mode_id: String::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatWindowConfig {
    #[serde(default = "default_chat_width")]
    pub width: f64,
    #[serde(default = "default_height_mode")]
    pub height_mode: String,
    #[serde(default)]
    pub height: Option<f64>,
}

fn default_chat_width() -> f64 { 408.0 }
fn default_height_mode() -> String { "auto".into() }

impl Default for ChatWindowConfig {
    fn default() -> Self {
        Self { width: default_chat_width(), height_mode: default_height_mode(), height: None }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ChatConfig {
    #[serde(default = "default_backend")]
    pub backend: String,
    #[serde(default)]
    pub orca_bot_id: Option<String>,
    #[serde(default)]
    pub orca_bot_name: Option<String>,
    #[serde(default)]
    pub orca_session_id: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default = "default_true")]
    pub hide_on_blur: bool,
    #[serde(default = "default_hotkey")]
    pub hotkey: String,
    #[serde(default)]
    pub sessions: BTreeMap<String, StoredSession>,
    #[serde(default)]
    pub session_archives: BTreeMap<String, Vec<StoredSession>>,
    #[serde(default)]
    pub window: ChatWindowConfig,
    #[serde(default)]
    pub recent_models: Vec<String>,
    #[serde(default)]
    pub recent_cwds: Vec<String>,
}

fn default_backend() -> String {
    "hermes".into()
}

fn default_true() -> bool {
    true
}

fn default_hotkey() -> String {
    "Alt+Shift+K".into()
}

impl Default for ChatConfig {
    fn default() -> Self {
        Self {
            backend: default_backend(),
            orca_bot_id: None,
            orca_bot_name: None,
            orca_session_id: None,
            cwd: None,
            profile: None,
            hide_on_blur: true,
            hotkey: default_hotkey(),
            sessions: BTreeMap::new(),
            session_archives: BTreeMap::new(),
            window: ChatWindowConfig::default(),
            recent_models: Vec::new(),
            recent_cwds: Vec::new(),
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PermissionBanner {
    pub ask_id: Option<u64>,
    pub title: String,
    pub detail: String,
}

#[derive(Clone)]
struct PermissionOwner {
    generation: u64,
    turn_id: String,
    client: Arc<Client>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachment {
    pub mime_type: String,
    pub data: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HermesModelChoice {
    pub id: String,
    pub name: String,
    pub provider: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HermesModeChoice {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HermesConfigValue {
    pub value: String,
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HermesConfigOption {
    pub id: String,
    pub current_value: String,
    #[serde(default)]
    pub options: Vec<HermesConfigValue>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HermesSessionControls {
    #[serde(default)]
    pub current_model_id: String,
    #[serde(default)]
    pub available_models: Vec<HermesModelChoice>,
    #[serde(default)]
    pub current_mode_id: String,
    #[serde(default)]
    pub available_modes: Vec<HermesModeChoice>,
    #[serde(default)]
    pub config_options: Vec<HermesConfigOption>,
    #[serde(default)]
    pub source: String,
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

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HermesSessionSummary {
    pub id: String,
    pub title: String,
    pub updated_at: u64,
    pub current: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct HermesChatState {
    pub backend: String,
    pub generation: u64,
    pub revision: u64,
    pub state: String,
    pub busy: bool,
    pub streaming_id: Option<String>,
    pub permission: Option<PermissionBanner>,
    pub identity: IdentityView,
    pub messages: Vec<StoredMessage>,
    pub hide_on_blur: bool,
    pub supported: bool,
    pub locale: String,
    pub bots: Vec<crate::local::orca_bot_chat::OrcaBot>,
    pub profiles: Vec<Choice>,
    pub general: bool,
    pub hotkey: String,
    pub controls: HermesSessionControls,
    pub window: ChatWindowConfig,
    pub recent_models: Vec<String>,
    pub recent_cwds: Vec<String>,
    pub recent_sessions: Vec<HermesSessionSummary>,
    pub chats: Vec<crate::local::orca_bot_chat::OrcaChat>,
    pub selected_bot_id: Option<String>,
    pub selected_session_id: Option<String>,
    pub can_cancel: bool,
    pub notice: Option<crate::local::orca_bot_chat::ChatNotice>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HermesChatStatus {
    pub backend: String,
    pub supported: bool,
    pub availability: String,
    pub message: String,
    pub identity: IdentityView,
    pub bots: Vec<crate::local::orca_bot_chat::OrcaBot>,
    pub profiles: Vec<Choice>,
    pub ask_enabled: bool,
    pub hide_on_blur: bool,
    pub general: bool,
    pub message_count: usize,
    #[serde(default)]
    pub hotkey: String,
    pub chats: Vec<crate::local::orca_bot_chat::OrcaChat>,
    pub selected_bot_id: Option<String>,
    pub selected_session_id: Option<String>,
    pub can_cancel: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChatEvent {
    Replace { snapshot: Box<HermesChatState> },
    #[serde(rename_all = "camelCase")]
    RestoreDraft { text: String, images: Vec<ImageAttachment>, files: Vec<FileDescriptor>, message: String, rollback_ids: Vec<String> },
    Notice { notice: Option<crate::local::orca_bot_chat::ChatNotice> },
    Status { state: String },
    Turn { user: StoredMessage, assistant: StoredMessage },
    Delta { id: String, text: String },
    Thought { id: String, text: String },
    Tool { id: String, tool: StoredTool },
    Info { title: Option<String>, used: Option<u64>, size: Option<u64> },
    #[serde(rename_all = "camelCase")]
    Permission { waiting: bool, title: String, detail: String, ask_id: Option<u64> },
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

fn next_generation(current: u64) -> u64 {
    current.saturating_add(1)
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

const MAX_ARCHIVED_SESSIONS: usize = 7;

fn session_title(session: &StoredSession) -> String {
    if !session.title.trim().is_empty() {
        return session.title.trim().to_string();
    }
    session.messages.iter().find(|message| message.role == "user" && !message.text.trim().is_empty())
        .map(|message| truncate_chars(message.text.trim(), 60))
        .unwrap_or_else(|| "未命名会话".into())
}

fn archive_active_session(config: &mut ChatConfig, key: &str) {
    let Some(active) = config.sessions.get(key).cloned() else { return };
    if active.id.is_empty() || active.messages.is_empty() {
        return;
    }
    let archives = config.session_archives.entry(key.to_string()).or_default();
    archives.retain(|session| session.id != active.id);
    archives.push(active);
    archives.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    archives.truncate(MAX_ARCHIVED_SESSIONS);
}

fn recent_sessions(config: &ChatConfig, key: &str) -> Vec<HermesSessionSummary> {
    let mut sessions: Vec<(StoredSession, bool)> = config.sessions.get(key).cloned().map(|session| (session, true)).into_iter().collect();
    sessions.extend(config.session_archives.get(key).into_iter().flatten().cloned().map(|session| (session, false)));
    let mut seen = std::collections::HashSet::new();
    sessions.retain(|(session, _)| !session.id.is_empty() && seen.insert(session.id.clone()));
    sessions.sort_by(|a, b| b.0.updated_at.cmp(&a.0.updated_at));
    sessions.truncate(MAX_ARCHIVED_SESSIONS + 1);
    sessions.into_iter().map(|(session, current)| HermesSessionSummary {
        id: session.id.clone(),
        title: session_title(&session),
        updated_at: session.updated_at,
        current,
    }).collect()
}

fn swap_active_with_archive(config: &mut ChatConfig, key: &str, session_id: &str) -> bool {
    let Some(index) = config.session_archives.get(key).and_then(|archives| archives.iter().position(|session| session.id == session_id)) else { return false };
    let target = config.session_archives.get_mut(key).map(|archives| archives.remove(index));
    if let Some(target) = target {
        archive_active_session(config, key);
        config.sessions.insert(key.to_string(), target);
    }
    true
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

pub const MAX_FILES: usize = 8;

pub(crate) fn file_mime_for_path(path: &Path) -> String {
    if let Some(mime) = image_mime_for_path(path) {
        return mime.into();
    }
    match path.extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("txt" | "log" | "ini" | "conf" | "cfg" | "env") => "text/plain",
        Some("md" | "markdown") => "text/markdown",
        Some("json") => "application/json",
        Some("yaml" | "yml") => "application/yaml",
        Some("toml") => "application/toml",
        Some("sql") => "application/sql",
        Some("csv") => "text/csv",
        Some("html" | "htm") => "text/html",
        Some("css") => "text/css",
        Some("js" | "mjs" | "cjs") => "text/javascript",
        Some("ts" | "tsx") => "application/typescript",
        Some("rs") => "text/x-rust",
        Some("py") => "text/x-python",
        Some("sh" | "zsh" | "bash") => "text/x-shellscript",
        Some("go") => "text/x-go",
        Some("swift") => "text/x-swift",
        Some("c") => "text/x-c",
        Some("cpp" | "h" | "hpp") => "text/x-c++",
        Some("java") => "text/x-java",
        Some("kt") => "text/x-kotlin",
        Some("rb") => "text/x-ruby",
        Some("php") => "text/x-php",
        Some("vue") => "text/x-vue",
        Some("svelte") => "text/x-svelte",
        Some("svg") => "image/svg+xml",
        Some("xml") => "application/xml",
        Some("pdf") => "application/pdf",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
    .into()
}

pub(crate) fn describe_file(raw: &str) -> Result<FileDescriptor, String> {
    let original = PathBuf::from(raw);
    if !original.is_absolute() {
        return Err("file path must be absolute".into());
    }
    if original.is_dir() {
        return Err("folder dropped; switch its working directory from the directory chip".into());
    }
    let path = original.canonicalize().map_err(|e| format!("could not resolve file: {e}"))?;
    let metadata = path.metadata().map_err(|e| format!("could not inspect file: {e}"))?;
    if !metadata.is_file() {
        return Err("attachment is not a regular file".into());
    }
    std::fs::File::open(&path).map_err(|e| format!("file is not readable: {e}"))?;
    let uri = url::Url::from_file_path(&path).map_err(|_| "could not encode file URI".to_string())?.to_string();
    Ok(FileDescriptor {
        name: path.file_name().and_then(|name| name.to_str()).unwrap_or("file").to_string(),
        extension: path.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_string(),
        size: metadata.len(),
        mime_type: file_mime_for_path(&path),
        path: path.to_string_lossy().into_owned(),
        uri,
    })
}

#[tauri::command]
pub async fn local_hermes_describe_files(paths: Vec<String>) -> Result<Vec<FileDescriptor>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut seen = std::collections::HashSet::new();
        paths.into_iter().map(|path| {
            let descriptor = describe_file(&path)?;
            if !seen.insert(descriptor.path.clone()) {
                return Err(format!("duplicate attachment: {}", descriptor.name));
            }
            Ok(descriptor)
        }).collect()
    })
    .await
    .map_err(|e| format!("file description task failed: {e}"))?
}

pub(crate) fn validate_files(files: &[FileDescriptor]) -> Result<Vec<FileDescriptor>, String> {
    if files.len() > MAX_FILES {
        return Err(format!("at most {MAX_FILES} files"));
    }
    let mut seen = std::collections::HashSet::new();
    files.iter().map(|file| {
        let fresh = describe_file(&file.path)?;
        if fresh.uri != file.uri || fresh.path != file.path {
            return Err(format!("file URI does not match its path: {}", file.name));
        }
        if !seen.insert(fresh.path.clone()) {
            return Err(format!("duplicate attachment: {}", fresh.name));
        }
        Ok(fresh)
    }).collect()
}

/// A dropped or picked file, read as the pair the prompt needs. Tauri hands drops over as paths.
#[tauri::command]
pub async fn local_hermes_read_image(path: String) -> Result<ImageAttachment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(path);
        let mime = image_mime_for_path(&path).ok_or("unsupported image type")?;
        let bytes = std::fs::read(&path).map_err(|e| format!("could not read image: {e}"))?;
        if bytes.is_empty() {
            return Err("image is empty".into());
        }
        if bytes.len() > MAX_IMAGE_BYTES {
            return Err("image is larger than 8 MB".into());
        }
        Ok(ImageAttachment {
            mime_type: mime.into(),
            data: encode_base64(&bytes),
            name: path.file_name().and_then(|name| name.to_str()).unwrap_or("image").to_string(),
            size: bytes.len() as u64,
            path: Some(path.to_string_lossy().into_owned()),
            width: None,
            height: None,
        })
    })
    .await
    .map_err(|e| format!("image read task failed: {e}"))?
}

pub(crate) fn prompt_blocks(text: &str, images: &[ImageAttachment], files: &[FileDescriptor]) -> Value {
    let mut blocks = Vec::new();
    if !text.trim().is_empty() {
        blocks.push(json!({ "type": "text", "text": text }));
    }
    for image in images {
        blocks.push(json!({ "type": "image", "data": image.data, "mimeType": image.mime_type }));
    }
    for file in files {
        blocks.push(json!({ "type": "resource_link", "uri": file.uri, "name": file.name, "mimeType": file.mime_type }));
    }
    Value::Array(blocks)
}

pub(crate) fn stored_attachments(images: &[ImageAttachment], files: &[FileDescriptor]) -> Vec<StoredAttachment> {
    let mut out = Vec::with_capacity(images.len() + files.len());
    for (index, image) in images.iter().enumerate() {
        out.push(StoredAttachment {
            kind: "image".into(),
            name: if image.name.is_empty() { format!("image {}", index + 1) } else { image.name.clone() },
            extension: image.mime_type.rsplit('/').next().unwrap_or("").to_string(),
            size: image.size,
            path: image.path.clone(),
            width: image.width,
            height: image.height,
        });
    }
    out.extend(files.iter().map(|file| StoredAttachment {
        kind: "file".into(),
        name: file.name.clone(),
        extension: file.extension.clone(),
        size: file.size,
        path: Some(file.path.clone()),
        width: None,
        height: None,
    }));
    out
}

fn acp_field<'a>(value: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    value.get(camel).or_else(|| value.get(snake))
}

pub(crate) fn model_provider(id: &str, description: &str) -> String {
    if let Some(provider) = description.split("Provider:").nth(1).map(|part| part.split(['\n', '•', '·']).next().unwrap_or("").trim()).filter(|p| !p.is_empty()) {
        return provider.to_string();
    }
    let parts: Vec<&str> = id.split(':').collect();
    if parts.first() == Some(&"custom") && parts.len() > 2 {
        return parts[1].to_string();
    }
    parts.first().filter(|part| !part.is_empty()).unwrap_or(&"other").to_string()
}

pub(crate) fn model_display_name(name: &str, provider: &str) -> String {
    for separator in [" · ", " • "] {
        if let Some(short) = name.strip_prefix(&format!("{provider}{separator}")) {
            return short.to_string();
        }
    }
    name.to_string()
}

pub(crate) fn parse_controls(reply: &Value) -> HermesSessionControls {
    let mut controls = HermesSessionControls { source: "live".into(), ..Default::default() };
    if let Some(models) = reply.get("models") {
        controls.current_model_id = acp_field(models, "currentModelId", "current_model_id").and_then(Value::as_str).unwrap_or("").to_string();
        controls.available_models = acp_field(models, "availableModels", "available_models").and_then(Value::as_array).map(|items| {
            items.iter().filter_map(|item| {
                let id = acp_field(item, "modelId", "model_id")?.as_str()?.to_string();
                let description = item.get("description").and_then(Value::as_str).unwrap_or("").to_string();
                let raw_name = item.get("name").and_then(Value::as_str).filter(|name| !name.is_empty()).unwrap_or(&id);
                let provider = model_provider(&id, &description);
                let name = model_display_name(raw_name, &provider);
                Some(HermesModelChoice { id, name, provider, description })
            }).collect()
        }).unwrap_or_default();
    }
    if !controls.current_model_id.is_empty() && !controls.available_models.iter().any(|model| model.id == controls.current_model_id) {
        let id = controls.current_model_id.clone();
        controls.available_models.push(HermesModelChoice {
            name: id.clone(),
            provider: model_provider(&id, ""),
            description: String::new(),
            id,
        });
    }
    if let Some(modes) = reply.get("modes") {
        controls.current_mode_id = acp_field(modes, "currentModeId", "current_mode_id").and_then(Value::as_str).unwrap_or("").to_string();
        controls.available_modes = acp_field(modes, "availableModes", "available_modes").and_then(Value::as_array).map(|items| {
            items.iter().filter_map(|item| {
                Some(HermesModeChoice {
                    id: item.get("id")?.as_str()?.to_string(),
                    name: item.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                    description: item.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                })
            }).collect()
        }).unwrap_or_default();
    }
    controls.config_options = parse_config_options(reply.get("configOptions").or_else(|| reply.get("config_options")));
    controls
}

fn parse_config_options(value: Option<&Value>) -> Vec<HermesConfigOption> {
    value.and_then(Value::as_array).map(|items| items.iter().filter_map(|item| {
        Some(HermesConfigOption {
            id: item.get("id")?.as_str()?.to_string(),
            current_value: acp_field(item, "currentValue", "current_value")?.as_str()?.to_string(),
            options: item.get("options").and_then(Value::as_array).map(|options| options.iter().filter_map(|option| {
                Some(HermesConfigValue {
                    value: option.get("value")?.as_str()?.to_string(),
                    name: option.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                })
            }).collect()).unwrap_or_default(),
        })
    }).collect()).unwrap_or_default()
}

pub(crate) fn mode_to_policy(mode: &str) -> Option<&'static str> {
    match mode {
        "default" => Some("ask"),
        "accept_edits" => Some("workspace_session"),
        "dont_ask" => Some("session"),
        _ => None,
    }
}

pub(crate) fn policy_to_mode(policy: &str) -> Option<&'static str> {
    match policy {
        "ask" => Some("default"),
        "workspace_session" => Some("accept_edits"),
        "session" => Some("dont_ask"),
        _ => None,
    }
}

fn absorb_config_options(controls: &mut HermesSessionControls, options: Vec<HermesConfigOption>) {
    controls.config_options = options;
    if let Some(model) = controls.config_options.iter().find(|option| option.id == "model") {
        controls.current_model_id = model.current_value.clone();
    }
    if let Some(mode) = controls.config_options.iter().find(|option| option.id == "edit_approval_policy").and_then(|option| policy_to_mode(&option.current_value)) {
        controls.current_mode_id = mode.into();
    }
}

pub(crate) enum SetterTarget {
    Model(String),
    Mode(String),
}

pub(crate) fn apply_setter_reply(controls: &mut HermesSessionControls, reply: &Value, target: SetterTarget) {
    let options = parse_config_options(reply.get("configOptions").or_else(|| reply.get("config_options")));
    let committed_model = options.iter().find(|option| option.id == "model").map(|option| option.current_value.clone());
    let committed_mode = options.iter().find(|option| option.id == "edit_approval_policy").and_then(|option| policy_to_mode(&option.current_value));
    if options.is_empty() {
        match target {
            SetterTarget::Model(model) => controls.current_model_id = model,
            SetterTarget::Mode(mode) => controls.current_mode_id = mode,
        }
    } else {
        absorb_config_options(controls, options);
        match target {
            SetterTarget::Model(model) => controls.current_model_id = committed_model.unwrap_or(model),
            SetterTarget::Mode(mode) => controls.current_mode_id = committed_mode.map(str::to_string).unwrap_or(mode),
        }
    }
    controls.source = "live".into();
}

pub(crate) fn apply_control_update(controls: &mut HermesSessionControls, update: &Value) -> bool {
    match update.get("sessionUpdate").and_then(Value::as_str).unwrap_or("") {
        "config_option_update" => {
            let options = parse_config_options(update.get("configOptions").or_else(|| update.get("config_options")));
            if options.is_empty() {
                return false;
            }
            absorb_config_options(controls, options);
            controls.source = "live".into();
            true
        }
        "current_mode_update" => {
            let Some(mode) = acp_field(update, "currentModeId", "current_mode_id").and_then(Value::as_str) else { return false };
            controls.current_mode_id = mode.to_string();
            if let Some(policy) = mode_to_policy(mode) {
                if let Some(option) = controls.config_options.iter_mut().find(|option| option.id == "edit_approval_policy") {
                    option.current_value = policy.into();
                }
            }
            controls.source = "live".into();
            true
        }
        _ => false,
    }
}

fn cached_controls(session: &StoredSession) -> HermesSessionControls {
    let mut controls = HermesSessionControls {
        current_model_id: session.current_model_id.clone(),
        current_mode_id: session.current_mode_id.clone(),
        source: "cached".into(),
        ..Default::default()
    };
    if !controls.current_model_id.is_empty() {
        let name = if session.current_model_name.is_empty() { controls.current_model_id.clone() } else { session.current_model_name.clone() };
        controls.available_models.push(HermesModelChoice {
            provider: model_provider(&controls.current_model_id, ""),
            name,
            id: controls.current_model_id.clone(),
            description: String::new(),
        });
    }
    controls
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
    let redacted = crate::local::redact::redact_secrets(detail.trim());
    truncate_chars(&redacted, TOOL_DETAIL_MAX_CHARS)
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

fn map_tool_status(raw: &str) -> Option<&'static str> {
    match raw {
        "in_progress" => Some("running"),
        "pending" => Some("pending"),
        "completed" => Some("done"),
        "failed" => Some("error"),
        "cancelled" => Some("denied"),
        _ => None,
    }
}

impl StoredTool {
    pub(crate) fn from_tool_call(tool_call: &Value) -> Self {
        let initial_status = tool_call
            .get("status")
            .and_then(Value::as_str)
            .and_then(map_tool_status)
            .unwrap_or("running");
        Self {
            id: tool_call.get("toolCallId").and_then(Value::as_str).unwrap_or("").to_string(),
            name: tool_name(tool_call),
            detail: tool_detail(tool_call),
            status: initial_status.into(),
        }
    }

    pub(crate) fn apply_status(&mut self, tool_call: &Value) {
        if let Some(status) = tool_call.get("status").and_then(Value::as_str).and_then(map_tool_status) {
            self.status = status.into();
        }
        let has_title = tool_call.get("title").and_then(Value::as_str).is_some_and(|t| !t.trim().is_empty());
        let has_kind = tool_call.get("kind").and_then(Value::as_str).is_some_and(|k| !k.trim().is_empty());
        if (has_title || has_kind) && (self.name.is_empty() || self.name == "other") {
            let next_name = tool_name(tool_call);
            if !next_name.is_empty() && next_name != "other" {
                self.name = next_name;
            }
        }
        let next_detail = tool_detail(tool_call);
        if !next_detail.is_empty() && self.detail.is_empty() {
            self.detail = next_detail;
        }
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
            let call = update.get("toolCall").unwrap_or(update);
            let tool = StoredTool::from_tool_call(call);
            turn.tools.push(tool);
            UpdateEffect::Tool(turn.tools.len() - 1)
        }
        "tool_call_update" => {
            let call = update.get("toolCall").unwrap_or(update);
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
        pick("allow_once", &["allow_once", "allow_always", "allow_session"]),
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

pub(crate) struct State {
    app: Option<AppHandle>,
    pub(crate) config: ChatConfig,
    pub(crate) orca: crate::local::orca_bot_chat::OrcaRuntime,
    client: Option<Arc<Client>>,
    client_profile: Option<String>,
    client_cwd: Option<String>,
    controls: HashMap<String, HermesSessionControls>,
    pub(crate) generation: u64,
    pub(crate) read_revision: u64,
    pub(crate) applied_revision: u64,
    pub(crate) turn: Option<StoredMessage>,
    turn_key: Option<String>,
    turn_prompt_id: Option<u64>,
    permission: Option<PermissionBanner>,
    permission_owner: Option<PermissionOwner>,
    cancel_requested: bool,
    notice: Option<crate::local::orca_bot_chat::ChatNotice>,
    chat_visible: bool,
    pub(crate) state: &'static str,
}

static STATE: OnceLock<Mutex<State>> = OnceLock::new();
static CONNECT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static PERSIST_WRITE: OnceLock<Mutex<()>> = OnceLock::new();
static PERSIST_SEQ: AtomicU64 = AtomicU64::new(0);
static PERSIST_WRITTEN: AtomicU64 = AtomicU64::new(0);
static CHAT_VISIBILITY_SEQ: AtomicU64 = AtomicU64::new(0);
static NEXT_ID: AtomicU64 = AtomicU64::new(10);

fn state() -> &'static Mutex<State> {
    STATE.get_or_init(|| {
        let mut config = load_config().unwrap_or_default();
        let migrated = crate::local::orca_bot_chat::migrate_legacy_config(&mut config, &home_dir());
        let orca = crate::local::orca_bot_chat::OrcaRuntime {
            notice: migrated.then(|| crate::local::orca_bot_chat::ChatNotice {
                code: "legacy_orca_identity_removed".into(),
                message: "旧的 Hermes Bot 目录身份已移除，请重新选择 Orca Bot。".into(),
                can_open: false,
            }),
            ..Default::default()
        };
        Mutex::new(State {
        app: None,
        config,
        orca,
        client: None,
        client_profile: None,
        client_cwd: None,
        controls: HashMap::new(),
        generation: 0,
        read_revision: 0,
        applied_revision: 0,
        turn: None,
        turn_key: None,
        turn_prompt_id: None,
        permission: None,
        permission_owner: None,
        cancel_requested: false,
        notice: None,
        chat_visible: false,
        state: "offline",
        })
    })
}

pub fn current_hotkey() -> String {
    with_state(|s| s.config.hotkey.clone())
}

pub(crate) fn with_state<T>(f: impl FnOnce(&mut State) -> T) -> T {
    let mut guard = state().lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

fn state_path() -> PathBuf {
    crate::config::app_data_dir().join(STATE_FILE)
}

fn load_config() -> Option<ChatConfig> {
    serde_json::from_str(&std::fs::read_to_string(state_path()).ok()?).ok()
}

fn should_write_snapshot(seq: u64, written: u64) -> bool {
    seq >= written
}

fn write_config_bytes(path: &Path, body: &[u8], seq: u64, written: &AtomicU64, write_lock: &Mutex<()>) {
    let _guard = write_lock.lock().unwrap_or_else(|e| e.into_inner());
    if !should_write_snapshot(seq, written.load(Ordering::SeqCst)) {
        return;
    }
    if let Some(dir) = path.parent() {
        if std::fs::create_dir_all(dir).is_err() {
            return;
        }
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, body).is_ok() && std::fs::rename(&tmp, &path).is_ok() {
        written.store(seq, Ordering::SeqCst);
    }
}

pub(crate) fn persist() {
    // Sequence and clone share the STATE lock so sequence order is also snapshot recency order.
    let (seq, snapshot) = with_state(|s| (PERSIST_SEQ.fetch_add(1, Ordering::SeqCst) + 1, s.config.clone()));
    let body = serde_json::to_vec(&snapshot).unwrap_or_default();
    write_config_bytes(&state_path(), &body, seq, &PERSIST_WRITTEN, PERSIST_WRITE.get_or_init(|| Mutex::new(())));
}

pub(crate) fn persist_chat_config() {
    persist();
}

pub(crate) fn window_config() -> ChatWindowConfig {
    with_state(|s| s.config.window.clone())
}

pub(crate) fn update_window_config(update: impl FnOnce(&mut ChatWindowConfig)) {
    with_state(|s| update(&mut s.config.window));
}

fn remember_model(model_id: &str) {
    if model_id.is_empty() {
        return;
    }
    with_state(|s| {
        s.config.recent_models.retain(|id| id != model_id);
        s.config.recent_models.insert(0, model_id.to_string());
        s.config.recent_models.truncate(3);
    });
}

fn remember_cwd(cwd: &str) {
    with_state(|s| {
        s.config.recent_cwds.retain(|entry| entry != cwd);
        s.config.recent_cwds.insert(0, cwd.to_string());
        s.config.recent_cwds.truncate(5);
    });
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

fn hermes_profiles_dir() -> PathBuf {
    home_dir().join(".hermes").join("profiles")
}

fn identity_view(cwd: &str) -> IdentityView {
    IdentityView {
        bot_name: String::new(),
        cwd: cwd.to_string(),
        profile: with_state(|s| s.config.profile.clone()).unwrap_or_else(|| "default".into()),
    }
}

fn current_messages(key: &str) -> Vec<StoredMessage> {
    with_state(|s| s.config.sessions.get(key).map(|x| x.messages.clone()).unwrap_or_default())
}

pub(crate) fn emit_chat(app: &AppHandle, event: &ChatEvent) {
    let _ = app.emit_to(crate::local::chat_window::CHAT_WINDOW_LABEL, CHAT_EVENT, event);
}

fn set_hermes_notice(app: &AppHandle, notice: Option<crate::local::orca_bot_chat::ChatNotice>) {
    let changed = with_state(|s| {
        if s.notice == notice {
            return false;
        }
        s.notice = notice.clone();
        true
    });
    if changed {
        emit_chat(app, &ChatEvent::Notice { notice });
    }
}

fn silence_due(last_event_at: u64, now: u64) -> bool {
    now.saturating_sub(last_event_at) >= SILENCE_TIMEOUT_MS
}

fn should_emit_silence(last_event_at: u64, now: u64, permission_active: bool) -> bool {
    !permission_active && silence_due(last_event_at, now)
}

fn touch_client(app: &AppHandle, client: &Client) {
    client.last_event_at.store(crate::mcp::now_epoch_ms(), Ordering::SeqCst);
    let should_clear = with_state(|s| s.notice.as_ref().is_some_and(|notice| notice.code == "hermes_silence"));
    if should_clear {
        set_hermes_notice(app, None);
    }
}

fn spawn_silence_watcher(app: AppHandle, client: Arc<Client>, turn_id: String, prompt_id: u64) {
    std::thread::spawn(move || loop {
        let last_event_at = client.last_event_at.load(Ordering::SeqCst);
        let now = crate::mcp::now_epoch_ms();
        let active = with_state(|s| {
            s.turn.as_ref().is_some_and(|turn| turn.id == turn_id)
                && s.turn_prompt_id == Some(prompt_id)
                && s.client.as_ref().is_some_and(|current| Arc::ptr_eq(current, &client))
        });
        if !active {
            return;
        }
        let permission_active = with_state(|s| s.permission.is_some());
        if should_emit_silence(last_event_at, now, permission_active) {
            set_hermes_notice(&app, Some(crate::local::orca_bot_chat::ChatNotice {
                code: "hermes_silence".into(),
                message: "180 秒未收到 Hermes 事件，仍在等待；可停止后重连。".into(),
                can_open: false,
            }));
        }
        std::thread::sleep(Duration::from_secs(1));
    });
}

fn is_trusted_hooks_cwd_in(cwd: &str, home: &Path) -> bool {
    Path::new(cwd) == home
}

fn is_trusted_hooks_cwd(cwd: &str) -> bool {
    is_trusted_hooks_cwd_in(cwd, &home_dir())
}

pub(crate) fn emit_menu_status(app: &AppHandle) {
    let status = status_for(app, "");
    let _ = app.emit_to("menu", "kuro-hermes-status", &status);
}

pub(crate) fn emit_state_sync(app: &AppHandle) {
    let state = local_hermes_state(app.clone());
    let _ = app.emit_to(crate::local::chat_window::CHAT_WINDOW_LABEL, "kuro-chat-state", &state);
    emit_menu_status(app);
}

pub(crate) fn set_state(app: &AppHandle, new_state: &'static str) {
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
    emit_agent_for(app, SOURCE, AGENT_SESSION, status, tool);
}

pub(crate) fn emit_agent_for(app: &AppHandle, source: &str, session: &str, status: &str, tool: Option<&str>) {
    let event = AgentCompanionEvent {
        kind: "status".into(),
        status: Some(status.into()),
        source: Some(source.into()),
        session: Some(session.into()),
        tool: tool.map(str::to_string),
        ts: crate::mcp::now_epoch_ms(),
        ..Default::default()
    };
    let _ = app.emit("kuro-agent-event", &event);
    crate::local::obs_gate::emit_agent_event(&event);
}

pub(crate) fn remember_app(app: &AppHandle) {
    with_state(|s| {
        if s.app.is_none() {
            s.app = Some(app.clone());
        }
    });
}

struct ReplayGuard<'a>(&'a AtomicBool);

impl Drop for ReplayGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct Client {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, SyncSender<Result<Value, String>>>>,
    early_updates: Mutex<Vec<Value>>,
    prompt_id: AtomicU64,
    generation: AtomicU64,
    last_event_at: AtomicU64,
    loaded_session: Mutex<Option<(String, String)>>,
    replaying: Arc<AtomicBool>,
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

    fn respond_error(&self, id: &Value, code: i64, message: &str) -> Result<(), String> {
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
    }

    fn begin_prompt(&self, session_id: &str, prompt: Value) -> Result<u64, String> {
        let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
        self.prompt_id.store(id, Ordering::SeqCst);
        if let Err(error) = self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": "session/prompt", "params": { "sessionId": session_id, "prompt": prompt } })) {
            self.prompt_id.store(0, Ordering::SeqCst);
            return Err(error);
        }
        Ok(id)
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

fn start_client(app: &AppHandle, profile: Option<&str>, cwd: &str, generation: u64) -> Result<Arc<Client>, String> {
    set_state(app, "connecting");
    let client = launch(Some(app.clone()), profile, cwd)?;
    client.generation.store(generation, Ordering::SeqCst);
    Ok(client)
}

/// Starts `hermes acp` and runs the handshake. Without an app the reader only answers requests.
fn launch(app: Option<AppHandle>, profile: Option<&str>, cwd: &str) -> Result<Arc<Client>, String> {
    let bin = hermes_bin().ok_or_else(|| "hermes cli not found".to_string())?;
    let mut command = Command::new(bin);
    let args: &[&str] = if is_trusted_hooks_cwd(cwd) {
        &["acp", "--accept-hooks"]
    } else {
        &["acp"]
    };
    command
        .args(args)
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
        early_updates: Mutex::new(Vec::new()),
        prompt_id: AtomicU64::new(0),
        generation: AtomicU64::new(0),
        last_event_at: AtomicU64::new(crate::mcp::now_epoch_ms()),
        loaded_session: Mutex::new(None),
        replaying: Arc::new(AtomicBool::new(false)),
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
                            let _ = client.respond_error(id, -32601, "method not supported by kurocat");
                        }
                    }
                }
            } else if let Some(id) = message.get("id").and_then(Value::as_u64) {
                dispatch_response(app.as_ref(), &client, id, message);
            } else if message.get("method").and_then(Value::as_str) == Some("session/update") {
                if let Some(app) = &app {
                    if !client.replaying.load(Ordering::SeqCst) {
                        handle_update(app, &client, message.get("params").unwrap_or(&Value::Null));
                    }
                }
            }
        }
        client.alive.store(false, Ordering::SeqCst);
        let Some(app) = app else { return };
        let still_current = with_state(|s| {
            if s.client.as_ref().is_some_and(|c| Arc::ptr_eq(c, &client)) {
                s.client = None;
                s.client_profile = None;
                s.client_cwd = None;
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
            touch_client(app, client);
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

fn permission_owner_matches(s: &State, owner: &PermissionOwner) -> bool {
    s.generation == owner.generation
        && s.turn.as_ref().is_some_and(|turn| turn.id == owner.turn_id)
        && s.client.as_ref().is_some_and(|client| Arc::ptr_eq(client, &owner.client))
}

fn handle_server_request(app: &AppHandle, client: &Arc<Client>, message: &Value) {
    let Some(id) = message.get("id").cloned() else { return };
    if message.get("method").and_then(Value::as_str) != Some("session/request_permission") {
        let _ = client.respond_error(&id, -32601, "method not supported by kurocat");
        return;
    }
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let client = client.clone();
    let app = app.clone();
    std::thread::spawn(move || {
        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
        let (allow, deny) = permission_option_ids(params.get("options").unwrap_or(&Value::Null));
        if allow.is_none() || deny.is_none() {
            let _ = client.respond(&id, json!({ "outcome": { "outcome": "cancelled" } }));
            return;
        }
        let owner = with_state(|s| {
            if event_key_locked(s, &client, &params).is_none() {
                return None;
            }
            Some(PermissionOwner { generation: s.generation, turn_id: s.turn.as_ref()?.id.clone(), client: client.clone() })
        });
        let Some(owner) = owner else {
            let _ = client.respond(&id, json!({ "outcome": { "outcome": "cancelled" } }));
            return;
        };
        touch_client(&app, &client);
        let detail = truncate_chars(&tool_detail(&tool_call), ASK_DETAIL_MAX_CHARS);
        let title = tool_name(&tool_call);
        let banner = PermissionBanner { ask_id: None, title: title.clone(), detail: detail.clone() };
        with_state(|s| {
            s.permission = Some(banner);
            s.permission_owner = Some(owner.clone());
        });
        mark_waiting_tool(&app, &tool_call, "pending");
        set_state(&app, "waiting");
        emit_agent(&app, "waiting", Some(&title));
        emit_chat(&app, &ChatEvent::Permission { waiting: true, title: title.clone(), detail: detail.clone(), ask_id: None });
        let zh = crate::i18n::effective_locale(&crate::config::load_settings().language).to_ascii_lowercase().starts_with("zh");
        let app_for_observer = app.clone();
        let owner_for_observer = owner.clone();
        let title_for_observer = title.clone();
        let detail_for_observer = detail.clone();
        let reply = crate::local::decision_mcp::execute_ask_blocking_observed(&ask_request(&tool_call, zh), move |ask_id| {
            let assigned = with_state(|s| {
                if !permission_owner_matches(s, &owner_for_observer) {
                    return false;
                }
                let Some(permission) = s.permission.as_mut() else { return false };
                permission.ask_id = Some(ask_id);
                true
            });
            if assigned {
                emit_chat(&app_for_observer, &ChatEvent::Permission { waiting: true, title: title_for_observer, detail: detail_for_observer, ask_id: Some(ask_id) });
            }
        });
        touch_client(&app, &client);
        let outcome = permission_outcome(&reply.unwrap_or(Value::Null), allow.as_deref(), deny.as_deref());
        let allowed = outcome.pointer("/outcome/outcome").and_then(Value::as_str) == Some("selected")
            && outcome.pointer("/outcome/optionId").and_then(Value::as_str) == allow.as_deref();
        let cleared_ask_id = with_state(|s| {
            if !permission_owner_matches(s, &owner) {
                return None;
            }
            let ask_id = s.permission.as_ref().and_then(|permission| permission.ask_id);
            s.permission = None;
            s.permission_owner = None;
            Some(ask_id)
        });
        if let Some(ask_id) = cleared_ask_id {
            emit_chat(&app, &ChatEvent::Permission { waiting: false, title, detail, ask_id });
        }
        if with_state(|s| s.turn.is_some()) {
            mark_waiting_tool(&app, &tool_call, if allowed { "running" } else { "denied" });
            set_state(&app, if allowed { "working" } else { "busy" });
        } else {
            set_state(&app, "ready");
        }
        let _ = client.respond(&id, outcome);
    });
}

fn mark_waiting_tool(app: &AppHandle, tool_call: &Value, status: &str) {
    let id = tool_call.get("toolCallId").and_then(Value::as_str).unwrap_or("").to_string();
    let event = with_state(|s| {
        let turn = s.turn.as_mut()?;
        let index = turn.tools.iter().position(|t| t.id == id && !id.is_empty())?;
        turn.tools[index].status = status.into();
        Some(ChatEvent::Tool { id: turn.id.clone(), tool: turn.tools[index].clone() })
    });
    if let Some(event) = event {
        emit_chat(app, &event);
    }
}

fn session_key_locked(s: &State, client: &Arc<Client>, params: &Value) -> Option<String> {
    if client.generation.load(Ordering::SeqCst) != s.generation
        || !s.client.as_ref().is_some_and(|current| Arc::ptr_eq(current, client))
    {
        return None;
    }
    let cwd = resolve_cwd(&s.config.cwd);
    let key = identity_key(s.config.profile.as_deref(), &cwd);
    let session_id = params.get("sessionId").and_then(Value::as_str)?;
    let expected = s.config.sessions.get(&key).map(|session| session.id.clone()).filter(|id| !id.is_empty()).or_else(|| {
        client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|(loaded_key, id)| (loaded_key == &key).then_some(id.clone()))
    })?;
    (session_id == expected).then_some(key)
}

fn prompt_matches(turn_prompt_id: Option<u64>, client_prompt_id: u64) -> bool {
    client_prompt_id != 0 && turn_prompt_id == Some(client_prompt_id)
}

fn event_key_locked(s: &State, client: &Arc<Client>, params: &Value) -> Option<String> {
    if !prompt_matches(s.turn_prompt_id, client.prompt_id.load(Ordering::SeqCst)) {
        return None;
    }
    session_key_locked(s, client, params)
}

fn handle_update(app: &AppHandle, client: &Arc<Client>, params: &Value) {
    let Some(update) = params.get("update") else { return };
    let kind = update.get("sessionUpdate").and_then(Value::as_str).unwrap_or("");
    if kind == "config_option_update" || kind == "current_mode_update" {
        let changed = with_state(|s| {
            let Some(key) = session_key_locked(s, client, params) else { return false };
            let controls = s.controls.get(&key).cloned().unwrap_or_else(|| s.config.sessions.get(&key).map(cached_controls).unwrap_or_default());
            let mut controls = controls;
            if !apply_control_update(&mut controls, update) {
                return false;
            }
            if let Some(session) = s.config.sessions.get_mut(&key) {
                session.current_model_id = controls.current_model_id.clone();
                session.current_model_name = controls.available_models.iter().find(|model| model.id == controls.current_model_id).map(|model| model.name.clone()).unwrap_or_default();
                session.current_mode_id = controls.current_mode_id.clone();
            }
            s.controls.insert(key, controls);
            true
        });
        if changed {
            touch_client(app, client);
            persist();
            emit_state_sync(app);
        }
        return;
    }
    let buffer_until_bound = with_state(|s| {
        s.turn.is_some()
            && s.turn_prompt_id.is_none()
            && s.client.as_ref().is_some_and(|current| Arc::ptr_eq(current, client))
            && client.prompt_id.load(Ordering::SeqCst) != 0
    });
    if buffer_until_bound {
        client.early_updates.lock().unwrap_or_else(|e| e.into_inner()).push(params.clone());
        return;
    }
    let title = update.get("title").and_then(Value::as_str).map(str::to_string);
    let used = update.get("used").and_then(Value::as_u64);
    let size = update.get("size").and_then(Value::as_u64);
    let (turn_id, effect, tool) = with_state(|s| {
        if event_key_locked(s, client, params).is_none() {
            return (String::new(), UpdateEffect::None, None);
        }
        match s.turn.as_mut() {
            Some(turn) => {
                let effect = apply_update(update, turn);
                let tool = match effect {
                    UpdateEffect::Tool(index) => turn.tools.get(index).cloned(),
                    _ => None,
                };
                (turn.id.clone(), effect, tool)
            }
            None => (String::new(), UpdateEffect::None, None),
        }
    });
    if turn_id.is_empty() {
        return;
    }
    touch_client(app, client);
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

pub(crate) fn client_can_be_reused(alive: bool, client_profile: Option<&str>, profile: Option<&str>, client_cwd: Option<&str>, cwd: &str) -> bool {
    alive && client_profile == profile && client_cwd == Some(cwd)
}

fn connect(app: &AppHandle) -> Result<(Arc<Client>, String), String> {
    let _guard = CONNECT_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner());
    let (profile, configured_cwd, generation) = with_state(|s| (s.config.profile.clone(), s.config.cwd.clone(), s.generation));
    let cwd = resolve_cwd(&configured_cwd);
    let key = identity_key(profile.as_deref(), &cwd);
    let existing = with_state(|s| {
        s.client
            .as_ref()
            .filter(|client| client_can_be_reused(
                client.alive.load(Ordering::SeqCst),
                s.client_profile.as_deref(),
                profile.as_deref(),
                s.client_cwd.as_deref(),
                &cwd,
            ))
            .cloned()
    });
    let client = match existing {
        Some(client) => client,
        None => {
            if let Some(old) = with_state(|s| s.client.take()) {
                old.stop();
            }
            let client = start_client(app, profile.as_deref(), &cwd, generation)?;
            with_state(|s| {
                if s.generation != generation {
                    return Err("session changed while connecting".to_string());
                }
                s.client = Some(client.clone());
                s.client_profile = profile.clone();
                s.client_cwd = Some(cwd.clone());
                Ok(())
            })?;
            client
        }
    };
    let session_id = ensure_session(&client, &key, &cwd, generation)?;
    let busy = with_state(|s| s.turn.is_some());
    if !busy {
        set_state(app, "ready");
    }
    Ok((client, session_id))
}

fn commit_controls(client: &Arc<Client>, key: &str, generation: u64, controls: HermesSessionControls) -> Result<(), String> {
    with_state(|s| {
        if s.generation != generation || !s.client.as_ref().is_some_and(|current| Arc::ptr_eq(current, client)) {
            return Err("discarded stale session controls".to_string());
        }
        if let Some(session) = s.config.sessions.get_mut(key) {
            session.current_model_id = controls.current_model_id.clone();
            session.current_model_name = controls.available_models.iter().find(|model| model.id == controls.current_model_id).map(|model| model.name.clone()).unwrap_or_default();
            session.current_mode_id = controls.current_mode_id.clone();
        }
        s.controls.insert(key.to_string(), controls);
        Ok(())
    })?;
    persist();
    Ok(())
}

fn ensure_session(client: &Arc<Client>, key: &str, cwd: &str, generation: u64) -> Result<String, String> {
    let stored = with_state(|s| s.config.sessions.get(key).filter(|x| !x.id.is_empty()).map(|x| x.id.clone()));
    if let Some(id) = stored {
        let already_loaded = client
            .loaded_session
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|(loaded_key, session_id)| loaded_key == key && session_id == &id);
        if already_loaded {
            return Ok(id);
        }
        let loaded = {
            client.replaying.store(true, Ordering::SeqCst);
            let _guard = ReplayGuard(&client.replaying);
            client.request("session/load", json!({ "sessionId": id, "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT)
        };
        if let Ok(reply) = loaded {
            with_state(|s| {
                if s.generation != generation {
                    return Err("discarded stale session load".to_string());
                }
                Ok(())
            })?;
            *client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()) = Some((key.to_string(), id.clone()));
            commit_controls(client, key, generation, parse_controls(&reply))?;
            return Ok(id);
        }
        with_state(|s| {
            if let Some(session) = s.config.sessions.get_mut(key) {
                session.id.clear();
            }
        });
        persist();
    }
    let reply = client.request("session/new", json!({ "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT)?;
    let id = reply.get("sessionId").and_then(Value::as_str).ok_or("hermes acp session/new returned no sessionId")?.to_string();
    with_state(|s| {
        if s.generation != generation {
            return Err("discarded stale new session".to_string());
        }
        let session = s.config.sessions.entry(key.to_string()).or_default();
        session.id = id.clone();
        session.updated_at = crate::mcp::now_epoch_ms();
        Ok(())
    })?;
    *client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()) = Some((key.to_string(), id.clone()));
    commit_controls(client, key, generation, parse_controls(&reply))?;
    persist();
    Ok(id)
}

pub(crate) fn prepare_shortcut(
    alive: bool,
    client_profile: Option<&str>,
    profile: Option<&str>,
    client_cwd: Option<&str>,
    cwd: &str,
    loaded: Option<&(String, String)>,
    key: &str,
    session_id: &str,
    source: &str,
) -> bool {
    alive
        && client_profile == profile
        && client_cwd == Some(cwd)
        && loaded.is_some_and(|(loaded_key, id)| loaded_key == key && id == session_id && !id.is_empty())
        && source == "live"
}

fn prepare_blocking(app: &AppHandle) -> Result<HermesChatState, String> {
    if with_state(|s| s.config.backend == "orca") {
        return crate::local::orca_bot_chat::prepare(app);
    }
    let shortcut = with_state(|s| {
        let cwd = resolve_cwd(&s.config.cwd);
        let key = identity_key(s.config.profile.as_deref(), &cwd);
        let session_id = s.config.sessions.get(&key).map(|session| session.id.clone()).unwrap_or_default();
        let loaded = s.client.as_ref().and_then(|client| client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()).clone());
        let source = s.controls.get(&key).map(|controls| controls.source.as_str()).unwrap_or("");
        s.client.as_ref().is_some_and(|client| prepare_shortcut(
            client.alive.load(Ordering::SeqCst),
            s.client_profile.as_deref(),
            s.config.profile.as_deref(),
            s.client_cwd.as_deref(),
            &cwd,
            loaded.as_ref(),
            &key,
            &session_id,
            source,
        ))
    });
    if shortcut {
        return Ok(local_hermes_state(app.clone()));
    }
    connect(app)?;
    emit_state_sync(app);
    Ok(local_hermes_state(app.clone()))
}

fn fail_turn(app: &AppHandle, message: &str) {
    let (turn, key) = with_state(|s| {
        s.permission = None;
        s.permission_owner = None;
        s.cancel_requested = false;
        s.turn_prompt_id = None;
        (s.turn.take(), s.turn_key.take())
    });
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
    set_hermes_notice(app, None);
}

fn finish_turn(app: &AppHandle, reply: Result<Value, String>) {
    let (turn, key) = with_state(|s| {
        s.permission = None;
        s.permission_owner = None;
        s.cancel_requested = false;
        s.turn_prompt_id = None;
        (s.turn.take(), s.turn_key.take())
    });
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
    set_hermes_notice(app, None);
}

fn optimistic_rollback_ids(turn_id: &str) -> Vec<String> {
    let user_id = turn_id.strip_prefix("m-").map(|suffix| format!("u-{suffix}")).unwrap_or_default();
    vec![user_id, turn_id.to_string()].into_iter().filter(|id| !id.is_empty()).collect()
}

fn rollback_unsent_turn(app: &AppHandle, turn_id: &str, text: String, images: Vec<ImageAttachment>, files: Vec<FileDescriptor>, message: String) {
    let rollback_ids = optimistic_rollback_ids(turn_id);
    let rolled_back = with_state(|s| {
        if !s.turn.as_ref().is_some_and(|turn| turn.id == turn_id) {
            return false;
        }
        if let Some(key) = s.turn_key.as_ref() {
            if let Some(session) = s.config.sessions.get_mut(key) {
                session.messages.retain(|stored| !rollback_ids.contains(&stored.id));
                session.updated_at = crate::mcp::now_epoch_ms();
            }
        }
        s.turn = None;
        s.turn_key = None;
        s.turn_prompt_id = None;
        s.permission = None;
        s.permission_owner = None;
        s.cancel_requested = false;
        true
    });
    if !rolled_back {
        return;
    }
    persist();
    emit_chat(app, &ChatEvent::RestoreDraft { text, images, files, message, rollback_ids });
    emit_agent(app, "error", None);
    set_state(app, "offline");
    set_hermes_notice(app, None);
    emit_menu_status(app);
}

fn send_flow(app: AppHandle, turn_id: String, text: String, images: Vec<ImageAttachment>, files: Vec<FileDescriptor>) {
    let (client, session_id) = match connect(&app) {
        Ok(connected) => connected,
        Err(error) => {
            rollback_unsent_turn(&app, &turn_id, text, images, files, error);
            return;
        }
    };
    if with_state(|s| s.cancel_requested) {
        finish_turn(&app, Ok(json!({ "stopReason": "cancelled" })));
        return;
    }
    let prompt_id = match client.begin_prompt(&session_id, prompt_blocks(&text, &images, &files)) {
        Ok(id) => id,
        Err(error) => {
            // A write was attempted: delivery is unknown, so never restore a draft here.
            fail_turn(&app, &error);
            set_state(&app, "offline");
            return;
        }
    };
    let bound = with_state(|s| {
        if !s.turn.as_ref().is_some_and(|turn| turn.id == turn_id) {
            return false;
        }
        s.turn_prompt_id = Some(prompt_id);
        true
    });
    if !bound {
        client.prompt_id.store(0, Ordering::SeqCst);
        client.early_updates.lock().unwrap_or_else(|e| e.into_inner()).clear();
        return;
    }
    touch_client(&app, &client);
    let early_updates = std::mem::take(&mut *client.early_updates.lock().unwrap_or_else(|e| e.into_inner()));
    for params in early_updates {
        handle_update(&app, &client, &params);
    }
    spawn_silence_watcher(app, client, turn_id, prompt_id);
}

fn can_recycle_client(turn_active: bool, permission_active: bool) -> bool {
    !turn_active && !permission_active
}

pub(crate) fn recycle_client(app: &AppHandle, reason: &str) -> bool {
    let client = with_state(|s| {
        if !can_recycle_client(s.turn.is_some(), s.permission.is_some()) {
            return None;
        }
        s.turn_prompt_id = None;
        s.client_profile = None;
        s.client_cwd = None;
        s.client.take()
    });
    let Some(client) = client else { return false };
    client.prompt_id.store(0, Ordering::SeqCst);
    client.stop();
    if with_state(|s| s.config.backend == "hermes") {
        set_state(app, "offline");
        emit_state_sync(app);
    }
    let _ = reason;
    true
}

fn should_recycle_hidden(visible: bool, turn_active: bool, permission_active: bool, hidden_ms: u64) -> bool {
    !visible && hidden_ms >= HIDDEN_RECYCLE_MS && can_recycle_client(turn_active, permission_active)
}

pub(crate) fn note_window_visibility(app: &AppHandle, visible: bool) {
    with_state(|s| s.chat_visible = visible);
    let token = CHAT_VISIBILITY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    if visible {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(HIDDEN_RECYCLE_MS));
        if CHAT_VISIBILITY_SEQ.load(Ordering::SeqCst) != token {
            return;
        }
        let native_visible = app.get_webview_window(crate::local::chat_window::CHAT_WINDOW_LABEL)
            .and_then(|window| window.is_visible().ok())
            .unwrap_or(false);
        let should_recycle = with_state(|s| should_recycle_hidden(native_visible || s.chat_visible, s.turn.is_some(), s.permission.is_some(), HIDDEN_RECYCLE_MS));
        if should_recycle {
            recycle_client(&app, "hidden_idle");
        }
    });
}

pub fn shutdown() {
    CHAT_VISIBILITY_SEQ.fetch_add(1, Ordering::SeqCst);
    if let Some(app) = with_state(|s| s.app.clone()) {
        crate::local::orca_bot_chat::cancel(&app);
    }
    let client = with_state(|s| s.client.take());
    if let Some(client) = client {
        client.stop();
    }
}

#[tauri::command]
pub fn local_hermes_state(app: AppHandle) -> HermesChatState {
    remember_app(&app);
    if with_state(|s| s.config.backend == "orca") {
        return crate::local::orca_bot_chat::snapshot(&app);
    }
    let (configured_cwd, profile, state, hide_on_blur, hotkey, live_turn, live_key, live_perm) = with_state(|s| {
        (
            s.config.cwd.clone(),
            s.config.profile.clone(),
            s.state,
            s.config.hide_on_blur,
            s.config.hotkey.clone(),
            s.turn.clone(),
            s.turn_key.clone(),
            s.permission.clone(),
        )
    });
    let cwd = resolve_cwd(&configured_cwd);
    let key = identity_key(profile.as_deref(), &cwd);
    let (controls, window, recent_models, recent_cwds) = with_state(|s| {
        let controls = s.controls.get(&key).cloned().or_else(|| s.config.sessions.get(&key).map(cached_controls)).unwrap_or_else(|| HermesSessionControls { source: "cached".into(), ..Default::default() });
        (controls, s.config.window.clone(), s.config.recent_models.clone(), s.config.recent_cwds.clone())
    });
    let mut messages = current_messages(&key);
    let mut streaming_id = None;
    let mut permission = None;
    if let Some(turn) = live_turn {
        if live_key.as_deref() == Some(key.as_str()) {
            streaming_id = Some(turn.id.clone());
            permission = live_perm;
            messages.push(turn);
        }
    }
    let profiles = scan_profiles(&hermes_profiles_dir());
    let identity = IdentityView {
        bot_name: String::new(),
        cwd: cwd.clone(),
        profile: profile.unwrap_or_else(|| "default".into()),
    };
    let general = cwd == home_dir().to_string_lossy().as_ref();
    let locale = crate::i18n::effective_locale(&crate::config::load_settings().language).to_string();
    let recent_sessions = with_state(|s| recent_sessions(&s.config, &key));
    let selected_session_id = with_state(|s| s.config.sessions.get(&key).map(|session| session.id.clone()).filter(|id| !id.is_empty()));
    HermesChatState {
        backend: "hermes".into(),
        generation: with_state(|s| s.generation),
        revision: with_state(|s| s.applied_revision),
        state: state.into(),
        busy: streaming_id.is_some(),
        streaming_id,
        permission,
        identity,
        messages,
        hide_on_blur,
        supported: cfg!(target_os = "macos"),
        locale,
        bots: Vec::new(),
        profiles,
        general,
        hotkey,
        controls,
        window,
        recent_models,
        recent_cwds,
        recent_sessions,
        chats: Vec::new(),
        selected_bot_id: None,
        selected_session_id,
        can_cancel: false,
        notice: with_state(|s| s.notice.clone()),
    }
}

#[tauri::command]
pub async fn local_hermes_prepare(app: AppHandle) -> Result<HermesChatState, String> {
    remember_app(&app);
    tauri::async_runtime::spawn_blocking(move || prepare_blocking(&app))
        .await
        .map_err(|e| format!("prepare task failed: {e}"))?
}

#[tauri::command]
pub fn local_hermes_send(app: AppHandle, text: String, images: Vec<ImageAttachment>, files: Vec<FileDescriptor>) -> Result<(), String> {
    remember_app(&app);
    if with_state(|s| s.config.backend == "orca") {
        return crate::local::orca_bot_chat::send(&app, text, images, files);
    }
    if images.len() > MAX_IMAGES {
        return Err(format!("at most {MAX_IMAGES} images"));
    }
    if let Some(bad) = images.iter().find(|image| !is_valid_image(&image.mime_type, &image.data)) {
        return Err(format!("unsupported image {}", bad.mime_type));
    }
    let files = validate_files(&files)?;
    if text.trim().is_empty() && images.is_empty() && files.is_empty() {
        return Err("nothing to send".into());
    }
    let images = crate::local::chat_attachments::materialize_images(&images, &crate::local::chat_attachments::temp_root()).map_err(|error| error.message)?;
    let stored_attachments = stored_attachments(&images, &files);
    let claimed = with_state(|s| {
        if s.turn.is_some() {
            return Err("hermes is still answering the previous message".to_string());
        }
        let cwd = resolve_cwd(&s.config.cwd);
        let key = identity_key(s.config.profile.as_deref(), &cwd);
        let now = crate::mcp::now_epoch_ms();
        let user = StoredMessage {
            id: format!("u-{now}"),
            role: "user".into(),
            text: text.clone(),
            image_count: images.len() as u32,
            attachments: stored_attachments,
            thought: None,
            tools: Vec::new(),
            at: now,
        };
        let assistant = StoredMessage {
            id: format!("m-{now}"),
            role: "assistant".into(),
            text: String::new(),
            image_count: 0,
            attachments: Vec::new(),
            thought: None,
            tools: Vec::new(),
            at: now + 1,
        };
        let session = s.config.sessions.entry(key.clone()).or_default();
        session.messages.push(user.clone());
        if session.title.is_empty() {
            session.title = session_title(session);
        }
        trim_messages(&mut session.messages);
        session.updated_at = now;
        s.turn = Some(assistant.clone());
        s.turn_key = Some(key);
        s.turn_prompt_id = None;
        s.permission = None;
        s.permission_owner = None;
        s.cancel_requested = false;
        s.state = "busy";
        Ok((user, assistant))
    })?;
    let (user, assistant) = claimed;
    persist();
    emit_chat(&app, &ChatEvent::Status { state: "busy".into() });
    emit_chat(&app, &ChatEvent::Turn { user, assistant: assistant.clone() });
    emit_agent(&app, "thinking", None);
    set_hermes_notice(&app, None);
    std::thread::spawn(move || send_flow(app, assistant.id, text, images, files));
    Ok(())
}

#[tauri::command]
pub fn local_hermes_cancel(app: AppHandle) {
    if with_state(|s| s.config.backend == "orca") {
        crate::local::orca_bot_chat::cancel(&app);
        return;
    }
    let (client, key, turn_id) = with_state(|s| {
        if s.turn.is_none() {
            return (None, None, None);
        }
        s.cancel_requested = true;
        (s.client.clone(), s.turn_key.clone(), s.turn.as_ref().map(|t| t.id.clone()))
    });
    let Some(turn_id) = turn_id else { return };
    if let (Some(client), Some(key)) = (client, key) {
        let session_id = with_state(|s| s.config.sessions.get(&key).map(|x| x.id.clone())).unwrap_or_default();
        if !session_id.is_empty() {
            let _ = client.notify("session/cancel", json!({ "sessionId": session_id }));
        }
        let app_for_wd = app.clone();
        let client_for_wd = client.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(5));
            let claimed = with_state(|s| {
                let claimed = s.cancel_requested
                    && s.turn.as_ref().is_some_and(|turn| turn.id == turn_id)
                    && s.client.as_ref().is_some_and(|current| Arc::ptr_eq(current, &client_for_wd));
                if claimed {
                    client_for_wd.prompt_id.store(0, Ordering::SeqCst);
                    s.turn_prompt_id = None;
                    s.client = None;
                    s.client_profile = None;
                    s.client_cwd = None;
                }
                claimed
            });
            if claimed {
                // The child lock and wait stay outside STATE; the reader cannot claim this client now.
                client_for_wd.stop();
                finish_turn(&app_for_wd, Ok(json!({ "stopReason": "cancelled" })));
                set_state(&app_for_wd, "offline");
            }
        });
    }
}

#[tauri::command]
pub fn local_hermes_answer_permission(app: AppHandle, ask_id: u64, index: usize) -> Result<(), String> {
    let owner = with_state(|s| {
        let owner = s.permission_owner.clone().filter(|owner| permission_owner_matches(s, owner))?;
        (s.permission.as_ref().and_then(|permission| permission.ask_id) == Some(ask_id)).then_some(owner)
    });
    let Some(_owner) = owner else { return Err("this approval is no longer pending".into()) };
    if crate::local::decision_mcp::resolve_ask_from_chat(&app, ask_id, index) {
        Ok(())
    } else {
        Err("this approval is no longer pending".into())
    }
}

fn status_for(app: &AppHandle, message: &str) -> HermesChatStatus {
    remember_app(app);
    if with_state(|s| s.config.backend == "orca") {
        return crate::local::orca_bot_chat::status(app, message);
    }
    let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
    let profile = with_state(|s| s.config.profile.clone());
    let key = identity_key(profile.as_deref(), &cwd);
    let (state, has_client, hide_on_blur, hotkey) = with_state(|s| (s.state, s.client.is_some(), s.config.hide_on_blur, s.config.hotkey.clone()));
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
        backend: "hermes".into(),
        supported: cfg!(target_os = "macos"),
        availability: availability.into(),
        message: message.into(),
        identity: identity_view(&cwd),
        bots: Vec::new(),
        profiles: scan_profiles(&hermes_profiles_dir()),
        ask_enabled: crate::mcp::is_ask_enabled(),
        hide_on_blur,
        general: with_state(|s| resolve_cwd(&s.config.cwd) == home_dir().to_string_lossy().as_ref()),
        message_count: with_state(|s| s.config.sessions.get(&key).map(|x| x.messages.len()).unwrap_or(0)),
        hotkey,
        chats: Vec::new(),
        selected_bot_id: None,
        selected_session_id: None,
        can_cancel: with_state(|s| s.turn.is_some()),
    }
}

#[tauri::command]
pub fn local_hermes_status(app: AppHandle) -> HermesChatStatus {
    status_for(&app, "")
}

#[tauri::command]
pub fn local_hermes_connect(app: AppHandle) {
    if with_state(|s| s.config.backend == "orca") {
        return;
    }
    remember_app(&app);
    std::thread::spawn(move || {
        if connect(&app).is_err() {
            set_state(&app, "offline");
        }
    });
}

#[tauri::command]
pub async fn local_hermes_set_cwd(app: AppHandle, cwd: Option<String>) -> Result<HermesChatStatus, String> {
    if with_state(|s| s.config.backend == "orca") {
        return Err("working directory is only available for Hermes".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let guard = CONNECT_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner());
        ensure_switch_idle(with_state(|s| s.turn.is_some()))?;
        let requested = cwd.as_deref().map(str::trim).filter(|value| !value.is_empty()).map(shellexpand).unwrap_or_else(|| home_dir().to_string_lossy().into_owned());
        let path = PathBuf::from(requested);
        if !path.is_dir() {
            return Err(format!("{} is not a directory", truncate_chars(&path.to_string_lossy(), 80)));
        }
        let canonical = path.canonicalize().map_err(|e| format!("could not resolve directory: {e}"))?.to_string_lossy().into_owned();
        crate::local::orca_bot_chat::reject_legacy_bot_cwd(Path::new(&canonical), &home_dir())?;
        let previous = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
        if canonical == previous {
            return Ok(status_for(&app, ""));
        }
        let old = with_state(|s| {
            s.generation += 1;
            s.config.cwd = (canonical != home_dir().to_string_lossy().as_ref()).then_some(canonical.clone());
            s.turn = None;
            s.turn_key = None;
            s.turn_prompt_id = None;
            s.permission = None;
            s.permission_owner = None;
            s.client_profile = None;
            s.client_cwd = None;
            s.client.take()
        });
        if let Some(old) = old {
            old.stop();
        }
        remember_cwd(&canonical);
        persist();
        emit_state_sync(&app);
        drop(guard);
        if prepare_blocking(&app).is_err() {
            set_state(&app, "offline");
            emit_state_sync(&app);
        }
        Ok(status_for(&app, ""))
    })
    .await
    .map_err(|e| format!("directory switch task failed: {e}"))?
}

#[tauri::command]
pub async fn local_hermes_set_profile(app: AppHandle, profile: Option<String>) -> Result<HermesChatStatus, String> {
    if with_state(|s| s.config.backend == "orca") {
        return Err("profiles are only available for Hermes".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(name) = profile.as_deref() {
            if !is_valid_profile_name(name) || profile_dir(name).map_or(true, |p| !p.is_dir()) {
                return Err(format!("unknown Hermes profile {name}"));
            }
        }
        ensure_switch_idle(with_state(|s| s.turn.is_some()))?;
        with_state(|s| {
            s.generation += 1;
            s.config.profile = profile;
            s.turn = None;
            s.turn_key = None;
            s.turn_prompt_id = None;
            s.permission = None;
            s.permission_owner = None;
        });
        let old = with_state(|s| s.client.take());
        if let Some(old) = old {
            old.stop();
        }
        with_state(|s| {
            s.client_profile = None;
            s.client_cwd = None;
        });
        persist();
        emit_state_sync(&app);
        if prepare_blocking(&app).is_err() {
            set_state(&app, "offline");
            emit_state_sync(&app);
        }
        Ok(status_for(&app, ""))
    })
    .await
    .map_err(|e| format!("profile switch task failed: {e}"))?
}

pub(crate) fn ensure_switch_idle(turn_active: bool) -> Result<(), String> {
    if turn_active { Err("wait for this turn to finish before switching".into()) } else { Ok(()) }
}

fn setter_context() -> Result<(Arc<Client>, String, u64, HermesSessionControls), String> {
    with_state(|s| {
        if s.config.backend == "orca" {
            return Err("model and mode are only available for Hermes".into());
        }
        ensure_switch_idle(s.turn.is_some())?;
        let cwd = resolve_cwd(&s.config.cwd);
        let key = identity_key(s.config.profile.as_deref(), &cwd);
        let client = s.client.clone().filter(|client| client.alive.load(Ordering::SeqCst)).ok_or("Hermes is not connected")?;
        let controls = s.controls.get(&key).cloned().filter(|controls| controls.source == "live").ok_or("session controls are not live")?;
        Ok((client, key, s.generation, controls))
    })
}

#[tauri::command]
pub async fn local_hermes_set_model(app: AppHandle, model_id: String) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (client, key, generation, controls) = setter_context()?;
        if controls.current_model_id == model_id {
            return Ok(local_hermes_state(app));
        }
        if !controls.available_models.iter().any(|model| model.id == model_id) {
            return Err("unknown model".into());
        }
        let reply = if controls.config_options.iter().any(|option| option.id == "model") {
            client.request("session/set_config_option", json!({ "sessionId": client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|(_, id)| id.clone()), "configId": "model", "value": model_id }), SESSION_TIMEOUT)?
        } else {
            client.request("session/set_model", json!({ "sessionId": client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|(_, id)| id.clone()), "modelId": model_id }), SESSION_TIMEOUT)?
        };
        if with_state(|s| s.turn.is_some()) {
            return Err("model switch completed after a new turn started; refresh before sending".into());
        }
        let mut next = controls;
        apply_setter_reply(&mut next, &reply, SetterTarget::Model(model_id));
        commit_controls(&client, &key, generation, next.clone())?;
        remember_model(&next.current_model_id);
        persist();
        emit_state_sync(&app);
        Ok(local_hermes_state(app))
    })
    .await
    .map_err(|e| format!("model switch task failed: {e}"))?
}

#[tauri::command]
pub async fn local_hermes_set_mode(app: AppHandle, mode_id: String) -> Result<HermesChatState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (client, key, generation, controls) = setter_context()?;
        if controls.current_mode_id == mode_id {
            return Ok(local_hermes_state(app));
        }
        if !controls.available_modes.iter().any(|mode| mode.id == mode_id) {
            return Err("unknown mode".into());
        }
        let session_id = client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|(_, id)| id.clone());
        let reply = if controls.config_options.iter().any(|option| option.id == "edit_approval_policy") {
            let policy = mode_to_policy(&mode_id).ok_or("unknown approval mode")?;
            client.request("session/set_config_option", json!({ "sessionId": session_id, "configId": "edit_approval_policy", "value": policy }), SESSION_TIMEOUT)?
        } else {
            client.request("session/set_mode", json!({ "sessionId": session_id, "modeId": mode_id }), SESSION_TIMEOUT)?
        };
        if with_state(|s| s.turn.is_some()) {
            return Err("mode switch completed after a new turn started; refresh before sending".into());
        }
        let mut next = controls;
        apply_setter_reply(&mut next, &reply, SetterTarget::Mode(mode_id));
        commit_controls(&client, &key, generation, next)?;
        emit_state_sync(&app);
        Ok(local_hermes_state(app))
    })
    .await
    .map_err(|e| format!("mode switch task failed: {e}"))?
}

#[tauri::command]
pub fn local_hermes_set_hide_on_blur(app: AppHandle, enabled: bool) -> HermesChatStatus {
    with_state(|s| s.config.hide_on_blur = enabled);
    persist();
    emit_state_sync(&app);
    status_for(&app, "")
}

#[tauri::command]
pub fn local_hermes_set_hotkey(app: AppHandle, hotkey: String) -> Result<HermesChatStatus, String> {
    let trimmed = hotkey.trim();
    let normalized = if trimmed.is_empty() {
        String::new()
    } else {
        let norm = crate::config::normalize_pause_hotkey(trimmed);
        if norm.is_empty() || crate::config::parse_pause_hotkey_vk(&norm).is_none() {
            return Err(format!("invalid hotkey: {}", truncate_chars(trimmed, 40)));
        }
        norm
    };
    with_state(|s| s.config.hotkey = normalized);
    persist();
    emit_state_sync(&app);
    Ok(status_for(&app, ""))
}

#[tauri::command]
pub async fn local_hermes_new_session(app: AppHandle) -> Result<HermesChatState, String> {
    if with_state(|s| s.config.backend == "orca") {
        return Err("Orca chats can only be selected from existing open chats".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        if with_state(|s| s.turn.is_some()) {
            return Err("wait for Hermes to finish before starting a new conversation".into());
        }
        let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
        let profile = with_state(|s| s.config.profile.clone());
        let key = identity_key(profile.as_deref(), &cwd);
        let client = connect(&app).map(|(client, _)| client).map_err(|error| {
            set_state(&app, "offline");
            error
        })?;
        let generation = with_state(|s| {
            s.generation += 1;
            s.generation
        });
        client.generation.store(generation, Ordering::SeqCst);
        *client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let reply = client.request("session/new", json!({ "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT)?;
        let fresh = reply.get("sessionId").and_then(Value::as_str).map(str::to_string).ok_or("hermes acp session/new returned no sessionId")?;
        with_state(|s| {
            if s.generation != generation {
                return Err("discarded stale new session".to_string());
            }
            archive_active_session(&mut s.config, &key);
            let session = s.config.sessions.entry(key.clone()).or_default();
            session.messages.clear();
            session.id = fresh.clone();
            session.title.clear();
            session.updated_at = crate::mcp::now_epoch_ms();
            s.turn_prompt_id = None;
            s.permission = None;
            s.permission_owner = None;
            Ok(())
        })?;
        *client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()) = Some((key.clone(), fresh));
        commit_controls(&client, &key, generation, parse_controls(&reply))?;
        persist();
        emit_state_sync(&app);
        Ok(local_hermes_state(app))
    })
    .await
    .map_err(|e| format!("new session task failed: {e}"))?
}

#[tauri::command]
pub async fn local_hermes_select_session(app: AppHandle, session_id: String) -> Result<HermesChatState, String> {
    if with_state(|s| s.config.backend == "orca") {
        return Err("recent sessions are only available for Hermes".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        ensure_switch_idle(with_state(|s| s.turn.is_some()))?;
        let cwd = resolve_cwd(&with_state(|s| s.config.cwd.clone()));
        let profile = with_state(|s| s.config.profile.clone());
        let key = identity_key(profile.as_deref(), &cwd);
        if with_state(|s| s.config.sessions.get(&key).is_some_and(|session| session.id == session_id)) {
            return Ok(local_hermes_state(app));
        }
        if !with_state(|s| s.config.session_archives.get(&key).is_some_and(|archives| archives.iter().any(|session| session.id == session_id))) {
            return Err("unknown archived session".into());
        }
        let (client, _) = connect(&app).map_err(|error| {
            set_state(&app, "offline");
            error
        })?;
        let previous_generation = with_state(|s| s.generation);
        let generation = next_generation(previous_generation);
        with_state(|s| s.generation = generation);
        client.generation.store(generation, Ordering::SeqCst);
        let reply = {
            client.replaying.store(true, Ordering::SeqCst);
            let _guard = ReplayGuard(&client.replaying);
            client.request("session/load", json!({ "sessionId": session_id, "cwd": cwd, "mcpServers": [] }), SESSION_TIMEOUT)
        };
        let reply = match reply {
            Ok(reply) => reply,
            Err(error) => {
                emit_state_sync(&app);
                return Err(error);
            }
        };
        with_state(|s| {
            if s.generation != generation || !swap_active_with_archive(&mut s.config, &key, &session_id) {
                return Err("discarded stale archived session".to_string());
            }
            Ok(())
        })?;
        *client.loaded_session.lock().unwrap_or_else(|e| e.into_inner()) = Some((key.clone(), session_id));
        commit_controls(&client, &key, generation, parse_controls(&reply))?;
        persist();
        emit_state_sync(&app);
        Ok(local_hermes_state(app))
    })
    .await
    .map_err(|e| format!("archived session switch task failed: {e}"))?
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
        let blocks = prompt_blocks("hello", &[ImageAttachment { mime_type: "image/png".into(), data: "AAAA".into(), ..Default::default() }], &[]);
        assert_eq!(blocks, json!([{ "type": "text", "text": "hello" }, { "type": "image", "data": "AAAA", "mimeType": "image/png" }]));
        assert_eq!(prompt_blocks("  ", &[], &[]), json!([]));
    }

    #[test]
    fn updates_fold_into_the_turn_message() {
        let mut turn = StoredMessage { id: "m1".into(), role: "assistant".into(), text: String::new(), image_count: 0, attachments: Vec::new(), thought: None, tools: Vec::new(), at: 0 };
        assert_eq!(apply_update(&json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "po" } }), &mut turn), UpdateEffect::Message);
        apply_update(&json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "ng" } }), &mut turn);
        apply_update(&json!({ "sessionUpdate": "agent_thought_chunk", "content": { "type": "text", "text": "hmm" } }), &mut turn);
        assert_eq!((turn.text.as_str(), turn.thought.as_deref()), ("pong", Some("hmm")));
        // Real flat ACP shape (ToolCallStart / ToolCallProgress)
        assert_eq!(apply_update(&json!({ "sessionUpdate": "tool_call", "toolCallId": "t1", "title": "run", "kind": "execute", "status": "in_progress", "rawInput": { "command": "ls -la" } }), &mut turn), UpdateEffect::Tool(0));
        assert_eq!((turn.tools[0].name.as_str(), turn.tools[0].detail.as_str(), turn.tools[0].status.as_str()), ("Bash · run", "ls -la", "running"));
        assert_eq!(apply_update(&json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed" }), &mut turn), UpdateEffect::Tool(0));
        assert_eq!(turn.tools[0].status, "done");
        apply_update(&json!({ "sessionUpdate": "tool_call_update", "toolCallId": "t2", "title": "patch", "kind": "edit", "status": "cancelled" }), &mut turn);
        assert_eq!((turn.tools.len(), turn.tools[1].status.as_str(), turn.tools[1].name.as_str()), (2, "denied", "Edit · patch"));
        // Nested fallback shape still works
        apply_update(&json!({ "sessionUpdate": "tool_call", "toolCall": tool("t3", "pending", "read", Some("a.rs")) }), &mut turn);
        assert_eq!((turn.tools[2].name.as_str(), turn.tools[2].detail.as_str(), turn.tools[2].status.as_str()), ("Read · run", "a.rs", "pending"));
        // Secret redaction in tool_detail and ask_request
        let secret_call = tool("t4", "in_progress", "execute", Some("curl -H 'Authorization: Bearer sk-secret123456' https://example.com"));
        let detail = tool_detail(&secret_call);
        assert!(detail.contains("Bearer ***") && !detail.contains("sk-secret123456"), "secret leaked in {detail}");
        let req = ask_request(&secret_call, true);
        assert!(!req["detail"].as_str().unwrap_or("").contains("sk-secret123456"));
        // Trusted hooks scoping
        assert!(is_trusted_hooks_cwd_in("/Users/u", Path::new("/Users/u")));
        assert!(!is_trusted_hooks_cwd_in("/Users/u/.orca/bots/bot-1", Path::new("/Users/u")));
        assert!(!is_trusted_hooks_cwd_in("/tmp/untrusted-repo", Path::new("/Users/u")));
        assert_eq!(apply_update(&json!({ "sessionUpdate": "usage_update", "used": 5 }), &mut turn), UpdateEffect::Usage);
        assert_eq!(apply_update(&json!({ "sessionUpdate": "anything_else" }), &mut turn), UpdateEffect::None);
    }

    #[test]
    fn permission_options_and_outcomes_follow_acp_kinds() {
        let options = json!([{ "optionId": "allow_session", "kind": "allow_always", "name": "session" }, { "optionId": "allow_once", "kind": "allow_once", "name": "once" }, { "optionId": "nope", "kind": "reject_once", "name": "deny" }]);
        assert_eq!(permission_option_ids(&options), (Some("allow_once".into()), Some("nope".into())));
        let renamed = json!([{ "optionId": "yes_once", "kind": "allow_once", "name": "once" }, { "optionId": "no_once", "kind": "reject_once", "name": "no" }]);
        assert_eq!(permission_option_ids(&renamed), (Some("yes_once".into()), Some("no_once".into())));
        assert_eq!(permission_option_ids(&json!([])), (None, None));
        let (allow, deny): (Option<&str>, Option<&str>) = (Some("allow_once"), Some("deny"));
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 1 }), allow, deny), json!({ "outcome": { "outcome": "selected", "optionId": "allow_once" } }));
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 0 }), allow, deny), json!({ "outcome": { "outcome": "selected", "optionId": "deny" } }));
        for reply in [json!({ "ok": false, "timeout": true }), json!({ "ok": false, "cancelled": true }), json!({ "ok": true }), Value::Null] {
            assert_eq!(permission_outcome(&reply, allow, deny), json!({ "outcome": { "outcome": "cancelled" } }));
        }
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 1 }), None, deny), json!({ "outcome": { "outcome": "cancelled" } }));
        assert_eq!(permission_outcome(&json!({ "ok": true, "index": 1 }), allow, None), json!({ "outcome": { "outcome": "cancelled" } }));
        let call = json!({ "toolCallId": "t", "kind": "execute", "rawInput": { "command": "rm -rf dist" } });
        let request = ask_request(&call, true);
        assert_eq!((request["question"].as_str().is_some(), request["detail"].clone(), request["options"].clone(), request["plateText"].clone()), (true, json!("rm -rf dist"), json!(["拒绝", "允许"]), json!("Bash?")));
        assert_eq!(ask_request(&call, false)["options"], json!(["Deny", "Allow"]));
        assert_eq!(plate_text(&json!({ "kind": "edit" })), "Edit?");
    }

    #[test]
    fn session_metadata_uses_acp_camel_case_and_inserts_current_model() {
        let controls = parse_controls(&json!({
            "sessionId": "s1",
            "models": {
                "currentModelId": "custom:ollama:qwen3-coder:30b",
                "availableModels": [{ "modelId": "openrouter:moonshotai/kimi-k3.1-pro", "name": "OpenRouter · moonshotai/kimi-k3.1-pro", "description": "Provider: OpenRouter • current" }]
            },
            "modes": { "currentModeId": "accept_edits", "availableModes": [{ "id": "accept_edits", "name": "Accept", "description": "workspace" }] },
            "configOptions": [{ "id": "edit_approval_policy", "currentValue": "workspace_session", "options": [{ "value": "ask", "name": "Ask" }] }]
        }));
        assert_eq!(controls.source, "live");
        assert_eq!(controls.current_model_id, "custom:ollama:qwen3-coder:30b");
        assert_eq!(controls.available_models.len(), 2);
        assert_eq!(controls.available_models[0].provider, "OpenRouter");
        assert_eq!(controls.available_models[0].name, "moonshotai/kimi-k3.1-pro");
        assert_eq!(controls.available_models[1].provider, "ollama");
        assert_eq!(model_display_name("OpenRouter • bullet", "OpenRouter"), "bullet");
        assert_eq!(controls.current_mode_id, "accept_edits");
        assert_eq!(controls.config_options[0].current_value, "workspace_session");
        let empty = parse_controls(&json!({ "sessionId": "empty" }));
        assert_eq!(empty, HermesSessionControls { source: "live".into(), ..Default::default() });
    }

    #[test]
    fn control_updates_apply_without_a_turn_and_reject_unknown_policy_modes() {
        let mut controls = HermesSessionControls {
            config_options: vec![HermesConfigOption { id: "edit_approval_policy".into(), current_value: "ask".into(), options: Vec::new() }],
            ..Default::default()
        };
        assert!(apply_control_update(&mut controls, &json!({ "sessionUpdate": "config_option_update", "configOptions": [
            { "id": "model", "currentValue": "openai:gpt-5.3", "options": [] },
            { "id": "edit_approval_policy", "currentValue": "workspace_session", "options": [] }
        ] })));
        assert_eq!(controls.current_model_id, "openai:gpt-5.3");
        assert_eq!(controls.current_mode_id, "accept_edits");
        assert!(apply_control_update(&mut controls, &json!({ "sessionUpdate": "current_mode_update", "currentModeId": "dont_ask" })));
        assert_eq!(controls.current_mode_id, "dont_ask");
        assert_eq!(controls.config_options.iter().find(|option| option.id == "edit_approval_policy").map(|option| option.current_value.as_str()), Some("session"));
        assert_eq!(mode_to_policy("default"), Some("ask"));
        assert_eq!(mode_to_policy("accept_edits"), Some("workspace_session"));
        assert_eq!(mode_to_policy("dont_ask"), Some("session"));
        assert_eq!(mode_to_policy("everything"), None);
        assert_eq!(policy_to_mode("ask"), Some("default"));
        assert_eq!(policy_to_mode("workspace_session"), Some("accept_edits"));
        assert_eq!(policy_to_mode("session"), Some("dont_ask"));
        assert_eq!(policy_to_mode("everything"), None);
        assert!(!apply_control_update(&mut controls, &json!({ "sessionUpdate": "agent_message_chunk" })));
        let committed = json!({ "configOptions": [
            { "id": "model", "currentValue": "openai:committed", "options": [] },
            { "id": "edit_approval_policy", "currentValue": "session", "options": [] }
        ] });
        apply_setter_reply(&mut controls, &committed, SetterTarget::Model("openai:requested".into()));
        assert_eq!(controls.current_model_id, "openai:committed");
        assert_eq!(controls.current_mode_id, "dont_ask");
        apply_setter_reply(&mut controls, &committed, SetterTarget::Mode("default".into()));
        assert_eq!(controls.current_mode_id, "dont_ask");
        apply_setter_reply(&mut controls, &json!({}), SetterTarget::Model("openai:fallback".into()));
        assert_eq!(controls.current_model_id, "openai:fallback");
        apply_setter_reply(&mut controls, &json!({}), SetterTarget::Mode("default".into()));
        assert_eq!(controls.current_mode_id, "default");
        assert!(ensure_switch_idle(true).is_err());
        assert!(ensure_switch_idle(false).is_ok());
    }

    #[test]
    fn descriptors_recognize_bitmap_and_common_text_mimes() {
        let root = std::env::temp_dir().join(format!("kurocat-item188-mimes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for (name, mime) in [
            ("pixel.png", "image/png"),
            ("photo.jpg", "image/jpeg"),
            ("config.yaml", "application/yaml"),
            ("task.sh", "text/x-shellscript"),
            ("settings.toml", "application/toml"),
            ("icon.svg", "image/svg+xml"),
        ] {
            let path = root.join(name);
            std::fs::write(&path, "").unwrap();
            assert_eq!(describe_file(path.to_str().unwrap()).unwrap().mime_type, mime, "{name}");
        }
        assert_eq!(file_mime_for_path(Path::new("/tmp/query.sql")), "application/sql");
        assert_eq!(file_mime_for_path(Path::new("/tmp/main.go")), "text/x-go");
        assert_eq!(file_mime_for_path(Path::new("/tmp/app.vue")), "text/x-vue");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resource_links_follow_images_and_file_uris_round_trip() {
        let root = std::env::temp_dir().join(format!("kurocat-item188-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for name in ["a b#%.ts", "中文 文件.rs"] {
            let path = root.join(name);
            std::fs::write(&path, "fn main() {}").unwrap();
            let descriptor = describe_file(path.to_str().unwrap()).unwrap();
            assert!(descriptor.uri.starts_with("file:///"));
            let url = url::Url::parse(&descriptor.uri).unwrap();
            assert_eq!(url.to_file_path().unwrap(), path.canonicalize().unwrap());
            assert_eq!(validate_files(&[descriptor.clone()]).unwrap(), vec![descriptor.clone()]);
            let image = ImageAttachment { mime_type: "image/png".into(), data: "AAAA".into(), ..Default::default() };
            let blocks = prompt_blocks("hello", &[image], &[descriptor.clone()]);
            assert_eq!(blocks[0]["type"], "text");
            assert_eq!(blocks[1]["type"], "image");
            assert_eq!(blocks[2], json!({ "type": "resource_link", "uri": descriptor.uri, "name": descriptor.name, "mimeType": descriptor.mime_type }));
        }
        assert!(describe_file("relative.ts").is_err());
        assert!(describe_file(root.to_str().unwrap()).is_err());
        assert!(describe_file(root.join("missing").to_str().unwrap()).is_err());
        let path = root.join("a b#%.ts");
        let descriptor = describe_file(path.to_str().unwrap()).unwrap();
        assert!(validate_files(&[descriptor.clone(), descriptor]).is_err());
        let large = root.join("large.log");
        std::fs::File::create(&large).unwrap().set_len(600 * 1024).unwrap();
        assert_eq!(describe_file(large.to_str().unwrap()).unwrap().size, 600 * 1024);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stored_attachments_keep_metadata_but_never_image_data() {
        let image = ImageAttachment {
            mime_type: "image/png".into(), data: "AAAA-secret-image-data".into(), name: "截图.png".into(), size: 7,
            path: Some("/tmp/截图.png".into()), width: Some(20), height: Some(10),
        };
        let file = FileDescriptor { name: "a.ts".into(), extension: "ts".into(), size: 12, mime_type: "application/typescript".into(), path: "/tmp/a.ts".into(), uri: "file:///tmp/a.ts".into() };
        let attachments = stored_attachments(&[image], &[file]);
        let body = serde_json::to_string(&attachments).unwrap();
        assert!(body.contains("截图.png") && body.contains("a.ts"));
        assert!(!body.contains("AAAA-secret-image-data") && !body.contains("fn main"));
        let old: StoredMessage = serde_json::from_value(json!({ "id": "u", "role": "user", "imageCount": 2, "tools": [] })).unwrap();
        assert_eq!(old.image_count, 2);
        assert!(old.attachments.is_empty());
    }

    #[test]
    fn prepare_and_client_reuse_require_live_identity_and_exact_cwd() {
        let loaded = ("default|/a".to_string(), "s1".to_string());
        assert!(prepare_shortcut(true, None, None, Some("/a"), "/a", Some(&loaded), "default|/a", "s1", "live"));
        assert!(!prepare_shortcut(true, None, None, Some("/a"), "/a", Some(&loaded), "default|/a", "s1", "cached"));
        assert!(!prepare_shortcut(true, None, None, Some("/a"), "/a", Some(&loaded), "default|/a", "other", "live"));
        assert!(client_can_be_reused(true, None, None, Some("/trusted"), "/trusted"));
        assert!(!client_can_be_reused(true, None, None, Some("/trusted"), "/untrusted"));
        assert!(!client_can_be_reused(false, None, None, Some("/trusted"), "/trusted"));
        assert!(!client_can_be_reused(true, Some("a"), None, Some("/trusted"), "/trusted"));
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
    fn permission_wire_format_uses_ask_id_in_camel_case() {
        let event = ChatEvent::Permission { waiting: true, title: "Bash".into(), detail: "ls".into(), ask_id: Some(42) };
        let payload = serde_json::to_value(event).unwrap();
        assert_eq!(payload["type"], json!("permission"));
        assert_eq!(payload["askId"], json!(42));
        assert!(payload.get("ask_id").is_none());
    }

    #[cfg(unix)]
    fn owner_test_client() -> Client {
        let child = Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        Client {
            child: Mutex::new(child),
            stdin: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            early_updates: Mutex::new(Vec::new()),
            prompt_id: AtomicU64::new(42),
            generation: AtomicU64::new(7),
            last_event_at: AtomicU64::new(0),
            loaded_session: Mutex::new(None),
            replaying: Arc::new(AtomicBool::new(false)),
            alive: Arc::new(AtomicBool::new(true)),
            stderr_tail: Arc::new(Mutex::new(String::new())),
        }
    }

    #[cfg(unix)]
    #[test]
    fn permission_owner_requires_generation_turn_and_exact_client() {
        let client = Arc::new(owner_test_client());
        let turn = StoredMessage { id: "m1".into(), role: "assistant".into(), text: String::new(), image_count: 0, attachments: Vec::new(), thought: None, tools: Vec::new(), at: 0 };
        let owner = PermissionOwner { generation: 7, turn_id: "m1".into(), client: client.clone() };
        let mut state = State {
            app: None,
            config: ChatConfig::default(),
            orca: Default::default(),
            client: Some(client.clone()),
            client_profile: None,
            client_cwd: None,
            controls: HashMap::new(),
            generation: 7,
            read_revision: 0,
            applied_revision: 0,
            turn: Some(turn),
            turn_key: None,
            turn_prompt_id: Some(42),
            permission: None,
            permission_owner: None,
            cancel_requested: false,
            notice: None,
            chat_visible: true,
            state: "waiting",
        };
        assert!(permission_owner_matches(&state, &owner));
        state.generation = 8;
        assert!(!permission_owner_matches(&state, &owner));
        state.generation = 7;
        state.turn.as_mut().unwrap().id = "other".into();
        assert!(!permission_owner_matches(&state, &owner));
        state.turn.as_mut().unwrap().id = "m1".into();
        state.client = None;
        assert!(!permission_owner_matches(&state, &owner));
    }

    #[test]
    fn prompt_binding_rejects_zero_and_mismatched_request_ids() {
        assert!(!prompt_matches(None, 0));
        assert!(!prompt_matches(Some(41), 0));
        assert!(!prompt_matches(Some(41), 42));
        assert!(!prompt_matches(None, 42));
        assert!(prompt_matches(Some(42), 42));
    }

    #[test]
    fn silence_notice_uses_the_exact_180_second_boundary() {
        assert!(!silence_due(1_000, 1_000 + SILENCE_TIMEOUT_MS - 1));
        assert!(silence_due(1_000, 1_000 + SILENCE_TIMEOUT_MS));
        assert!(silence_due(1_000, u64::MAX));
        assert!(!should_emit_silence(1_000, 1_000 + SILENCE_TIMEOUT_MS, true), "waiting for approval must not stack a silence banner");
        assert!(should_emit_silence(1_000, 1_000 + SILENCE_TIMEOUT_MS, false));
    }

    #[test]
    fn hidden_recycling_requires_twenty_minutes_and_an_idle_turn() {
        assert!(!should_recycle_hidden(false, false, false, HIDDEN_RECYCLE_MS - 1));
        assert!(should_recycle_hidden(false, false, false, HIDDEN_RECYCLE_MS));
        assert!(!should_recycle_hidden(true, false, false, HIDDEN_RECYCLE_MS));
        assert!(!should_recycle_hidden(false, true, false, HIDDEN_RECYCLE_MS));
        assert!(!should_recycle_hidden(false, false, true, HIDDEN_RECYCLE_MS));
        assert!(can_recycle_client(false, false));
        assert!(!can_recycle_client(true, false));
        assert!(!can_recycle_client(false, true));
    }

    #[test]
    fn unsent_rollback_ids_cover_only_the_optimistic_pair() {
        assert_eq!(optimistic_rollback_ids("m-123"), vec!["u-123".to_string(), "m-123".to_string()]);
        assert_eq!(optimistic_rollback_ids("assistant-custom"), vec!["assistant-custom".to_string()]);
    }

    #[test]
    fn restore_draft_serializes_rollback_ids_as_camel_case() {
        let event = ChatEvent::RestoreDraft {
            text: "draft".into(),
            images: Vec::new(),
            files: Vec::new(),
            message: "connect failed".into(),
            rollback_ids: optimistic_rollback_ids("m-123"),
        };
        let payload = serde_json::to_value(event).unwrap();
        assert_eq!(payload["type"], json!("restoreDraft"));
        assert_eq!(payload["rollbackIds"], json!(["u-123", "m-123"]));
        assert!(payload.get("rollback_ids").is_none());
    }

    #[test]
    fn newer_persisted_snapshot_cannot_be_overwritten_by_a_slow_old_write() {
        let root = std::env::temp_dir().join(format!("kurocat-item192-persist-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let path = root.join("hermes-chat.json");
        let written = AtomicU64::new(0);
        let write_lock = Mutex::new(());
        write_config_bytes(&path, br#"{"recentCwds":["new"]}"#, 2, &written, &write_lock);
        write_config_bytes(&path, br#"{"recentCwds":["old"]}"#, 1, &written, &write_lock);
        let body = std::fs::read_to_string(&path).unwrap();
        assert!(body.contains("new") && !body.contains("old"));
        assert!(!body.contains('\n'), "persisted JSON should be compact");
        assert_eq!(written.load(Ordering::SeqCst), 2);
        assert!(should_write_snapshot(3, 2));
        assert!(!should_write_snapshot(1, 2));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn cancel_cleanup_kills_and_waits_for_the_child_process() {
        let child = Command::new("/bin/sh")
            .args(["-c", "sleep 30"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let client = Client {
            child: Mutex::new(child),
            stdin: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            early_updates: Mutex::new(Vec::new()),
            prompt_id: AtomicU64::new(42),
            generation: AtomicU64::new(0),
            last_event_at: AtomicU64::new(0),
            loaded_session: Mutex::new(None),
            replaying: Arc::new(AtomicBool::new(false)),
            alive: Arc::new(AtomicBool::new(true)),
            stderr_tail: Arc::new(Mutex::new(String::new())),
        };
        client.stop();
        assert!(!client.alive.load(Ordering::SeqCst));
        assert!(client.stdin.lock().unwrap().is_none());
        assert!(client.child.lock().unwrap().try_wait().unwrap().is_some(), "stop must reap the child, not only request a kill");
    }

    fn archived_session(id: &str, updated_at: u64) -> StoredSession {
        StoredSession {
            id: id.into(),
            title: String::new(),
            messages: vec![StoredMessage { id: format!("u-{id}"), role: "user".into(), text: format!("task {id}"), image_count: 0, attachments: Vec::new(), thought: None, tools: Vec::new(), at: updated_at }],
            updated_at,
            ..Default::default()
        }
    }

    #[test]
    fn old_chat_json_gains_archive_defaults_and_derives_titles() {
        let mut config: ChatConfig = serde_json::from_value(json!({
            "backend": "hermes",
            "sessions": { "default|/tmp": { "id": "s1", "messages": [{ "id": "u1", "role": "user", "text": "fix approval", "imageCount": 0, "tools": [] }] } }
        })).unwrap();
        assert!(config.session_archives.is_empty());
        assert_eq!(session_title(config.sessions.get("default|/tmp").unwrap()), "fix approval");
        config.sessions.get_mut("default|/tmp").unwrap().messages.clear();
        assert_eq!(session_title(config.sessions.get("default|/tmp").unwrap()), "未命名会话");
    }

    #[test]
    fn archived_session_generation_never_rolls_back_on_load_failure() {
        assert_eq!(next_generation(7), 8);
        assert_eq!(next_generation(u64::MAX), u64::MAX);
        let after_failed_load = next_generation(7);
        assert!(after_failed_load >= 7, "a failed session/load must not make snapshots stale");
    }

    #[test]
    fn recent_sessions_cap_at_eight_and_swaps_only_inside_the_archive() {
        let key = "default|/tmp";
        let mut config = ChatConfig::default();
        for index in 1..=9 {
            config.sessions.insert(key.into(), archived_session(&format!("s{index}"), index));
            archive_active_session(&mut config, key);
        }
        config.sessions.insert(key.into(), archived_session("s10", 10));
        let recent = recent_sessions(&config, key);
        assert_eq!(recent.len(), 8);
        assert_eq!(recent[0].id, "s10");
        assert!(recent[0].current);
        assert!(!recent.iter().any(|session| session.id == "s1"));
        let before = serde_json::to_value(&config).unwrap();
        assert!(!swap_active_with_archive(&mut config, key, "missing"));
        assert_eq!(serde_json::to_value(&config).unwrap(), before);
        assert!(swap_active_with_archive(&mut config, key, "s8"));
        assert_eq!(config.sessions.get(key).unwrap().id, "s8");
        assert_eq!(config.sessions.get(key).unwrap().messages[0].text, "task s8");
        assert!(config.session_archives.get(key).unwrap().iter().any(|session| session.id == "s9"));
        assert!(!config.session_archives.get(key).unwrap().iter().any(|session| session.id == "s8"));
    }

    #[test]
    fn identities_and_scans_are_deterministic() {
        assert_eq!(identity_key(None, "/a"), "default|/a");
        assert_eq!(identity_key(Some("feishuwork"), "/a"), "feishuwork|/a");
        assert!(is_valid_profile_name("feishuwork-2"));
        assert!(!is_valid_profile_name("../x") && !is_valid_profile_name(""));
        let mut messages: Vec<StoredMessage> = (0..MAX_STORED_MESSAGES + 3)
            .map(|i| StoredMessage { id: i.to_string(), role: "user".into(), text: String::new(), image_count: 0, attachments: Vec::new(), thought: None, tools: Vec::new(), at: i as u64 })
            .collect();
        trim_messages(&mut messages);
        assert_eq!((messages.len(), messages[0].id.as_str()), (MAX_STORED_MESSAGES, "3"));

        let root = std::env::temp_dir().join(format!("kurocat-hermes-scan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let profiles = root.join("profiles");
        std::fs::create_dir_all(profiles.join("feishuwork")).unwrap();
        std::fs::write(profiles.join("feishuwork/config.yaml"), "").unwrap();
        std::fs::create_dir_all(profiles.join("_backup-model-switch-20261013-091850")).unwrap();
        std::fs::write(profiles.join("_backup-model-switch-20261013-091850/config.yaml"), "").unwrap();
        std::fs::create_dir_all(profiles.join("empty")).unwrap();
        assert_eq!(scan_profiles(&profiles).iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["feishuwork"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
