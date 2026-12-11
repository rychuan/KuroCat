/**
 * LOCAL FORK — the Tauri half of the glow's debug switch.
 *
 * Two things the packaged app needs and a browser test cannot have:
 *
 *   1. The trace on disk. The mount's trace lines (level changes, arcs, plates, 極限突破) go to
 *      `console.log` in the webview, where nobody can read them. Here they are forwarded to
 *      `glow_trace`, which stamps them and appends them to `/tmp/kurocat-keyboard-glow.log`
 *      (`src-tauri/src/local/glow_debug.rs`).
 *   2. A way to look at a plate *now*, without shipping a build. `glow_debug_poll` reads
 *      `/tmp/kurocat-glow-force`; a `0`–`3` in it pins the level, `burst` fires 極限突破, and
 *      deleting the file puts everything back. The poll is one cheap `setInterval` at 500 ms, on
 *      purpose outside the render loop: nothing in the per-frame path may depend on a file.
 *
 * Nothing here runs outside Tauri, and nothing here can throw into a caller: a missing bridge just
 * means the console copy of the trace is the only copy.
 *
 *   echo 3 > /tmp/kurocat-glow-force     # pin MAX: wash + MAX + ゴゴゴ plates
 *   echo burst > /tmp/kurocat-glow-force # one 極限突破 (キィイン + 限界突破 + flash)
 *   rm -f /tmp/kurocat-glow-force        # back to the energy ladder
 *
 * See LOCAL_FORK.md.
 */

import {
  requestForcedGlowBurst,
  setForcedGlowLevel,
  setGlowTraceFile,
} from './keyboardGlow.ts';

/** The force file the Rust side reads. Documented here so `rm -f` is one copy-paste away. */
export const GLOW_FORCE_PATH = '/tmp/kurocat-glow-force';

/** Where the Rust side appends, for the report that quotes it. */
export const GLOW_TRACE_PATH = '/tmp/kurocat-keyboard-glow.log';

/** One poll per half second: fast enough to feel instant, slow enough to cost nothing. */
export const GLOW_POLL_MS = 500;

let installed = false;

/** Is this webview running inside the app (rather than a Node test or a plain browser)? */
export function inTauri(): boolean {
  const g = globalThis as unknown as Record<string, unknown>;
  return typeof g.__TAURI_INTERNALS__ !== 'undefined' || typeof g.__TAURI__ !== 'undefined';
}

/**
 * The level a force-file value stands for, or `null` for "no instruction".
 *
 * Exported because the file is authored by hand: `echo 3 >` adds a newline, `echo burst` is a word,
 * and neither a level that does not exist nor a typos should pin anything.
 */
export function toForcedLevel(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const whole = Math.round(value);
    return whole >= 0 && whole <= 3 ? whole : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? toForcedLevel(parsed) : null;
  }
  return null;
}

/** What the force file last told us. `burst` is one-shot, so repeating polls must not re-fire it. */
let appliedForce: number | 'burst' | null = null;

/**
 * Rule for one poll's answer: `0`–`3` pins the level, `burst` slams once, `null` lets go.
 *
 * `burst` is different from a level in one important way: the file keeps saying `burst` for as long
 * as it exists, and the poll runs twice a second. Firing on every poll would slam the plates fifty
 * times a second and the jolt would never end, so the instruction is latched — one slam per file
 * content, re-armed by writing the file again after removing it.
 */
export function applyGlowForceValue(value: unknown): void {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'burst') {
    if (appliedForce === 'burst') return;
    appliedForce = 'burst';
    // MAX first, so the burst lands on a lit board (the jolt and the wash both need L3).
    setForcedGlowLevel(3);
    requestForcedGlowBurst();
    return;
  }
  const level = toForcedLevel(value);
  appliedForce = level;
  setForcedGlowLevel(level);
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Wire the trace and the force poll once per app session. Safe to call from anywhere: no Tauri, no
 * effect; a second call is a no-op; a failing bridge leaves the console trace working.
 */
export function installGlowDebug(): void {
  if (installed) return;
  installed = true;
  void (async () => {
    try {
      const { invoke } = (await import('@tauri-apps/api/core')) as { invoke: Invoke };
      if (!inTauri()) return;
      setGlowTraceFile((line: string) => {
        // Fire and forget: the trace must never back-pressure a frame, and a lost line is fine.
        void invoke('glow_trace', { line }).catch(() => {});
      });
      startGlowForcePoll(invoke);
    } catch {
      // No Tauri API in this build (Node tests, the OBS browser source, a plain browser).
    }
  })();
}

/** One poll per `GLOW_POLL_MS`, for the whole session. Cheap: one IPC and one file read. */
function startGlowForcePoll(invoke: Invoke): void {
  try {
    setInterval(() => {
      void invoke<unknown>('glow_debug_poll')
        .then(applyGlowForceValue)
        .catch(() => {
          // The bridge went away (window closing): keep whatever we last had.
        });
    }, GLOW_POLL_MS);
  } catch {
    // No timers (a restricted context): the trace still works, the switch simply will not.
  }
}

/** Test seam: forget that we installed, so a unit test can call `installGlowDebug` again. */
export function resetGlowDebugForTests(): void {
  installed = false;
  appliedForce = null;
  setForcedGlowLevel(null);
  setGlowTraceFile(null);
}
