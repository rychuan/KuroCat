// LOCAL FORK — Orca bridge payload adapter (kept out of upstream `mcp.rs`).

use serde_json::Value;
use crate::mcp::{clean_short_text, now_epoch_ms, AgentCompanionEvent};

const ORCA_SESSION_KEY_MAX_CHARS: usize = 128;
const ORCA_SOURCE_MAX_CHARS: usize = 40;
const ORCA_TEXT_MAX_CHARS: usize = 32;
const ORCA_TOOL_MAX_CHARS: usize = 18;
const ORCA_STATE_MAX_CHARS: usize = 24;

fn clean_field(v: &Value, key: &str, max: usize) -> Option<String> {
    v.get(key).and_then(Value::as_str).and_then(|s| clean_short_text(s, max))
}

pub(crate) fn is_orca_agent_payload(raw: &Value) -> bool {
    let payload = raw.get("orca").filter(|v| v.is_object()).unwrap_or(raw);
    if !matches!(payload.get("kind").and_then(Value::as_str), None | Some("status")) { return false; }
    let Some(state) = payload.get("state").and_then(Value::as_str) else { return false };
    if orca_state_to_status(state, None).is_none() { return false; }
    let marked = payload.get("adapter").and_then(Value::as_str).is_some_and(|a| a.eq_ignore_ascii_case("orca"));
    marked || payload.get("paneKey").and_then(Value::as_str).is_some()
}

fn orca_state_to_status(state: &str, outcome: Option<&str>) -> Option<&'static str> {
    match state.trim().to_ascii_lowercase().as_str() {
        "working" => Some("working"),
        "blocked" | "waiting" => Some("waiting"),
        "done" => Some(if outcome.is_some_and(|o| o.trim().eq_ignore_ascii_case("failure")) { "error" } else { "done" }),
        "error" | "failed" => Some("error"),
        "idle" | "gone" | "closed" | "exited" => Some("idle"),
        _ => None,
    }
}

fn orca_main_agent_state(payload: &Value) -> Option<String> {
    payload
        .get("mainAgent")
        .and_then(|m| m.get("state"))
        .or_else(|| payload.get("mainAgentState"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| clean_short_text(&s.to_ascii_lowercase(), ORCA_STATE_MAX_CHARS))
}

fn orca_decision_reason(payload: &Value, status: &str) -> Option<String> {
    (status == "waiting" && payload.get("reason").and_then(Value::as_str).is_some_and(|r| r.trim().eq_ignore_ascii_case("decision")))
        .then(|| "decision".to_string())
}

fn orca_detail(payload: &Value) -> Option<String> { clean_field(payload, "detail", 240) }

fn orca_ttl_ms(status: &str) -> u64 {
    match status { "working" | "thinking" => 60_000, "waiting" => 180_000, "done" => 6_500, "error" => 8_500, _ => 1_000 }
}

fn orca_default_text(status: &str) -> &'static str {
    match status { "working" => "写代码中…", "thinking" => "思考中…", "waiting" => "等你确认操作", "done" => "任务完成！", "error" => "任务出错了", _ => "处理中…" }
}

fn orca_phase_of(payload: &Value) -> Option<&'static str> {
    match payload.get("phase").and_then(Value::as_str).map(str::trim) {
        Some("thinking") => Some("thinking"),
        Some("working") => Some("working"),
        _ => None,
    }
}

fn opaque_workspace_segment(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    let is_uuid = |raw: &str| raw.len() == 36 && raw.bytes().enumerate().all(|(index, byte)| match index {
        8 | 13 | 18 | 23 => byte == b'-',
        _ => byte.is_ascii_hexdigit(),
    });
    if ["folder:", "identity:", "bot:", "chat:", "session:", "orca-bot-chat:", "structured-agent-session"]
        .iter().any(|prefix| lower.starts_with(prefix))
    {
        return true;
    }
    for prefix in ["term_", "structworker_"] {
        if let Some(suffix) = lower.strip_prefix(prefix) {
            let machine_suffix = is_uuid(suffix) || (suffix.len() >= 8 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'_' || byte == b'-'));
            if machine_suffix {
                return true;
            }
        }
    }
    is_uuid(&lower) || (lower.len() >= 14 && lower.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'_' || byte == b'-'))
}

fn orca_source_label(payload: &Value) -> String {
    clean_field(payload, "workspace", ORCA_SOURCE_MAX_CHARS)
        .or_else(|| clean_field(payload, "workspaceName", ORCA_SOURCE_MAX_CHARS))
        .or_else(|| {
            payload.get("workspaceId").or_else(|| payload.get("worktreeId"))
                .and_then(Value::as_str)
                .and_then(|id| id.rsplit('/').find(|seg| !seg.is_empty()))
                .filter(|seg| !opaque_workspace_segment(seg))
                .and_then(|seg| clean_short_text(seg, ORCA_SOURCE_MAX_CHARS))
        })
        .unwrap_or_else(|| "Orca".into())
}

fn orca_text(payload: &Value, status: &str) -> String {
    if let Some(t) = clean_field(payload, "text", ORCA_TEXT_MAX_CHARS) { return t; }
    let detail = match (clean_field(payload, "tool", ORCA_TOOL_MAX_CHARS), status) {
        (Some(tool), "working") => format!("{tool} 中…"),
        (Some(tool), _) => format!("{tool} · {}", orca_default_text(status)),
        (None, _) => orca_default_text(status).to_string(),
    };
    clean_short_text(&detail, ORCA_TEXT_MAX_CHARS).unwrap_or(detail)
}

fn orca_session_key(payload: &Value) -> Option<String> {
    clean_field(payload, "terminalId", ORCA_SESSION_KEY_MAX_CHARS)
        .or_else(|| clean_field(payload, "paneKey", ORCA_SESSION_KEY_MAX_CHARS))
}

pub(crate) fn parse_orca_agent_event(raw: &Value) -> Option<AgentCompanionEvent> {
    let payload = raw.get("orca").filter(|v| v.is_object()).unwrap_or(raw);
    if !matches!(payload.get("kind").and_then(Value::as_str), None | Some("status")) { return None; }
    let state = payload.get("state").and_then(Value::as_str)?;
    let outcome = payload.get("mainAgent").and_then(|m| m.get("outcome")).or_else(|| payload.get("outcome")).and_then(Value::as_str);
    let status = orca_state_to_status(state, outcome)?;
    let tool = clean_field(payload, "tool", 36);
    let status = if status == "working" { orca_phase_of(payload).unwrap_or(if tool.is_none() { "thinking" } else { "working" }) } else { status };
    let session = orca_session_key(payload)?;
    let ts = payload.get("ts").and_then(Value::as_u64)
        .or_else(|| payload.get("receivedAt").and_then(Value::as_u64))
        .filter(|v| *v > 0)
        .map(|v| v.min(now_epoch_ms()))
        .unwrap_or_else(now_epoch_ms);
    let ttl_ms = payload.get("ttlMs").and_then(Value::as_u64).map(|v| v.clamp(1_000, 300_000)).unwrap_or_else(|| orca_ttl_ms(status));
    Some(AgentCompanionEvent {
        kind: "status".into(),
        status: Some(status.into()),
        source: Some(orca_source_label(payload)),
        session: Some(session),
        text: (status != "idle").then(|| orca_text(payload, status)),
        tool,
        auto_type: Some(status == "working"),
        ttl_ms: Some(ttl_ms),
        ts,
        main_agent_state: orca_main_agent_state(payload),
        reason: orca_decision_reason(payload, status),
        detail: orca_detail(payload),
        plate_text: crate::local::decision_mcp::sanitize_plate_text(payload.get("plateText").and_then(Value::as_str)),
        plate_tone: payload.get("plateTone").and_then(Value::as_str).map(|s| crate::local::decision_mcp::normalize_plate_tone(Some(s)).into()),
        ..Default::default()
    })
}

#[cfg(test)]
pub(crate) mod test_fixtures {
    use serde_json::{json, Value};
    pub(crate) fn chat_payload(state: &str, extra: Value) -> Value {
        let mut p = json!({
            "adapter": "orca",
            "paneKey": "structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73",
            "workspace": "sockeye", "state": state, "receivedAt": 1796575658974u64
        });
        if let (Some(obj), Some(ex)) = (p.as_object_mut(), extra.as_object()) {
            for (k, v) in ex { obj.insert(k.clone(), v.clone()); }
        }
        p
    }
}

#[cfg(test)]
mod tests {
    use super::test_fixtures::chat_payload;
    use super::*;
    use serde_json::json;

    const BRIDGE_STATUS_BYTES: &str = r#"{"adapter":"orca","state":"working","paneKey":"structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73","workspace":"sockeye","mainAgentState":"waiting","ts":1796575658974}"#;

    #[test]
    fn state_mapping_and_main_agent_state() {
        for (st, out, want) in [
            ("working", None, Some("working")), ("blocked", None, Some("waiting")), ("waiting", None, Some("waiting")),
            ("done", Some("success"), Some("done")), ("done", Some("failure"), Some("error")),
            ("done", Some("cancellation"), Some("done")), ("done", Some("superseded"), Some("done")),
            ("done", None, Some("done")), ("idle", None, Some("idle")), ("gone", None, Some("idle")),
            ("closed", None, Some("idle")), ("nonsense", None, None),
        ] { assert_eq!(orca_state_to_status(st, out), want, "{st}/{out:?}"); }

        let capped = orca_main_agent_state(&json!({ "mainAgent": { "state": "x".repeat(5_000) } })).unwrap();
        assert_eq!(capped.chars().count(), ORCA_STATE_MAX_CHARS);
        assert_eq!(orca_main_agent_state(&json!({ "mainAgent": { "state": "BLOCKED " } })).as_deref(), Some("blocked"));

        for (extra, want_main) in [
            (json!({ "mainAgent": { "state": "waiting", "stateStartedAt": 1 } }), Some("waiting")),
            (json!({ "mainAgent": { "state": "Working" } }), Some("working")),
            (json!({}), None),
            (json!({ "mainAgent": { "state": "  " } }), None),
            (json!({ "mainAgent": { "state": "blocked" }, "mainAgentState": "waiting" }), Some("blocked")),
        ] {
            let ev = parse_orca_agent_event(&chat_payload("working", extra)).unwrap();
            assert_eq!((ev.status.as_deref(), ev.main_agent_state.as_deref()), (Some("thinking"), want_main));
        }
    }

    #[test]
    fn bridge_bytes_and_timestamp_clamping() {
        let raw: Value = serde_json::from_str(BRIDGE_STATUS_BYTES).unwrap();
        for absent in ["title", "agent", "surface"] { assert!(raw.get(absent).is_none()); }
        let ev = parse_orca_agent_event(&raw).unwrap();
        assert_eq!((ev.main_agent_state.as_deref(), ev.status.as_deref(), ev.source.as_deref()), (Some("waiting"), Some("thinking"), Some("sockeye")));
        assert_eq!(ev.session.as_deref(), Some("structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73"));

        let mut fut = raw;
        let before = now_epoch_ms();
        fut["ts"] = Value::from(u64::MAX);
        let ev = parse_orca_agent_event(&fut).unwrap();
        assert!(before <= ev.ts && ev.ts <= now_epoch_ms());
    }

    #[test]
    fn phase_tool_ttl_and_chat_defaults() {
        for (state, extra, want_status, want_auto, want_ttl) in [
            ("working", json!({}), "thinking", false, 60_000),
            ("working", json!({ "tool": "Bash" }), "working", true, 60_000),
            ("working", json!({ "phase": "working" }), "working", true, 60_000),
            ("working", json!({ "phase": "thinking" }), "thinking", false, 60_000),
            ("working", json!({ "tool": "Bash", "phase": "thinking" }), "thinking", false, 60_000),
            ("blocked", json!({ "phase": "working" }), "waiting", false, 180_000),
            ("working", json!({ "ttlMs": 5_000 }), "thinking", false, 5_000),
        ] {
            let ev = parse_orca_agent_event(&chat_payload(state, extra)).unwrap();
            assert_eq!((ev.status.as_deref(), ev.auto_type, ev.ttl_ms), (Some(want_status), Some(want_auto), Some(want_ttl)));
        }
        for bad_phase in [json!("napping"), json!("Thinking"), json!(""), json!(7), json!(null)] {
            assert_eq!(parse_orca_agent_event(&chat_payload("working", json!({ "phase": bad_phase }))).unwrap().status.as_deref(), Some("thinking"));
            assert_eq!(parse_orca_agent_event(&chat_payload("working", json!({ "phase": bad_phase, "tool": "Edit" }))).unwrap().status.as_deref(), Some("working"));
        }
        let gone = parse_orca_agent_event(&json!({ "adapter": "orca", "state": "idle", "terminalId": "term_gone", "workspace": "sockeye" })).unwrap();
        assert_eq!((gone.status.as_deref(), gone.text, gone.session.as_deref()), (Some("idle"), None, Some("term_gone")));
        let chat = parse_orca_agent_event(&chat_payload("working", json!({}))).unwrap();
        assert!(chat.text.as_deref().unwrap_or("").contains("思考中"));
        assert_eq!((chat.cost, chat.currency, chat.input_tokens, chat.output_tokens, chat.cache_read_tokens, chat.cache_write_tokens), (None, None, None, None, None, None));
        let term = parse_orca_agent_event(&chat_payload("working", json!({ "terminalId": "term_1", "title": "claude · sockeye", "tool": "Edit" }))).unwrap();
        assert_eq!((term.session.as_deref(), term.tool.as_deref()), (Some("term_1"), Some("Edit")));
        let text = term.text.unwrap_or_default();
        assert!(!text.contains("claude · sockeye") && text.contains("Edit"));
    }

    #[test]
    fn outcome_detection_source_reason_and_approval_fields() {
        let failed = parse_orca_agent_event(&chat_payload("done", json!({ "mainAgent": { "state": "done", "outcome": "failure" } }))).unwrap();
        assert_eq!((failed.status.as_deref(), failed.auto_type), (Some("error"), Some(false)));
        let cancelled = parse_orca_agent_event(&chat_payload("done", json!({ "mainAgent": { "state": "done", "outcome": "cancellation" } }))).unwrap();
        assert_eq!(cancelled.status.as_deref(), Some("done"));

        assert!(!is_orca_agent_payload(&json!({ "hook_event_name": "Stop", "session_id": "abc" })));
        assert!(!is_orca_agent_payload(&json!({ "kind": "status", "status": "working" })));
        assert!(is_orca_agent_payload(&chat_payload("working", json!({}))));
        assert!(is_orca_agent_payload(&json!({ "paneKey": "structured-agent-session-abc:def", "state": "blocked" })));
        let unknown = json!({ "adapter": "orca", "paneKey": "p", "state": "hibernating" });
        assert!(!is_orca_agent_payload(&unknown) && parse_orca_agent_event(&unknown).is_none());

        let ws = parse_orca_agent_event(&json!({ "adapter": "orca", "paneKey": "p", "state": "working", "workspaceId": "id::/Users/me/orca/workspaces/KuroCat/sockeye" })).unwrap();
        assert_eq!(ws.source.as_deref(), Some("sockeye"));
        for workspace_id in [
            "folder:fa32270e-7a51-4e63-aa3e-01f5787d34ba",
            "identity:wt2:local:66917128-a0b6-4c15-ac41-c1643faf799a",
            "fa32270e-7a51-4e63-aa3e-01f5787d34ba",
            "orca-bot-chat:fa32270e-7a51-4e63-aa3e-01f5787d34ba",
        ] {
            let event = parse_orca_agent_event(&json!({ "adapter": "orca", "paneKey": "p", "state": "working", "workspaceId": workspace_id })).unwrap();
            assert_eq!(event.source.as_deref(), Some("Orca"), "{workspace_id} 泄漏为机器 ID");
        }
        let nested = parse_orca_agent_event(&json!({ "adapter": "orca", "paneKey": "p", "state": "working", "workspaceId": "/Users/me/orca/workspaces/KuroCat/fa32270e-7a51-4e63-aa3e-01f5787d34ba" })).unwrap();
        assert_eq!(nested.source.as_deref(), Some("Orca"), "末段 UUID 不应回退成父目录名");
        let ordinary = parse_orca_agent_event(&json!({ "adapter": "orca", "paneKey": "p", "state": "working", "workspaceId": "/Users/me/orca/workspaces/KuroCat/term_demo" })).unwrap();
        assert_eq!(ordinary.source.as_deref(), Some("term_demo"));
        let terminal = parse_orca_agent_event(&json!({ "adapter": "orca", "paneKey": "p", "state": "working", "workspaceId": "term_0b040c89-46c3-47c3-ae09-2934e2d43a7d" })).unwrap();
        assert_eq!(terminal.source.as_deref(), Some("Orca"));

        for r in ["decision", "  DeCiSiOn  "] {
            let ev = parse_orca_agent_event(&json!({ "adapter": "orca", "state": "waiting", "reason": r, "paneKey": "p" })).unwrap();
            assert_eq!((ev.reason.as_deref(), ev.status.as_deref(), ev.text.as_deref()), (Some("decision"), Some("waiting"), Some("等你确认操作")));
        }
        for (st, r) in [("waiting", "permission"), ("working", "decision"), ("done", "decision")] {
            assert_eq!(parse_orca_agent_event(&json!({ "adapter": "orca", "state": st, "reason": r, "paneKey": "p" })).unwrap().reason, None);
        }
        let plain = parse_orca_agent_event(&json!({ "adapter": "orca", "state": "waiting", "paneKey": "p" })).unwrap();
        assert_eq!((plain.reason, plain.text.as_deref()), (None, Some("等你确认操作")));

        let approval = parse_orca_agent_event(&chat_payload("blocked", json!({ "tool": "Bash", "detail": "Bash: cargo test --lib", "plateText": "Bash?", "plateTone": "warn" }))).unwrap();
        assert_eq!((approval.status.as_deref(), approval.tool.as_deref(), approval.detail.as_deref(), approval.plate_text.as_deref(), approval.plate_tone.as_deref()),
            (Some("waiting"), Some("Bash"), Some("Bash: cargo test --lib"), Some("Bash?"), Some("warn")));
    }
}
