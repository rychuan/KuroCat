import { ORBIT_INPUT, resetOrbitView, type OrbitEngine } from './orbitControls.ts';

export type OrbitInteractionEvent = { kind: 'orbitDelta'; dAzDeg: number; dElDeg: number } | { kind: 'orbitReset' };
export interface OrbitDeltaSync { push(dAzDeg: number, dElDeg: number): void; finish(): void; dispose(): void; }
interface OrbitScheduler { setTimeout(cb: () => void, delayMs: number): ReturnType<typeof setTimeout>; clearTimeout(timer: ReturnType<typeof setTimeout>): void; }

export function createOrbitDeltaSync(
  send: (dAzDeg: number, dElDeg: number) => void,
  intervalMs = ORBIT_INPUT.obsSyncIntervalMs,
  scheduler: OrbitScheduler = globalThis,
): OrbitDeltaSync {
  let pendingAz = 0, pendingEl = 0, timer: ReturnType<typeof setTimeout> | null = null;
  const clear = (): void => { if (timer !== null) { scheduler.clearTimeout(timer); timer = null; } };
  const flush = (): void => {
    clear();
    if (pendingAz === 0 && pendingEl === 0) return;
    const az = pendingAz, el = pendingEl; pendingAz = 0; pendingEl = 0;
    send(az, el);
  };
  return {
    push(dAzDeg, dElDeg) { pendingAz += dAzDeg; pendingEl += dElDeg; if (timer === null) timer = scheduler.setTimeout(flush, intervalMs); },
    finish: flush,
    dispose() { clear(); pendingAz = 0; pendingEl = 0; },
  };
}

export async function sendOrbitDelta(dAzDeg: number, dElDeg: number): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('broadcast_pet_interaction', { payload: { kind: 'orbitDelta', dAzDeg, dElDeg } satisfies OrbitInteractionEvent, excludeMain: true });
  } catch { /* ignore outside Tauri */ }
}

export async function broadcastOrbitReset(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('broadcast_pet_interaction', { payload: { kind: 'orbitReset' } satisfies OrbitInteractionEvent, excludeMain: false });
  } catch { /* ignore outside Tauri */ }
}

export function applyOrbitInteraction(target: OrbitEngine | null, is3d: boolean, raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const ev = raw as { kind?: unknown; dAzDeg?: unknown; dElDeg?: unknown };
  if (ev.kind !== 'orbitDelta' && ev.kind !== 'orbitReset') return false;
  if (!target || !is3d) return true;
  if (ev.kind === 'orbitReset') resetOrbitView(target);
  else if (Number.isFinite(ev.dAzDeg) && Number.isFinite(ev.dElDeg)) target.addOrbitDelta(ev.dAzDeg as number, ev.dElDeg as number);
  return true;
}
