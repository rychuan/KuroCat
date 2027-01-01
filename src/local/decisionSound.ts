import { catAudio } from '../audio';
import { decisionFeedback } from './decisionFeedback.ts';

const TONE_NOTES = [{ f: 523.25, d: 0, dur: 0.14 }, { f: 783.99, d: 0.105, dur: 0.24 }] as const;

export function playDecisionTone(allowed = true): boolean {
  if (!allowed || (typeof document !== 'undefined' && document.hidden)) return false;
  const volume = catAudio.getExternalSfxVolume(), AudioContextClass = globalThis.window?.AudioContext;
  if (!(volume > 0) || !AudioContextClass) return false;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContextClass();
    void ctx.resume().catch(() => {});
    const start = ctx.currentTime + 0.008;
    if (!Number.isFinite(start)) return false;
    const master = ctx.createGain();
    master.gain.value = Math.min(1, volume) * 0.12;
    master.connect(ctx.destination);
    let last: OscillatorNode | null = null;
    for (const n of TONE_NOTES) {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), at = start + n.d;
      osc.type = 'sine'; osc.frequency.setValueAtTime(n.f, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(1, at + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + n.dur);
      osc.connect(gain); gain.connect(master); osc.start(at); osc.stop(at + n.dur);
      last = osc;
    }
    last!.onended = () => { if (ctx) { master.disconnect(); void ctx.close().catch(() => {}); } };
    return true;
  } catch {
    if (ctx) void ctx.close().catch(() => {});
    return false;
  }
}

export const playDecisionSound = (sessionKey: string, allowed: boolean, now = Date.now()): boolean =>
  allowed && !(typeof document !== 'undefined' && document.hidden) && catAudio.getExternalSfxVolume() > 0 && decisionFeedback.claimSound(sessionKey, now) && playDecisionTone(true);
