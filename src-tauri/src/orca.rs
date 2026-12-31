// The Orca adapter: translating `orca-plugin/kurocat-bridge` activity payloads into the
// companion events the pet already understands.
//
// This module is a local fork addition, kept out of `mcp.rs` on purpose: upstream rewrites
// large parts of `mcp.rs` every release, so the more of our Orca work lives in its own file,
// the less a merge has to reconcile. `mcp.rs` keeps only the hookup (recognise the payload,
// call `parse_orca_agent_event`) and the yield logic that belongs to the hook/MCP flows.
//
// See LOCAL_FORK.md for the merge table.

use serde_json::Value;

use crate::mcp::{clean_short_text, now_epoch_ms, AgentCompanionEvent};

/// Longest session key accepted from the Orca bridge. An Orca pane key is
/// `structured-agent-session-<uuid>:<uuid>` (89 chars), so the generic 48-char cap would
/// truncate it past the point where two chats can be told apart.
const ORCA_SESSION_KEY_MAX_CHARS: usize = 128;
/// A long folder workspace name still has to fit the label, so it is capped, not dropped.
const ORCA_SOURCE_MAX_CHARS: usize = 40;

/// Bubble text stays on one line at 10.5px inside a ~290px stage, so it is capped to what a
/// reader can take in at a glance; the bridge and the tool name carry the detail.
const ORCA_TEXT_MAX_CHARS: usize = 32;

/// A tool name sits mid-sentence ("Bash 中…"), so it gets less room than the sentence itself.
const ORCA_TOOL_MAX_CHARS: usize = 18;
/// `mainAgent.state` is a short word (`working`, `blocked`, ...); anything longer is not one.
const ORCA_STATE_MAX_CHARS: usize = 24;

/// True when `raw` is an Orca agent activity payload rather than a native agent hook payload.
///
/// The Orca bridge always sets `"adapter": "orca"`; an unwrapped `agent.status.changed`
/// payload (`paneKey` + a known `state`, no `kind`) is accepted too so a hand-rolled
/// `curl` can drive the pet.
pub(crate) fn is_orca_agent_payload(raw: &Value) -> bool {
    let payload = raw.get("orca").filter(|v| v.is_object()).unwrap_or(raw);
    if !matches!(payload.get("kind").and_then(Value::as_str), None | Some("status")) {
        return false;
    }
    let Some(state) = payload.get("state").and_then(Value::as_str) else {
        return false;
    };
    if orca_state_to_status(state, None).is_none() {
        return false;
    }
    let marked = payload
        .get("adapter")
        .and_then(Value::as_str)
        .is_some_and(|a| a.eq_ignore_ascii_case("orca"));
    // A hand-rolled `curl` without the marker still needs a pane key to be identifiable.
    marked || payload.get("paneKey").and_then(Value::as_str).is_some()
}

/// Orca `agent.status.changed` state -> KuroCat companion status.
///
/// `blocked` and `waiting` both mean "a person has to act" in Orca, so both land on
/// `waiting` (the cat looks up at you). A finished turn only turns red when Orca says the
/// turn actually failed: cancellation, superseded, interruption and unconfirmed outcomes
/// are not failures.
fn orca_state_to_status(state: &str, outcome: Option<&str>) -> Option<&'static str> {
    match state.trim().to_ascii_lowercase().as_str() {
        "working" => Some("working"),
        "blocked" | "waiting" => Some("waiting"),
        "done" => match outcome.map(|o| o.trim().to_ascii_lowercase()) {
            Some(o) if o == "failure" => Some("error"),
            _ => Some("done"),
        },
        "error" | "failed" => Some("error"),
        // Orca has no `idle`: a pane that closes or an agent that disappears never dispatches a
        // final state. The bridge says so itself, and the pet clears that agent's bubble.
        "idle" | "gone" | "closed" | "exited" => Some("idle"),
        _ => None,
    }
}

/// Orca's `mainAgent.state`, forwarded as its own vocabulary.
///
/// The top-level `state` describes the pane, which includes whatever its sub-agents are doing; a
/// disagreeing `mainAgent.state` is the only signal Orca sends for "the main agent is waiting on
/// them". It travels verbatim (not pre-mapped to a KuroCat status) so the frontend's `phaseHint`
/// stays the single place that decides what the copy says.
///
/// Two shapes, nested first, flat as the fallback — exactly how `outcome` is read above. The bridge
/// plugin forwards this field **flat** (`"mainAgentState": "waiting"`, see `buildStatusEvent` in
/// `orca-plugin/kurocat-bridge/src/kurocat.ts`), while Orca's own host event and a hand-rolled
/// `curl` use the nested `mainAgent.state`.
///
/// The field name has to stay identical on both sides, and the two sides used to be tested
/// separately (the plugin asserted the flat name it writes, this adapter asserted the nested shape
/// it reads), so a rename on one side was invisible: the flat field was dropped here for a whole
/// release (2026-12-10 audit, P1-1). `tests::the_bridges_own_flat_payload_keeps_the_main_agents_state`
/// feeds the plugin's real bytes in, and `scripts/test-orca-bridge-contract.mjs` fails if either
/// side renames it.
fn orca_main_agent_state(payload: &Value) -> Option<String> {
    payload
        .get("mainAgent")
        .and_then(|m| m.get("state"))
        .or_else(|| payload.get("mainAgentState"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        // The Orca path skips the length limits every other entry point applies, so cap it here.
        .and_then(|s| clean_short_text(&s, ORCA_STATE_MAX_CHARS))
}

fn orca_decision_reason(payload: &Value, status: &str) -> Option<String> {
    if status != "waiting" {
        return None;
    }
    payload
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|reason| reason.eq_ignore_ascii_case("decision"))
        .map(|_| "decision".to_string())
}

fn orca_detail(payload: &Value) -> Option<String> {
    payload
        .get("detail")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, 240))
}

/// Bubble lifetime for one Orca state.
///
/// Orca only dispatches `agent.status.changed` on a transition, and it dispatches nothing at all
/// when a pane closes, so a bubble must not outlive its agent by long. A busy agent keeps its
/// bubble alive on its own: Orca reports every step (per tool call), so a `working` bubble is
/// refreshed while work continues. An actionable state (`waiting`) is deliberately longer: a
/// person has to come back to it.
fn orca_ttl_ms(status: &str) -> u64 {
    match status {
        // `thinking` is the quieter half of the same state: Orca re-reports a live agent about
        // once a second whichever phase it is in, so the two deserve the same lifetime. A
        // shorter one for `thinking` would blink out during a long silent reasoning step.
        "working" | "thinking" => 60_000,
        "waiting" => 180_000,
        "done" => 6_500,
        "error" => 8_500,
        _ => 1_000,
    }
}

fn orca_default_text(status: &str) -> &'static str {
    match status {
        "working" => "写代码中…",
        "thinking" => "思考中…",
        "waiting" => "等你确认操作",
        "done" => "任务完成！",
        "error" => "任务出错了",
        _ => "处理中…",
    }
}

/// The bridge's `phase` field, when it says something KuroCat models.
///
/// Only `thinking` and `working` are accepted, and only for a `working` state. Anything else —
/// absent, misspelled, a future phase — is ignored so a stray value can never leave the pet
/// stuck in a pose, and the caller falls back to its own heuristic.
fn orca_phase_of(payload: &Value) -> Option<&'static str> {
    match payload.get("phase").and_then(Value::as_str).map(str::trim) {
        Some("thinking") => Some("thinking"),
        Some("working") => Some("working"),
        _ => None,
    }
}

/// Workspace label for an Orca agent: the workspace name, with `Orca` as the fallback.
///
/// `workspace` is the display name the bridge resolved (`workspace.list`); without it the
/// last path segment of `workspaceId` / `worktreeId` still gives the repo name.
fn orca_source_label(payload: &Value) -> String {
    let name = payload
        .get("workspace")
        .or_else(|| payload.get("workspaceName"))
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, ORCA_SOURCE_MAX_CHARS))
        .or_else(|| {
            payload
                .get("workspaceId")
                .or_else(|| payload.get("worktreeId"))
                .and_then(Value::as_str)
                .and_then(|id| id.rsplit('/').find(|seg| !seg.is_empty()))
                .and_then(|seg| clean_short_text(seg, ORCA_SOURCE_MAX_CHARS))
        });
    // The bubble already stacks under the pet inside Orca, and every pill carries a tone icon,
    // so an `Orca · ` prefix only costs width. The workspace name alone is what tells two
    // sessions apart; `Orca` stays the fallback when Orca names no workspace.
    name.unwrap_or_else(|| "Orca".to_string())
}

/// Bubble text: the tool being run, then what the agent is doing.
fn orca_text(payload: &Value, status: &str) -> String {
    // One line, and short: an Orca pane title repeats the workspace name the bubble already shows
    // as its label (`claude · sockeye` under label `sockeye`), so composing `{title} · {detail}`
    // put the same word on screen twice and pushed the pill past the window width. The pill now
    // carries only what the agent is doing — and since 2026-12-10 (audit P2-7) the bridge does not
    // send `title` at all, so a payload that still carries one is a hand-written `curl` and is
    // ignored just the same.
    let explicit = payload
        .get("text")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, ORCA_TEXT_MAX_CHARS));
    if let Some(text) = explicit {
        return text;
    }
    let tool = payload
        .get("tool")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, ORCA_TOOL_MAX_CHARS));
    let detail = match (&tool, status) {
        (Some(tool), "working") => format!("{tool} 中…"),
        (Some(tool), _) => format!("{tool} · {}", orca_default_text(status)),
        (None, _) => orca_default_text(status).to_string(),
    };
    clean_short_text(&detail, ORCA_TEXT_MAX_CHARS).unwrap_or(detail)
}

/// One bubble per Orca agent. A terminal agent is keyed by its `terminalId` (stable for the
/// life of the terminal); a chat agent has no terminal, so its `paneKey` is the key.
fn orca_session_key(payload: &Value) -> Option<String> {
    payload
        .get("terminalId")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, ORCA_SESSION_KEY_MAX_CHARS))
        .or_else(|| {
            payload
                .get("paneKey")
                .and_then(Value::as_str)
                .and_then(|s| clean_short_text(s, ORCA_SESSION_KEY_MAX_CHARS))
        })
}

/// Translates an Orca agent activity payload (see `orca-plugin/kurocat-bridge`) into the
/// companion event the pet already understands. Returns `None` for states the pet does not
/// model (e.g. an unknown future Orca state) instead of guessing.
pub(crate) fn parse_orca_agent_event(raw: &Value) -> Option<AgentCompanionEvent> {
    let payload = raw
        .get("orca")
        .filter(|v| v.is_object())
        .unwrap_or(raw);
    if !matches!(payload.get("kind").and_then(Value::as_str), None | Some("status")) {
        return None;
    }
    let state = payload.get("state").and_then(Value::as_str)?;
    let outcome = payload
        .get("mainAgent")
        .and_then(|m| m.get("outcome"))
        .or_else(|| payload.get("outcome"))
        .and_then(Value::as_str);
    let status = orca_state_to_status(state, outcome)?;
    let tool = payload
        .get("tool")
        .and_then(Value::as_str)
        .and_then(|s| clean_short_text(s, 36));
    // 5.2.2 splits `thinking` (continuous chin-rest pose) from `working` (typing hands), but
    // Orca reports one `working` state for both. The bridge plugin is the source of truth here:
    // only it compares `agent.tool.before/after` against Orca's once-a-second status events, so
    // it sends the answer as `phase`. The tool-name heuristic below stays as the fallback for a
    // raw payload POSTed by hand and for an older plugin that predates the field.
    // Only the Orca adapter is reinterpreted here; hook sources (claude/codex/DSH) already
    // distinguish the two themselves and must keep their own mapping untouched.
    let status = if status == "working" {
        orca_phase_of(payload)
            .unwrap_or(if tool.is_none() { "thinking" } else { "working" })
    } else {
        status
    };
    let session = orca_session_key(payload)?;
    // The frontend drops an arrival whose `ts` is not newer than the last one it kept for the
    // session, so a `ts` from the future would retire every real event that follows it. Everything
    // here is produced on this machine, so nothing legitimate is ever ahead of the pet's clock.
    let ts = payload
        .get("ts")
        .and_then(Value::as_u64)
        .or_else(|| payload.get("receivedAt").and_then(Value::as_u64))
        .filter(|v| *v > 0)
        .map(|v| v.min(now_epoch_ms()))
        .unwrap_or_else(now_epoch_ms);
    let explicit_ttl = payload
        .get("ttlMs")
        .and_then(Value::as_u64)
        .map(|v| v.clamp(1_000, 300_000));
    Some(AgentCompanionEvent {
        kind: "status".to_string(),
        status: Some(status.to_string()),
        action: None,
        source: Some(orca_source_label(payload)),
        session: Some(session),
        // An empty text is how the frontend is told to drop a bubble, which is what a gone
        // agent needs; a default sentence here would leave it on screen.
        text: if status == "idle" {
            None
        } else {
            Some(orca_text(payload, status))
        },
        tool,
        auto_type: Some(status == "working"),
        sound: None,
        ttl_ms: Some(explicit_ttl.unwrap_or_else(|| orca_ttl_ms(status))),
        ts,
        // Orca reports an agent's activity, never its billing: there is no token or cost data
        // behind these events, so they stay empty rather than inventing a usage bubble.
        cost: None,
        currency: None,
        input_tokens: None,
        output_tokens: None,
        cache_read_tokens: None,
        cache_write_tokens: None,
        // Orca reports the main agent's own state next to the pane's: when the two disagree, a
        // sub-agent is doing the work, and the frontend says so in the pill's copy.
        main_agent_state: orca_main_agent_state(payload),
        reason: orca_decision_reason(payload, status),
        detail: orca_detail(payload),
        plate_text: crate::local::decision_mcp::sanitize_plate_text(
            payload.get("plateText").and_then(Value::as_str),
        ),
        plate_tone: payload
            .get("plateTone")
            .and_then(Value::as_str)
            .map(|s| crate::local::decision_mcp::normalize_plate_tone(Some(s)).to_string()),
    })
}

/// Test-only payload builders, shared with the end-to-end loopback test in `mcp.rs` so the
/// HTTP route is exercised with exactly the shape the bridge plugin sends.
#[cfg(test)]
pub(crate) mod test_fixtures {
    use serde_json::{json, Value};

    pub(crate) fn chat_payload(state: &str, extra: Value) -> Value {
        let mut payload = json!({
            "adapter": "orca",
            "paneKey": "structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73",
            "workspace": "sockeye",
            // No `title`, `agent` or `surface`: the bridge stopped sending them (2026-12-10 audit,
            // P2-7 - this adapter reads none of them) and a fixture that still carried them would
            // keep the e2e test exercising a shape the plugin no longer produces.
            "state": state,
            "receivedAt": 1796575658974u64
        });
        if let (Some(obj), Some(extra)) = (payload.as_object_mut(), extra.as_object()) {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
        payload
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::test_fixtures::chat_payload as orca_chat_payload;
    use super::*;

    #[test]
    fn main_agent_state_is_capped() {
        let blocked = json!({ "mainAgent": { "state": "BLOCKED " } });
        assert_eq!(orca_main_agent_state(&blocked), Some("blocked".to_string()));
        let long = json!({ "mainAgent": { "state": "x".repeat(5_000) } });
        let capped = orca_main_agent_state(&long).expect("still a state");
        assert_eq!(capped.chars().count(), ORCA_STATE_MAX_CHARS, "an unbounded state reached the event");
    }

    #[test]
    fn orca_state_mapping_follows_semantics() {
        // working -> working, blocked/waiting -> waiting
        assert_eq!(orca_state_to_status("working", None), Some("working"));
        assert_eq!(orca_state_to_status("blocked", None), Some("waiting"));
        assert_eq!(orca_state_to_status("waiting", None), Some("waiting"));
        // done is only red when Orca says the turn failed
        assert_eq!(orca_state_to_status("done", Some("success")), Some("done"));
        assert_eq!(orca_state_to_status("done", Some("failure")), Some("error"));
        assert_eq!(orca_state_to_status("done", Some("cancellation")), Some("done"));
        assert_eq!(orca_state_to_status("done", Some("superseded")), Some("done"));
        assert_eq!(orca_state_to_status("done", None), Some("done"));
        // Orca dispatches nothing when a pane closes, so the bridge reports the absence itself.
        assert_eq!(orca_state_to_status("idle", None), Some("idle"));
        assert_eq!(orca_state_to_status("gone", None), Some("idle"));
        assert_eq!(orca_state_to_status("closed", None), Some("idle"));
        assert_eq!(orca_state_to_status("nonsense", None), None);
    }

    #[test]
    fn orca_forwards_the_main_agents_own_state_beside_the_panes() {
        // The pane says working; the main agent says waiting. That disagreement is the only thing
        // Orca sends for "a sub-agent is doing the work", and it must survive the adapter intact.
        let split = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({ "mainAgent": { "state": "waiting", "stateStartedAt": 1 } }),
        ))
        .expect("payload should dispatch");
        assert_eq!(split.status.as_deref(), Some("thinking"));
        assert_eq!(split.main_agent_state.as_deref(), Some("waiting"));

        // A matching state is still forwarded (the frontend is the one that decides they agree),
        // and an absent or blank one is simply None.
        let agreed = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({ "mainAgent": { "state": "Working" } }),
        ))
        .expect("payload should dispatch");
        assert_eq!(agreed.main_agent_state.as_deref(), Some("working"));
        let bare = parse_orca_agent_event(&orca_chat_payload("working", json!({})))
            .expect("payload should dispatch");
        assert_eq!(bare.main_agent_state, None);
        let empty = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({ "mainAgent": { "state": "  " } }),
        ))
        .expect("payload should dispatch");
        assert_eq!(empty.main_agent_state, None);

        // Nested stays the authority when a payload carries both shapes (Orca's host event plus an
        // older bridge field), so the fallback can never override the richer one.
        let both = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({ "mainAgent": { "state": "blocked" }, "mainAgentState": "waiting" }),
        ))
        .expect("payload should dispatch");
        assert_eq!(both.main_agent_state.as_deref(), Some("blocked"));
    }

    /// The bytes `buildStatusEvent` in `orca-plugin/kurocat-bridge/src/kurocat.ts` actually puts on
    /// the wire — captured by running that function (`JSON.stringify(wirePayloadOf(...))`), not
    /// written by hand here.
    ///
    /// Two things are the point. The flat `mainAgentState` near the end is the only shape the bridge
    /// sends, and for a while this adapter only read the nested one (2026-12-10 audit, P1-1). And
    /// nothing else is here: no `title`, no `agent`, no `surface` — the plugin now sends only what
    /// this adapter reads (P2-7), so a field appearing here again means the allow-list in
    /// `wirePayloadOf` was widened on purpose.
    const BRIDGE_STATUS_BYTES: &str = r#"{"adapter":"orca","state":"working","paneKey":"structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73","workspace":"sockeye","mainAgentState":"waiting","ts":1796575658974}"#;

    #[test]
    fn the_bridges_own_flat_payload_keeps_the_main_agents_state() {
        let raw: Value =
            serde_json::from_str(BRIDGE_STATUS_BYTES).expect("the bridge's own bytes should parse");
        // The bridge sends only what this adapter reads: if a `title`/`agent`/`surface` ever comes
        // back, it left the process for no reason (P2-7).
        for absent in ["title", "agent", "surface"] {
            assert!(
                raw.get(absent).is_none(),
                "the bridge no longer sends `{absent}`: the allow-list in wirePayloadOf is the contract"
            );
        }
        let event = parse_orca_agent_event(&raw).expect("the bridge's own bytes must dispatch");
        // The whole point: a sub-agent has the floor and the pet must be able to say so.
        assert_eq!(event.main_agent_state.as_deref(), Some("waiting"));
        // The rest is the same payload, so the adapter still reads it as the bridge meant it: one
        // bubble keyed by the pane key, labelled by the workspace, no tool in flight -> chin rest.
        assert_eq!(event.status.as_deref(), Some("thinking"));
        assert_eq!(
            event.session.as_deref(),
            Some(
                "structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73"
            )
        );
        assert_eq!(event.source.as_deref(), Some("sockeye"));
    }

    #[test]
    fn a_timestamp_from_the_future_is_clamped_to_the_pets_own_clock() {
        let mut raw: Value =
            serde_json::from_str(BRIDGE_STATUS_BYTES).expect("the bridge's own bytes should parse");
        let before = now_epoch_ms();
        raw["ts"] = Value::from(u64::MAX);
        let event =
            parse_orca_agent_event(&raw).expect("a far-future `ts` must still dispatch");
        let after = now_epoch_ms();
        assert!(
            before <= event.ts && event.ts <= after,
            "a future `ts` is clamped to now, got {} outside {before}..={after}",
            event.ts
        );
    }

    #[test]
    fn orca_gone_agent_clears_its_bubble_and_a_live_one_expires_sooner_than_a_native_hook() {
        // A closed pane: no text, because an empty text is the frontend's cue to drop the bubble.
        let gone = parse_orca_agent_event(&json!({
            "adapter": "orca",
            "state": "idle",
            "terminalId": "term_gone",
            "workspace": "sockeye",
            "surface": "terminal"
        }))
        .expect("a gone agent should dispatch");
        assert_eq!(gone.status.as_deref(), Some("idle"));
        assert_eq!(gone.text, None);
        assert_eq!(gone.session.as_deref(), Some("term_gone"));

        // A working agent keeps Orca's shorter lifetime: Orca reports every step, so a bubble that
        // hears nothing for a minute belonged to an agent that is no longer there.
        let working = parse_orca_agent_event(&json!({
            "adapter": "orca",
            "state": "working",
            "terminalId": "term_live",
            "workspace": "sockeye"
        }))
        .expect("a working agent should dispatch");
        assert_eq!(working.ttl_ms, Some(60_000));

        // A person has to come back to a blocked agent, so that bubble stays long.
        let blocked = parse_orca_agent_event(&json!({
            "adapter": "orca",
            "state": "blocked",
            "terminalId": "term_blocked",
            "workspace": "sockeye"
        }))
        .expect("a blocked agent should dispatch");
        assert_eq!(blocked.ttl_ms, Some(180_000));

        // The bridge may override the lifetime explicitly.
        let pinned = parse_orca_agent_event(&json!({
            "adapter": "orca",
            "state": "working",
            "terminalId": "term_pinned",
            "ttlMs": 5_000
        }))
        .expect("an explicit ttl should survive");
        assert_eq!(pinned.ttl_ms, Some(5_000));
    }

    #[test]
    fn orca_chat_agent_gets_one_bubble_keyed_by_pane_key() {
        let ev = parse_orca_agent_event(&orca_chat_payload("working", json!({})))
            .expect("chat payload should dispatch");
        assert_eq!(ev.kind, "status");
        // No tool in the step: the model is thinking, so the pet rests its chin instead of typing.
        assert_eq!(ev.status.as_deref(), Some("thinking"));
        // The full pane key survives: two chats must never collapse into one bubble.
        assert_eq!(
            ev.session.as_deref(),
            Some(
                "structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73"
            )
        );
        assert_eq!(ev.source.as_deref(), Some("sockeye"));
        assert_eq!(ev.auto_type, Some(false));
        assert_eq!(ev.ts, 1796575658974);
        assert!(ev.text.as_deref().unwrap_or("").contains("思考中"));
        // Orca reports activity, never billing: no usage fields are invented for it.
        assert_eq!(ev.cost, None);
        assert_eq!(ev.currency, None);
        assert_eq!(ev.input_tokens, None);
        assert_eq!(ev.output_tokens, None);
        assert_eq!(ev.cache_read_tokens, None);
        assert_eq!(ev.cache_write_tokens, None);
    }

    #[test]
    fn orca_working_step_with_a_tool_name_is_working_not_thinking() {
        // The tool name is the only tell Orca gives us between "running a tool" and "reasoning",
        // matching 5.2.2's working/thinking split for native hooks.
        let with_tool = parse_orca_agent_event(&orca_chat_payload("working", json!({ "tool": "Bash" })))
            .expect("payload should dispatch");
        assert_eq!(with_tool.status.as_deref(), Some("working"));
        assert_eq!(with_tool.auto_type, Some(true));
        assert_eq!(with_tool.ttl_ms, Some(60_000));
        // A bare step is thinking with the same shorter lifetime.
        let bare = parse_orca_agent_event(&orca_chat_payload("working", json!({})))
            .expect("payload should dispatch");
        assert_eq!(bare.status.as_deref(), Some("thinking"));
        assert_eq!(bare.ttl_ms, Some(60_000));
    }

    #[test]
    fn orca_phase_field_decides_the_half_of_working_the_bridge_measured() {
        // A chat tab never sees a tool hook, so the bridge is the only thing that can say a turn
        // has started typing; its `phase` must win over the tool-name heuristic, which without a
        // tool would read `thinking` forever.
        let typing = parse_orca_agent_event(&orca_chat_payload("working", json!({ "phase": "working" })))
            .expect("payload should dispatch");
        assert_eq!(typing.status.as_deref(), Some("working"));
        assert_eq!(typing.auto_type, Some(true), "typing means hands on the keyboard");
        assert!(typing.text.as_deref().unwrap_or("").contains("写代码"));

        // The same shape without a tool, declared as thinking: the chin-rest pose.
        let pondering =
            parse_orca_agent_event(&orca_chat_payload("working", json!({ "phase": "thinking" })))
                .expect("payload should dispatch");
        assert_eq!(pondering.status.as_deref(), Some("thinking"));
        assert_eq!(pondering.auto_type, Some(false));

        // A tool name in the payload does not override the bridge: a terminal agent keeping its
        // typing pose through a long command names the tool on every hook, but a plain repeat of
        // the status event says `thinking` once it is done.
        let finished = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({ "tool": "Bash", "phase": "thinking" }),
        ))
        .expect("payload should dispatch");
        assert_eq!(finished.status.as_deref(), Some("thinking"));
        assert_eq!(finished.auto_type, Some(false));

        // Only `working` has two halves; a phase on any other state is meaningless and ignored.
        let blocked = parse_orca_agent_event(&orca_chat_payload(
            "blocked",
            json!({ "phase": "working" }),
        ))
        .expect("payload should dispatch");
        assert_eq!(blocked.status.as_deref(), Some("waiting"));
    }

    #[test]
    fn orca_unknown_phase_is_ignored_and_the_tool_heuristic_still_decides() {
        // A malformed or future `phase` must not be trusted into either pose.
        for phase in [json!("napping"), json!("Thinking"), json!(""), json!(7), json!(null)] {
            let bare = parse_orca_agent_event(&orca_chat_payload("working", json!({ "phase": phase })))
                .expect("payload should dispatch");
            assert_eq!(
                bare.status.as_deref(),
                Some("thinking"),
                "invalid phase {phase} falls back to the bare-step heuristic"
            );
            let with_tool = parse_orca_agent_event(&orca_chat_payload(
                "working",
                json!({ "phase": phase, "tool": "Edit" }),
            ))
            .expect("payload should dispatch");
            assert_eq!(with_tool.status.as_deref(), Some("working"), "phase {phase} with a tool");
        }
    }

    #[test]
    fn orca_payload_without_a_phase_keeps_the_pre_bridge_behaviour() {
        // A hand-rolled `curl` and an older plugin send no `phase` at all: the 5.2.2 heuristic
        // (tool name present = executing) has to keep working exactly as before.
        let bare = parse_orca_agent_event(&orca_chat_payload("working", json!({})))
            .expect("payload should dispatch");
        assert_eq!(bare.status.as_deref(), Some("thinking"));
        assert_eq!(bare.ttl_ms, Some(60_000));
        let with_tool = parse_orca_agent_event(&orca_chat_payload("working", json!({ "tool": "Bash" })))
            .expect("payload should dispatch");
        assert_eq!(with_tool.status.as_deref(), Some("working"));
        assert_eq!(with_tool.auto_type, Some(true));
        // And the two phases keep sharing the 60 s lifetime Orca's re-reporting justifies.
        let typing = parse_orca_agent_event(&orca_chat_payload("working", json!({ "phase": "working" })))
            .expect("payload should dispatch");
        assert_eq!(typing.ttl_ms, Some(60_000));
    }

    #[test]
    fn orca_terminal_agent_is_keyed_by_terminal_id_and_shows_the_tool() {
        let ev = parse_orca_agent_event(&orca_chat_payload(
            "working",
            json!({
                "terminalId": "term_0b040c89-46c3-47c3-ae09-2934e2d43a7d",
                "title": "claude · sockeye",
                "tool": "Edit"
            }),
        ))
        .expect("terminal payload should dispatch");
        assert_eq!(ev.session.as_deref(), Some("term_0b040c89-46c3-47c3-ae09-2934e2d43a7d"));
        assert_eq!(ev.tool.as_deref(), Some("Edit"));
        let text = ev.text.unwrap_or_default();
        assert!(
            !text.contains("claude · sockeye"),
            "the pane title repeats the label and is dropped from the pill: {text}"
        );
        assert!(text.contains("Edit"), "bubble names the tool: {text}");
    }

    #[test]
    fn orca_done_reads_outcome_from_main_agent() {
        let failed = parse_orca_agent_event(&orca_chat_payload(
            "done",
            json!({ "mainAgent": { "state": "done", "outcome": "failure", "stateStartedAt": 1 } }),
        ))
        .expect("payload should dispatch");
        assert_eq!(failed.status.as_deref(), Some("error"));
        assert_eq!(failed.auto_type, Some(false));

        let cancelled = parse_orca_agent_event(&orca_chat_payload(
            "done",
            json!({ "mainAgent": { "state": "done", "outcome": "cancellation", "stateStartedAt": 1 } }),
        ))
        .expect("payload should dispatch");
        assert_eq!(cancelled.status.as_deref(), Some("done"));
    }

    #[test]
    fn orca_detection_keeps_native_hook_payloads_untouched() {
        // A Claude Code hook payload without the adapter marker is not an Orca event.
        assert!(!is_orca_agent_payload(&json!({
            "hook_event_name": "Stop",
            "session_id": "abc123"
        })));
        // ...and a direct companion event still takes the normal path.
        assert!(!is_orca_agent_payload(&json!({ "kind": "status", "status": "working" })));
        assert!(is_orca_agent_payload(&orca_chat_payload("working", json!({}))));
        // An unwrapped Orca payload (hand-rolled curl) is still recognised.
        assert!(is_orca_agent_payload(&json!({
            "paneKey": "structured-agent-session-abc:def",
            "state": "blocked"
        })));
        // Unknown states are dropped instead of guessed at.
        let unknown = json!({ "adapter": "orca", "paneKey": "p", "state": "hibernating" });
        assert!(!is_orca_agent_payload(&unknown));
        assert!(parse_orca_agent_event(&unknown).is_none());
    }

    #[test]
    fn orca_source_falls_back_to_the_worktree_name() {
        let ev = parse_orca_agent_event(&json!({
            "adapter": "orca",
            "paneKey": "pane-1",
            "state": "working",
            "workspaceId": "24ba5619-b9d9-4113-9085-e4abeac8e5b4::/Users/me/orca/workspaces/KuroCat/sockeye"
        }))
        .expect("payload should dispatch");
        assert_eq!(ev.source.as_deref(), Some("sockeye"));
    }

    #[test]
    fn reason_marks_only_a_waiting_decision() {
        for reason in ["decision", "  DeCiSiOn  "] {
            let ev = parse_orca_agent_event(&json!({
                "adapter": "orca", "state": "waiting", "reason": reason, "paneKey": "p"
            }))
            .expect("waiting decision should dispatch");
            assert_eq!(ev.reason.as_deref(), Some("decision"));
            assert_eq!(ev.status.as_deref(), Some("waiting"));
            assert_eq!(ev.text.as_deref(), Some("等你确认操作"), "the adapter keeps the ordinary copy");
        }
        for (state, reason) in [
            ("waiting", "permission"),
            ("working", "decision"),
            ("done", "decision"),
        ] {
            let ev = parse_orca_agent_event(&json!({
                "adapter": "orca", "state": state, "reason": reason, "paneKey": "p"
            }))
            .expect("ordinary event should dispatch");
            assert_eq!(ev.reason, None, "{state} + {reason} must stay ordinary");
        }
        let missing = parse_orca_agent_event(&json!({
            "adapter": "orca", "state": "waiting", "paneKey": "p"
        }))
        .expect("ordinary waiting should dispatch");
        assert_eq!(missing.reason, None);
        assert_eq!(missing.text.as_deref(), Some("等你确认操作"));
    }

    #[test]
    fn orca_preserves_approval_detail_and_plate_fields() {
        let ev = parse_orca_agent_event(&orca_chat_payload(
            "blocked",
            json!({
                "tool": "Bash",
                "detail": "Bash: cargo test --lib",
                "plateText": "Bash?",
                "plateTone": "warn"
            }),
        ))
        .expect("blocked with detail should dispatch");
        assert_eq!(ev.status.as_deref(), Some("waiting"));
        assert_eq!(ev.tool.as_deref(), Some("Bash"));
        assert_eq!(ev.detail.as_deref(), Some("Bash: cargo test --lib"));
        assert_eq!(ev.plate_text.as_deref(), Some("Bash?"));
        assert_eq!(ev.plate_tone.as_deref(), Some("warn"));
    }
}
