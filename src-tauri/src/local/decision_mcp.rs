//! MCP tools for desktop sign plates (`show_plate`) and interactive quick decisions (`ask_user`).
//!
//! Works uniformly across Streamable HTTP MCP (`POST /mcp`) and Stdio MCP (`KuroCat --mcp`),
//! covering Antigravity, pi, Claude Code, and Orca agents alike.

use crate::config::load_settings;
use crate::mcp::{
    ask_broker, clean_short_text, is_ask_enabled, now_epoch_ms, parse_ask_request,
    post_loopback_json_with_response, AgentCompanionEvent, AskResolution,
};
use std::time::Duration;
use serde_json::{json, Value};

const PLATE_TEXT_MAX_CHARS: usize = 16;
const PLATE_DEFAULT_TTL_MS: u64 = 15_000;
const PLATE_MIN_TTL_MS: u64 = 1_000;
const PLATE_MAX_TTL_MS: u64 = 300_000;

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
            "description": "Raise or clear a 3D floating sign plate next to KuroCat (e.g., '要删吗?', 'Bash?', 'PASS!', '选方案'). Works across Antigravity, pi, Claude Code, and Orca agents without creating an extra status pill.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": {
                        "type": "string",
                        "maxLength": 16,
                        "description": "Short label shown on the 3D floating plate (1-16 chars, e.g. '要删吗?', 'Bash?', 'PASS!', '?'). Required unless clear=true."
                    },
                    "tone": {
                        "type": "string",
                        "enum": ["decision", "success", "warn", "error"],
                        "description": "Plate accent palette: decision (ice blue, default), success (mint green), warn (amber), or error (coral red)."
                    },
                    "ttlMs": {
                        "type": "integer",
                        "minimum": 1000,
                        "maximum": 300000,
                        "description": "How long the plate stays visible in milliseconds (default: 15000)."
                    },
                    "source": {
                        "type": "string",
                        "description": "Optional agent badge name (e.g. 'Antigravity', 'pi', 'Claude Code')."
                    },
                    "session": {
                        "type": "string",
                        "description": "Optional plate key so multiple agents can independently raise/clear their own plates."
                    },
                    "sound": {
                        "type": "boolean",
                        "description": "Play the gentle ice-blue chime when raising the plate (default: false)."
                    },
                    "clear": {
                        "type": "boolean",
                        "description": "Set true to immediately hide the plate for this session."
                    }
                }
            }
        }),
        json!({
            "name": "ask_user",
            "description": "Show an interactive desktop approval/decision card above KuroCat with the full question, command/file/context detail preview, 2 clickable buttons, and an automatic 3D sign plate. Blocks until the user clicks an option (or times out safely) and returns their choice. Works for Antigravity, pi, Claude Code, and Orca agents.",
            "inputSchema": {
                "type": "object",
                "required": ["question"],
                "properties": {
                    "question": {
                        "type": "string",
                        "maxLength": 160,
                        "description": "Concise question shown at the top of the confirmation card."
                    },
                    "detail": {
                        "type": "string",
                        "maxLength": 240,
                        "description": "Optional command, file path, diff summary, or approval context shown directly in monospace preview on the card."
                    },
                    "source": {
                        "type": "string",
                        "maxLength": 40,
                        "description": "Optional agent / workspace badge shown in the card header (e.g. 'Antigravity', 'pi', 'Claude Code · Bash')."
                    },
                    "options": {
                        "type": "array",
                        "minItems": 2,
                        "maxItems": 2,
                        "items": { "type": "string", "maxLength": 24 },
                        "description": "Two clickable button labels [secondary, primary], e.g. ['拒绝', '允许'] or ['方案 A', '方案 B']."
                    },
                    "primaryIndex": {
                        "type": "integer",
                        "enum": [0, 1],
                        "description": "Which option button is highlighted as primary (default: 1)."
                    },
                    "plateText": {
                        "type": "string",
                        "maxLength": 16,
                        "description": "Optional short label for the 3D sign plate raised next to the cat while waiting (e.g. '要删吗?', 'Bash?', '选方案'; defaults to smart label or '?')."
                    },
                    "timeoutMs": {
                        "type": "integer",
                        "minimum": 5000,
                        "maximum": 300000,
                        "description": "Maximum wait time in milliseconds before safely timing out (default: 60000)."
                    }
                }
            }
        }),
    ]
}

fn ok_text(payload: Value) -> Value {
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [{ "type": "text", "text": text }],
        "isError": false
    })
}

/// The tool result for an ask that came back: a success when it carries an answer, and a failed
/// tool when it does not.
fn ask_result(val: Value) -> Value {
    // `ok: false` is an ask that did not get an answer: a timeout, a cancellation, or the bubble
    // being switched off. It is reported as a failed tool, so an agent that only looks at
    // `isError` does not read a timeout as an answer (audit of local/5.3.1-2). The payload is kept
    // whole, since it says which of the three it was.
    let answered = val.get("ok").and_then(Value::as_bool) != Some(false);
    if answered {
        ok_text(val)
    } else {
        err_text(&serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string()))
    }
}

fn err_text(msg: &str) -> Value {
    json!({
        "content": [{ "type": "text", "text": msg }],
        "isError": true
    })
}

pub(crate) fn build_plate_event(args: &Value) -> Result<AgentCompanionEvent, &'static str> {
    let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(false);
    let source = args
        .get("source")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, 28));
    let session = args
        .get("session")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, 64))
        .or_else(|| source.clone())
        .unwrap_or_else(|| "mcp-plate".to_string());

    if clear {
        return Ok(AgentCompanionEvent {
            kind: "plate".to_string(),
            status: Some("idle".to_string()),
            source,
            session: Some(session),
            plate_text: None,
            plate_tone: None,
            sound: Some(false),
            ttl_ms: Some(1_000),
            ts: now_epoch_ms(),
            ..Default::default()
        });
    }

    let plate_text = sanitize_plate_text(args.get("text").and_then(Value::as_str))
        .ok_or("Missing non-empty 'text' string (or set clear: true).")?;
    let plate_tone = normalize_plate_tone(args.get("tone").and_then(Value::as_str)).to_string();
    let ttl_ms = args
        .get("ttlMs")
        .and_then(Value::as_u64)
        .unwrap_or(PLATE_DEFAULT_TTL_MS)
        .clamp(PLATE_MIN_TTL_MS, PLATE_MAX_TTL_MS);
    let sound = args.get("sound").and_then(Value::as_bool).unwrap_or(false);

    Ok(AgentCompanionEvent {
        kind: "plate".to_string(),
        status: Some("waiting".to_string()),
        source,
        session: Some(session),
        plate_text: Some(plate_text),
        plate_tone: Some(plate_tone),
        sound: Some(sound),
        ttl_ms: Some(ttl_ms),
        ts: now_epoch_ms(),
        ..Default::default()
    })
}

pub(crate) fn normalize_ask_tool_args(args: &Value, locale: &str) -> Result<Value, &'static str> {
    let Some(obj) = args.as_object() else {
        return Err("Expected JSON object arguments.");
    };
    let mut normalized = obj.clone();
    if !normalized.contains_key("options") {
        let chinese = locale.to_ascii_lowercase().starts_with("zh");
        normalized.insert(
            "options".to_string(),
            if chinese {
                json!(["拒绝", "允许"])
            } else {
                json!(["Deny", "Allow"])
            },
        );
    }
    if !normalized.contains_key("primaryIndex") {
        normalized.insert("primaryIndex".to_string(), json!(1));
    }
    if let Some(raw_plate) = normalized.get("plateText").and_then(Value::as_str) {
        if let Some(clean) = sanitize_plate_text(Some(raw_plate)) {
            normalized.insert("plateText".to_string(), Value::String(clean));
        } else {
            normalized.remove("plateText");
        }
    }
    Ok(Value::Object(normalized))
}

pub(crate) fn try_execute_tool(
    name: &str,
    args: &Value,
    on_agent_event: &dyn Fn(AgentCompanionEvent),
) -> Option<Value> {
    match name {
        "show_plate" => {
            let ev = match build_plate_event(args) {
                Ok(ev) => ev,
                Err(msg) => return Some(err_text(msg)),
            };
            let cleared = ev.plate_text.is_none();
            let resp = json!({
                "ok": true,
                "cleared": cleared,
                "session": ev.session,
                "text": ev.plate_text,
                "tone": ev.plate_tone,
                "ttlMs": ev.ttl_ms,
            });
            on_agent_event(ev);
            Some(ok_text(resp))
        }
        "ask_user" => {
            let settings = load_settings();
            let locale = crate::i18n::effective_locale(&settings.language);
            let req = match normalize_ask_tool_args(args, &locale) {
                Ok(v) => v,
                Err(msg) => return Some(err_text(msg)),
            };
            match execute_ask_blocking(&req) {
                Ok(val) => Some(ask_result(val)),
                Err(msg) => Some(err_text(&msg)),
            }
        }
        _ => None,
    }
}

/// Asks the person through the desktop confirmation bubble and waits for the answer.
///
/// This is the fork's `ask_user` tool running the same request the `/ask` HTTP endpoint accepts, in
/// the process that has the bubble in front of it; otherwise it forwards to the one that does. It
/// used to live in `mcp.rs`, which upstream rewrites every release.
pub(crate) fn execute_ask_blocking(parsed: &Value) -> Result<Value, String> {
    let prompt = parse_ask_request(parsed).map_err(str::to_string)?;
    let timeout_ms = prompt.timeout_ms;
    let broker = ask_broker();

    if broker.has_frontend_handler() {
        if !is_ask_enabled() {
            return Ok(json!({
                "ok": false,
                "disabled": true,
                "error": "Desktop confirmation bubble is disabled in KuroCat settings"
            }));
        }
        let (ask_id, rx) = broker.enqueue(prompt).map_err(|code| match code {
            "busy" => "Too many pending confirmation bubbles (max 3)".to_string(),
            other => other.to_string(),
        })?;
        return Ok(match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
            Ok(AskResolution::Answered { index, answer }) => json!({
                "ok": true,
                "id": ask_id,
                "index": index,
                "answer": answer
            }),
            Ok(AskResolution::Cancelled { reason }) => {
                if reason == "disabled" {
                    json!({ "ok": false, "id": ask_id, "disabled": true })
                } else {
                    json!({ "ok": false, "id": ask_id, "cancelled": true, "reason": reason })
                }
            }
            Err(_) => {
                broker.expire(ask_id, "timeout");
                json!({ "ok": false, "id": ask_id, "timeout": true })
            }
        });
    }

    let settings = load_settings();
    if !settings.mcp_enabled || !settings.ask_bubble_enabled {
        return Ok(json!({
            "ok": false,
            "disabled": true,
            "error": "Desktop confirmation bubble is disabled in KuroCat settings"
        }));
    }
    let port = if settings.mcp_port == 0 { 27420 } else { settings.mcp_port };
    post_loopback_json_with_response(port, "/ask", parsed, timeout_ms.saturating_add(3_000))
        .ok_or_else(|| "Could not reach running KuroCat desktop confirmation UI on loopback /ask".to_string())
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// An ask that came back without an answer is a failed tool, not a success with a note.
    #[test]
    fn an_unanswered_ask_is_reported_as_a_failed_tool() {
        for payload in [
            json!({ "ok": false, "id": 1, "timeout": true }),
            json!({ "ok": false, "id": 2, "cancelled": true, "reason": "user" }),
            json!({ "ok": false, "id": 3, "disabled": true }),
        ] {
            let tool = ask_result(payload.clone());
            assert_eq!(tool["isError"], json!(true), "{payload}");
            let text = tool["content"][0]["text"].as_str().unwrap_or("");
            let back: Value = serde_json::from_str(text).expect("the payload is kept whole");
            assert_eq!(back, payload, "the reason must survive: {payload}");
        }
        let answered = ask_result(json!({ "ok": true, "id": 4, "index": 1, "answer": "yes" }));
        assert_eq!(answered["isError"], json!(false));
    }

    #[test]
    fn tool_definitions_expose_show_plate_and_ask_user() {
        let defs = extra_tool_definitions();
        let names: Vec<&str> = defs
            .iter()
            .filter_map(|v| v.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(names, vec!["show_plate", "ask_user"]);
        let ask = &defs[1];
        assert_eq!(ask["inputSchema"]["required"], json!(["question"]));
        assert!(ask["inputSchema"]["properties"].get("detail").is_some());
        assert!(ask["inputSchema"]["properties"].get("plateText").is_some());
    }

    #[test]
    fn show_plate_validates_raises_and_clears() {
        assert!(build_plate_event(&json!({})).is_err());

        let captured = Arc::new(Mutex::new(Vec::<AgentCompanionEvent>::new()));
        let sink = captured.clone();
        let res = try_execute_tool(
            "show_plate",
            &json!({
                "text": "要删吗?",
                "tone": "warn",
                "ttlMs": 25000,
                "source": "Antigravity",
                "sound": true
            }),
            &move |ev| sink.lock().unwrap().push(ev),
        )
        .expect("show_plate handled");
        assert_eq!(res["isError"], json!(false));

        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, "plate");
        assert_eq!(events[0].plate_text.as_deref(), Some("要删吗?"));
        assert_eq!(events[0].plate_tone.as_deref(), Some("warn"));
        assert_eq!(events[0].ttl_ms, Some(25_000));
        assert_eq!(events[0].sound, Some(true));
        drop(events);

        let sink2 = captured.clone();
        let clear_res = try_execute_tool(
            "show_plate",
            &json!({ "clear": true, "source": "Antigravity" }),
            &move |ev| sink2.lock().unwrap().push(ev),
        )
        .expect("show_plate clear handled");
        assert_eq!(clear_res["isError"], json!(false));
        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[1].kind, "plate");
        assert_eq!(events[1].status.as_deref(), Some("idle"));
        assert_eq!(events[1].plate_text, None);
    }

    #[test]
    fn ask_user_normalizes_locale_defaults_and_plate_text() {
        let zh = normalize_ask_tool_args(
            &json!({
                "question": "允许执行这条命令吗？",
                "detail": "cargo test --lib",
                "plateText": "  Bash?  "
            }),
            "zh-CN",
        )
        .expect("zh args valid");
        assert_eq!(zh["options"], json!(["拒绝", "允许"]));
        assert_eq!(zh["primaryIndex"], json!(1));
        assert_eq!(zh["plateText"], json!("Bash?"));

        let en = normalize_ask_tool_args(&json!({ "question": "Proceed?" }), "en-US")
            .expect("en args valid");
        assert_eq!(en["options"], json!(["Deny", "Allow"]));
    }

    #[test]
    fn unknown_tool_returns_none() {
        assert!(try_execute_tool("list_cats", &json!({}), &|_| {}).is_none());
    }
}
