//! LOCAL FORK — shared deadline wait helper for child processes.

use std::process::{Child, ExitStatus};
use std::time::{Duration, Instant};

const POLL_STEP: Duration = Duration::from_millis(10);

#[derive(Debug)]
pub(crate) enum WaitOutcome {
    Exited(ExitStatus),
    TimedOut,
    HandleError,
}

pub(crate) fn wait_with_deadline(child: &mut Child, timeout: Duration) -> WaitOutcome {
    let deadline = Instant::now() + timeout;
    loop {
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
