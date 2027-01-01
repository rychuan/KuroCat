//! LOCAL FORK — 100 ms coalescing gate for OBS `agentEvent` broadcasts.

use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

pub const AGENT_EVENT_WINDOW_MS: u64 = 100;

#[derive(Default)]
pub(crate) struct FrameGate { pending: Option<String> }

impl FrameGate {
    pub fn push(&mut self, raw: &str) -> bool { self.pending.replace(raw.to_string()).is_none() }
    pub fn take(&mut self) -> Option<String> { self.pending.take() }
    pub fn has_pending(&self) -> bool { self.pending.is_some() }
}

static GATE: OnceLock<Mutex<FrameGate>> = OnceLock::new();

fn gate() -> MutexGuard<'static, FrameGate> {
    GATE.get_or_init(|| Mutex::new(FrameGate::default())).lock().unwrap_or_else(|e| e.into_inner())
}

pub fn emit_agent_event(event: &impl serde::Serialize) {
    if !crate::obs::has_clients() {
        return;
    }
    let Ok(raw) = serde_json::to_string(event) else { return; };
    if gate().push(&raw) { std::thread::spawn(flush_after_window); }
}

fn flush_after_window() {
    std::thread::sleep(Duration::from_millis(AGENT_EVENT_WINDOW_MS));
    if let Some(raw) = gate().take() {
        crate::obs::broadcast_raw("agentEvent", &raw);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesces_burst_to_last_event_in_100ms_window() {
        assert_eq!(AGENT_EVENT_WINDOW_MS, 100);
        let mut g = FrameGate::default();
        assert!(g.push("first") && !g.push("second") && !g.push("third") && g.has_pending());
        assert_eq!(g.take().as_deref(), Some("third"));
        assert!(!g.has_pending() && g.take().is_none() && g.push("later"));
    }
}
