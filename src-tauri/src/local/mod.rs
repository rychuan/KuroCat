//! LOCAL FORK — every Rust module this fork adds, under one directory.
//!
//! Upstream's `src-tauri/src/` stays free of `local_*` files, so an upstream merge touches exactly
//! one line of `lib.rs` (`mod local;`) plus the handful of call sites marked LOCAL-FORK.
//! Anything new that is ours belongs here rather than next to upstream's modules.
//!
//! See LOCAL_FORK.md for the merge rules.

pub mod bubble_hit;
pub mod decision_mcp;
pub mod media_activity;
pub mod obs_gate;
pub mod orca_bridge;
pub mod orca_bridge_install;
pub mod orca_jump;
pub mod peek_return;
pub mod redact;
pub mod scale_grip;
pub mod plate_settings;
pub mod process;
