import { catAudio } from '../audio';
import { decisionFeedback } from './decisionFeedback.ts';

export function playDecisionTone(allowed = true): boolean {
  if (!allowed || (typeof document !== 'undefined' && document.hidden)) return false;
  const volume = catAudio.getExternalSfxVolume();
  if (!(volume > 0)) return false;
  const AudioContextClass = globalThis.window?.AudioContext;
  if (!AudioContextClass) return false;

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
    for (const note of [
      { frequency: 523.25, delay: 0, duration: 0.14 },
      { frequency: 783.99, delay: 0.105, duration: 0.24 },
    ]) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = start + note.delay;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(note.frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(1, at + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + note.duration);
      oscillator.connect(gain);
      gain.connect(master);
      oscillator.start(at);
      oscillator.stop(at + note.duration);
      last = oscillator;
    }
    last!.onended = () => {
      if (!ctx) return;
      master.disconnect();
      void ctx.close().catch(() => {});
    };
    return true;
  } catch {
    if (ctx) void ctx.close().catch(() => {});
    return false;
  }
}

export function playDecisionSound(sessionKey: string, allowed: boolean, now = Date.now()): boolean {
  if (!allowed || (typeof document !== 'undefined' && document.hidden)) return false;
  const volume = catAudio.getExternalSfxVolume();
  if (!(volume > 0)) return false;
  if (!decisionFeedback.claimSound(sessionKey, now)) return false;
  return playDecisionTone(true);
}
