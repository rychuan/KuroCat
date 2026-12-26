//! LOCAL FORK — one `agentEvent` frame per 100 ms for the OBS browser source.
//!
//! OBS drew the stack straight off every SSE frame, and a multi-agent machine hands it a burst:
//! four agents finishing together, a tool hook and a status event for the same pane, the bridge
//! re-reporting a live session about once a second. Each frame is a WebView repaint in OBS, and
//! none of the intermediate ones are worth drawing — the later frame supersedes the earlier.
//!
//! So the last payload of a 100 ms window wins and everything before it is dropped. The window
//! only opens when OBS actually has a client connected: with OBS closed this module costs one
//! atomic read and returns, exactly like `obs::broadcast_raw` already did. The pet window itself
//! is untouched — it still gets every event on `kuro-agent-event`.
//!
//! See LOCAL_FORK.md for the merge rules.

use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

/// Length of one coalescing window. Ten frames a second is well past what a viewer can read on a
/// 8.5px pill, and short enough that a status change still feels immediate.
pub const AGENT_EVENT_WINDOW_MS: u64 = 100;

/// The one pending payload between two windows.
#[derive(Default)]
pub(crate) struct FrameGate {
    pending: Option<String>,
}

impl FrameGate {
    /// Stores `raw` as the frame to send, and answers whether the caller has to arm the timer.
    ///
    /// Only the first payload of a window arms it: the rest just overwrite each other, which is
    /// the whole saving (one thread hop per window instead of one per event).
    pub fn push(&mut self, raw: &str) -> bool {
        let arm = self.pending.is_none();
        self.pending = Some(raw.to_string());
        arm
    }

    /// Takes the frame to send, ending the window. `None` when nothing arrived (a shutdown, or a
    /// second flush thread that woke up after the first already sent).
    pub fn take(&mut self) -> Option<String> {
        self.pending.take()
    }

    pub fn has_pending(&self) -> bool {
        self.pending.is_some()
    }
}

static GATE: OnceLock<Mutex<FrameGate>> = OnceLock::new();

/// A poisoned lock must not wedge the pet's event path: the state behind it is a single `String`.
fn gate() -> MutexGuard<'static, FrameGate> {
    match GATE.get_or_init(|| Mutex::new(FrameGate::default())).lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// Hands one agent event to the coalescer. The only call our fork adds to `lib.rs`.
pub fn emit_agent_event(event: &impl serde::Serialize) {
    // OBS closed (the default) or nobody watching: nothing to coalesce, nothing to serialize.
    if !crate::obs::has_clients() {
        return;
    }
    let Ok(raw) = serde_json::to_string(event) else {
        return;
    };
    let arm = gate().push(&raw);
    if arm {
        std::thread::spawn(flush_after_window);
    }
}

fn flush_after_window() {
    std::thread::sleep(Duration::from_millis(AGENT_EVENT_WINDOW_MS));
    let payload = gate().take();
    if let Some(raw) = payload {
        crate::obs::broadcast_raw("agentEvent", &raw);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_burst_of_events_leaves_only_the_last_one() {
        let mut gate = FrameGate::default();
        assert!(gate.push("first"), "the first payload arms the window");
        assert!(!gate.push("second"), "a payload inside the window does not");
        assert!(!gate.push("third"));
        assert!(gate.has_pending());
        assert_eq!(gate.take().as_deref(), Some("third"), "the last one wins");
        assert!(!gate.has_pending(), "the window closed");
        assert_eq!(gate.take(), None, "a second flush has nothing to send");
        // And the next event opens a new window.
        assert!(gate.push("later"));
    }

    #[test]
    fn the_window_is_short_enough_to_feel_immediate() {
        assert_eq!(AGENT_EVENT_WINDOW_MS, 100);
    }
}
