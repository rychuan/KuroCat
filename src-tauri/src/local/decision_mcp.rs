//! MCP tools for desktop sign plates (`show_plate`) and quick decisions (`ask_user`).

use crate::config::load_settings;
use crate::mcp::{
    ask_broker, clean_short_text, is_ask_enabled, now_epoch_ms, parse_ask_request,
    post_loopback_json_with_response, AgentCompanionEvent, AskResolution,
};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const PLATE_TEXT_MAX_CHARS: usize = 16;
const PLATE_DEFAULT_TTL_MS: u64 = 15_000;
const DISABLED_ASK_MSG: &str = "Desktop confirmation bubble is disabled in KuroCat settings";

pub(crate) fn normalize_plate_tone(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).unwrap_or("").to_ascii_lowercase().as_str() {
        "success" | "ok" | "pass" | "green" => "success",
        "warn" | "warning" | "amber" => "warn",
        "error" | "danger" | "red" => "error",
        _ => "decision",
    }
}

pub(crate) fn sanitize_plate_text(raw: Option<&str>) -> Option<String> {
    raw.and_then(|s| clean_short_text(s, PLATE_TEXT_MAX_CHARS))
}

pub(crate) fn extra_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "show_plate",
            "description": "Raise or clear a 3D floating sign plate next to KuroCat without creating an extra status pill.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "maxLength": 16, "description": "Short label (1-16 chars). Required unless clear=true." },
                    "tone": { "type": "string", "enum": ["decision", "success", "warn", "error"], "description": "Plate accent palette (default: decision)." },
                    "ttlMs": { "type": "integer", "minimum": 1000, "maximum": 300000, "description": "Visible lifetime in ms (default: 15000)." },
                    "source": { "type": "string", "description": "Optional agent badge name." },
                    "session": { "type": "string", "description": "Optional plate key for independent plates." },
                    "sound": { "type": "boolean", "description": "Play chime when raising (default: false)." },
                    "clear": { "type": "boolean", "description": "Set true to immediately hide this session's plate." }
                }
            }
        }),
        json!({
            "name": "ask_user",
            "description": "Show an interactive desktop approval/decision card above KuroCat with 2 clickable buttons and a 3D sign plate. Blocks until answered or timed out.",
            "inputSchema": {
                "type": "object",
                "required": ["question"],
                "properties": {
                    "question": { "type": "string", "maxLength": 160, "description": "Concise question shown on the card." },
                    "detail": { "type": "string", "maxLength": 240, "description": "Optional command, path, or context preview." },
                    "source": { "type": "string", "maxLength": 40, "description": "Optional agent/workspace badge." },
                    "options": { "type": "array", "minItems": 2, "maxItems": 2, "items": { "type": "string", "maxLength": 24 }, "description": "Two button labels [secondary, primary]." },
                    "primaryIndex": { "type": "integer", "enum": [0, 1], "description": "Primary button index (default: 1)." },
                    "plateText": { "type": "string", "maxLength": 16, "description": "Optional short label for the 3D sign plate." },
                    "timeoutMs": { "type": "integer", "minimum": 5000, "maximum": 300000, "description": "Max wait time in ms (default: 60000)." }
                }
            }
        }),
    ]
}

fn tool_text(text: impl Into<String>, is_error: bool) -> Value {
    json!({ "content": [{ "type": "text", "text": text.into() }], "isError": is_error })
}

fn ok_json(payload: Value) -> Value {
    tool_text(serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string()), false)
}

fn ask_result(val: Value) -> Value {
    let ok = val.get("ok").and_then(Value::as_bool) != Some(false);
    tool_text(serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string()), !ok)
}

fn disabled_ask() -> Value {
    json!({ "ok": false, "disabled": true, "error": DISABLED_ASK_MSG })
}

pub(crate) fn build_plate_event(args: &Value) -> Result<AgentCompanionEvent, &'static str> {
    let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(false);
    let source = args.get("source").and_then(Value::as_str).and_then(|s| clean_short_text(s, 28));
    let session = args.get("session").and_then(Value::as_str).and_then(|s| clean_short_text(s, 64))
        .or_else(|| source.clone()).unwrap_or_else(|| "mcp-plate".into());
    let base = AgentCompanionEvent { kind: "plate".into(), source, session: Some(session), ts: now_epoch_ms(), ..Default::default() };
    if clear {
        return Ok(AgentCompanionEvent { status: Some("idle".into()), sound: Some(false), ttl_ms: Some(1_000), ..base });
    }
    let plate_text = sanitize_plate_text(args.get("text").and_then(Value::as_str))
        .ok_or("Missing non-empty 'text' string (or set clear: true).")?;
    Ok(AgentCompanionEvent {
        status: Some("waiting".into()),
        plate_text: Some(plate_text),
        plate_tone: Some(normalize_plate_tone(args.get("tone").and_then(Value::as_str)).into()),
        sound: Some(args.get("sound").and_then(Value::as_bool).unwrap_or(false)),
        ttl_ms: Some(args.get("ttlMs").and_then(Value::as_u64).unwrap_or(PLATE_DEFAULT_TTL_MS).clamp(1_000, 300_000)),
        ..base
    })
}

pub(crate) fn normalize_ask_tool_args(args: &Value, locale: &str) -> Result<Value, &'static str> {
    let mut normalized = args.as_object().ok_or("Expected JSON object arguments.")?.clone();
    if !normalized.contains_key("options") {
        let zh = locale.to_ascii_lowercase().starts_with("zh");
        normalized.insert("options".into(), if zh { json!(["拒绝", "允许"]) } else { json!(["Deny", "Allow"]) });
    }
    normalized.entry("primaryIndex").or_insert_with(|| json!(1));
    if let Some(raw) = normalized.get("plateText").and_then(Value::as_str) {
        match sanitize_plate_text(Some(raw)) {
            Some(clean) => { normalized.insert("plateText".into(), Value::String(clean)); }
            None => { normalized.remove("plateText"); }
        }
    }
    Ok(Value::Object(normalized))
}

pub(crate) fn try_execute_tool(name: &str, args: &Value, on_agent_event: &dyn Fn(AgentCompanionEvent)) -> Option<Value> {
    match name {
        "show_plate" => {
            let ev = match build_plate_event(args) { Ok(e) => e, Err(m) => return Some(tool_text(m, true)) };
            let resp = json!({ "ok": true, "cleared": ev.plate_text.is_none(), "session": ev.session, "text": ev.plate_text, "tone": ev.plate_tone, "ttlMs": ev.ttl_ms });
            on_agent_event(ev);
            Some(ok_json(resp))
        }
        "ask_user" => {
            let locale = crate::i18n::effective_locale(&load_settings().language);
            let req = match normalize_ask_tool_args(args, &locale) { Ok(v) => v, Err(m) => return Some(tool_text(m, true)) };
            Some(match execute_ask_blocking(&req) { Ok(v) => ask_result(v), Err(m) => tool_text(m, true) })
        }
        _ => None,
    }
}

fn execute_ask_with_observer(parsed: &Value, on_enqueued: impl FnOnce(u64)) -> Result<Value, String> {
    let prompt = parse_ask_request(parsed).map_err(str::to_string)?;
    let timeout_ms = prompt.timeout_ms;
    let broker = ask_broker();
    if broker.has_frontend_handler() {
        if !is_ask_enabled() { return Ok(disabled_ask()); }
        let (ask_id, rx) = broker.enqueue(prompt).map_err(|c| if c == "busy" { "Too many pending confirmation bubbles (max 3)".to_string() } else { c.to_string() })?;
        on_enqueued(ask_id);
        return Ok(match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(AskResolution::Answered { index, answer }) => json!({ "ok": true, "id": ask_id, "index": index, "answer": answer }),
            Ok(AskResolution::Cancelled { reason }) if reason == "disabled" => json!({ "ok": false, "id": ask_id, "disabled": true }),
            Ok(AskResolution::Cancelled { reason }) => json!({ "ok": false, "id": ask_id, "cancelled": true, "reason": reason }),
            Err(_) => { broker.expire(ask_id, "timeout"); json!({ "ok": false, "id": ask_id, "timeout": true }) }
        });
    }
    let settings = load_settings();
    if !settings.mcp_enabled || !settings.ask_bubble_enabled { return Ok(disabled_ask()); }
    let port = if settings.mcp_port == 0 { 27420 } else { settings.mcp_port };
    post_loopback_json_with_response(port, "/ask", parsed, timeout_ms.saturating_add(3_000))
        .ok_or_else(|| "Could not reach running KuroCat desktop confirmation UI on loopback /ask".into())
}

pub(crate) fn execute_ask_blocking(parsed: &Value) -> Result<Value, String> {
    execute_ask_with_observer(parsed, |_| {})
}

pub(crate) fn execute_ask_blocking_observed(parsed: &Value, on_enqueued: impl FnOnce(u64)) -> Result<Value, String> {
    execute_ask_with_observer(parsed, on_enqueued)
}

pub(crate) fn resolve_ask_from_chat(app: &AppHandle, ask_id: u64, index: usize) -> bool {
    if index > 1 || !crate::mcp::resolve_ask(ask_id, index) {
        return false;
    }
    let _ = app.emit_to("main", "kuro-ask-cancel", &crate::mcp::AskCancelEvent { id: ask_id, reason: "resolved".into() });
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn ask_result_tools_and_plate_lifecycle() {
        for p in [
            json!({ "ok": false, "id": 1, "timeout": true }),
            json!({ "ok": false, "id": 2, "cancelled": true, "reason": "user" }),
            json!({ "ok": false, "id": 3, "disabled": true }),
        ] {
            let t = ask_result(p.clone());
            assert_eq!(t["isError"], json!(true));
            assert_eq!(serde_json::from_str::<Value>(t["content"][0]["text"].as_str().unwrap()).unwrap(), p);
        }
        assert_eq!(ask_result(json!({ "ok": true, "id": 4, "index": 1, "answer": "yes" }))["isError"], json!(false));

        let defs = extra_tool_definitions();
        assert_eq!(defs.iter().filter_map(|v| v["name"].as_str()).collect::<Vec<_>>(), vec!["show_plate", "ask_user"]);
        assert_eq!(defs[1]["inputSchema"]["required"], json!(["question"]));
        assert!(defs[1]["inputSchema"]["properties"].get("detail").is_some() && defs[1]["inputSchema"]["properties"].get("plateText").is_some());

        assert!(build_plate_event(&json!({})).is_err());
        let captured = Arc::new(Mutex::new(Vec::<AgentCompanionEvent>::new()));
        let s1 = captured.clone();
        assert_eq!(try_execute_tool("show_plate", &json!({"text":"要删吗?","tone":"warn","ttlMs":25000,"source":"Antigravity","sound":true}), &move |e| s1.lock().unwrap().push(e)).unwrap()["isError"], json!(false));
        let s2 = captured.clone();
        assert_eq!(try_execute_tool("show_plate", &json!({"clear":true,"source":"Antigravity"}), &move |e| s2.lock().unwrap().push(e)).unwrap()["isError"], json!(false));
        let evs = captured.lock().unwrap();
        assert_eq!((evs.len(), evs[0].plate_text.as_deref(), evs[0].plate_tone.as_deref(), evs[0].ttl_ms, evs[0].sound), (2, Some("要删吗?"), Some("warn"), Some(25_000), Some(true)));
        assert_eq!((evs[1].kind.as_str(), evs[1].status.as_deref(), evs[1].plate_text.as_deref()), ("plate", Some("idle"), None));

        let zh = normalize_ask_tool_args(&json!({"question":"允许?","detail":"cargo test","plateText":"  Bash?  "}), "zh-CN").unwrap();
        assert_eq!((&zh["options"], &zh["primaryIndex"], &zh["plateText"]), (&json!(["拒绝", "允许"]), &json!(1), &json!("Bash?")));
        assert_eq!(normalize_ask_tool_args(&json!({"question":"Proceed?"}), "en-US").unwrap()["options"], json!(["Deny", "Allow"]));
        assert!(try_execute_tool("list_cats", &json!({}), &|_| {}).is_none());
    }
}
