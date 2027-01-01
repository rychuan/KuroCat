//! LOCAL FORK — shared deadline wait helper for child processes.

use std::process::{Child, ExitStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const POLL_STEP: Duration = Duration::from_millis(10);

#[derive(Debug)]
pub(crate) enum WaitOutcome {
    Exited(ExitStatus),
    TimedOut,
    Cancelled,
    HandleError,
}

pub(crate) fn wait_with_deadline(child: &mut Child, timeout: Duration) -> WaitOutcome {
    wait_with_deadline_or_cancel(child, timeout, None)
}

pub(crate) fn wait_with_deadline_or_cancel(child: &mut Child, timeout: Duration, cancel: Option<Arc<AtomicBool>>) -> WaitOutcome {
    let deadline = Instant::now() + timeout;
    loop {
        if cancel.as_ref().is_some_and(|flag| flag.load(Ordering::Acquire)) {
            let _ = child.kill();
            let _ = child.wait();
            return WaitOutcome::Cancelled;
        }
        match child.try_wait() {
            Ok(Some(status)) => return WaitOutcome::Exited(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL_STEP),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return WaitOutcome::TimedOut;
            }
            Err(_) => return WaitOutcome::HandleError,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_kills_and_reaps_a_long_running_child() {
        let mut child = std::process::Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let signal = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            signal.store(true, Ordering::Release);
        });
        let started = Instant::now();
        assert!(matches!(wait_with_deadline_or_cancel(&mut child, Duration::from_secs(5), Some(cancel)), WaitOutcome::Cancelled));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
