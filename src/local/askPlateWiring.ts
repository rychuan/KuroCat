import { decisionFeedback, type AskPlateSource } from './decisionFeedback.ts';
import { playDecisionTone } from './decisionSound.ts';

export interface AskPlateHandle { dispose(): void }
interface AskPromptLike extends AskPlateSource { id?: number }

const isAskCardOpen = (): boolean => {
  const host = typeof document === 'undefined' ? null : document.getElementById('ask-bubble');
  return Boolean(host && !host.classList.contains('hidden') && host.querySelector('.ask-card'));
};

export async function attachAskPlateBridge(): Promise<AskPlateHandle> {
  const unlisteners: Array<() => void> = [];
  let observer: MutationObserver | null = null, activeAskId: number | null = null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    unlisteners.push(
      await listen<AskPromptLike>('kuro-ask', ({ payload }) => {
        if (!payload) return;
        const now = Date.now();
        activeAskId = typeof payload.id === 'number' ? payload.id : null;
        decisionFeedback.setAskPlate(payload, now);
        if (decisionFeedback.claimExternalSound(now)) playDecisionTone();
      }),
      await listen<{ id?: number }>('kuro-ask-cancel', ({ payload }) => {
        const id = payload?.id;
        if (activeAskId !== null && typeof id === 'number' && id !== activeAskId) return;
        activeAskId = null; decisionFeedback.clearAskPlate();
      }),
    );
  } catch { /* non-Tauri */ }

  const host = typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' ? document.getElementById('ask-bubble') : null;
  if (host) {
    observer = new MutationObserver(() => { if (activeAskId !== null && !isAskCardOpen()) { activeAskId = null; decisionFeedback.clearAskPlate(); } });
    observer.observe(host, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  }
  return {
    dispose(): void {
      observer?.disconnect(); observer = null;
      for (const u of unlisteners) u();
      unlisteners.length = 0; activeAskId = null; decisionFeedback.clearAskPlate();
    },
  };
}
