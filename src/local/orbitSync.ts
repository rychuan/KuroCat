import { ORBIT_INPUT, resetOrbitView, type OrbitEngine } from './orbitControls.ts';

export type OrbitInteractionEvent =
  | { kind: 'orbitDelta'; dAzDeg: number; dElDeg: number }
  | { kind: 'orbitReset' };

export interface OrbitDeltaSync {
  push(dAzDeg: number, dElDeg: number): void;
  finish(): void;
  dispose(): void;
}

interface OrbitScheduler {
  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(timer: ReturnType<typeof setTimeout>): void;
}

export function createOrbitDeltaSync(
  send: (dAzDeg: number, dElDeg: number) => void,
  intervalMs = ORBIT_INPUT.obsSyncIntervalMs,
  scheduler: OrbitScheduler = globalThis,
): OrbitDeltaSync {
  let pendingAz = 0;
  let pendingEl = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (timer !== null) {
      scheduler.clearTimeout(timer);
      timer = null;
    }
    if (pendingAz === 0 && pendingEl === 0) return;
    const dAzDeg = pendingAz;
    const dElDeg = pendingEl;
    pendingAz = 0;
    pendingEl = 0;
    send(dAzDeg, dElDeg);
  };

  return {
    push(dAzDeg, dElDeg): void {
      pendingAz += dAzDeg;
      pendingEl += dElDeg;
      if (timer === null) timer = scheduler.setTimeout(flush, intervalMs);
    },
    finish(): void {
      flush();
    },
    dispose(): void {
      if (timer !== null) scheduler.clearTimeout(timer);
      timer = null;
      pendingAz = 0;
      pendingEl = 0;
    },
  };
}

export async function sendOrbitDelta(dAzDeg: number, dElDeg: number): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('broadcast_pet_interaction', {
      payload: { kind: 'orbitDelta', dAzDeg, dElDeg } satisfies OrbitInteractionEvent,
      excludeMain: true,
    });
  } catch {
    // Browser preview and an OBS-less desktop both accept a dropped transient update.
  }
}

export async function broadcastOrbitReset(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('broadcast_pet_interaction', {
      payload: { kind: 'orbitReset' } satisfies OrbitInteractionEvent,
      excludeMain: false,
    });
  } catch {
    // The reset button is inert outside Tauri, just like the other desktop-only menu actions.
  }
}

export function applyOrbitInteraction(
  target: OrbitEngine | null,
  is3d: boolean,
  raw: unknown,
): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const event = raw as { kind?: unknown; dAzDeg?: unknown; dElDeg?: unknown };
  if (event.kind !== 'orbitDelta' && event.kind !== 'orbitReset') return false;
  if (!target || !is3d) return true;
  if (event.kind === 'orbitReset') {
    resetOrbitView(target);
    return true;
  }
  if (Number.isFinite(event.dAzDeg) && Number.isFinite(event.dElDeg)) {
    target.addOrbitDelta(event.dAzDeg as number, event.dElDeg as number);  }
  return true;
}
