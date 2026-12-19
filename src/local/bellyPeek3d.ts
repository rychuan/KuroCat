import { BELLY_TAP } from './bellyTap.ts';

export interface BellyTapEligibility {
  privacyMode: boolean;
  asleep: boolean;
  treatActive: boolean;
  externalRenderHook: unknown;
  gamepadActive: boolean;
  isDragging: boolean;
  skinId: string | undefined;
  peekEdge: string;
  boopAmt: number;
  tailRecoil: number;
  scruffAmt: number;
}

export function bellyTapEligible3d(state: BellyTapEligibility): boolean {
  return (
    !state.privacyMode &&
    !state.asleep &&
    !state.treatActive &&
    !state.externalRenderHook &&
    !state.gamepadActive &&
    !state.isDragging &&
    state.skinId !== 'naiwa' &&
    state.peekEdge === 'none' &&
    state.boopAmt <= 0.01 &&
    state.tailRecoil <= 0.02 &&
    state.scruffAmt <= 0.01
  );
}

export interface BellyPeek3dHost {
  sPeek: { hz: number };
  getTimer: () => number | null;
  setTimer: (timer: number | null) => void;
  onRequest: ((clientX: number) => void) | null;
  wakeRendering: () => void;
}

export function triggerBellyPeek3d(host: BellyPeek3dHost, clientX: number): void {
  host.sPeek.hz = BELLY_TAP.quickHz;
  if (typeof window !== 'undefined') {
    const previous = host.getTimer();
    if (previous !== null) window.clearTimeout(previous);
    host.setTimer(
      window.setTimeout(() => {
        host.setTimer(null);
        host.sPeek.hz = BELLY_TAP.normalHz;
        host.wakeRendering();
      }, BELLY_TAP.quickRestoreMs),
    );
  }
  host.onRequest?.(clientX);
}
