//! LOCAL FORK — one way to wait for a child process with a deadline.
//!
//! The Orca bridge status call and the Orca jump each had their own copy of this loop. The copies
//! had already drifted in one detail (what a broken process handle means), which is how two
//! "identical" helpers turn into two behaviours. Both now wrap the one below.

use std::process::{Child, ExitStatus};
use std::time::{Duration, Instant};

/// How often the child is asked whether it has exited. Ten milliseconds is short enough that a
/// 900 ms budget is not tens of thousands of calls, and fine enough to keep the deadline honest.
const POLL_STEP: Duration = Duration::from_millis(10);

/// How waiting on a child ended.
#[derive(Debug)]
pub(crate) enum WaitOutcome {
    /// The child exited by itself.
    Exited(ExitStatus),
    /// It was still running at the deadline: it has been killed and reaped.
    TimedOut,
    /// The process handle could not be asked (it was reaped elsewhere). The child is not waited on.
    HandleError,
}

/// Waits up to `timeout` for the child to exit by itself. Polling `try_wait` is what lets "give
/// up" also mean "stop it"; the `wait()` after `kill()` is what reaps it instead of leaving a
/// zombie.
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
