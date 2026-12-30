import { decisionFeedback, type AskPlateSource } from './decisionFeedback.ts';
import { playDecisionTone } from './decisionSound.ts';

export interface AskPlateHandle {
  dispose(): void;
}

interface AskPromptLike extends AskPlateSource {
  id?: number;
}

function isAskCardOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const host = document.getElementById('ask-bubble');
  if (!host || host.classList.contains('hidden')) return false;
  return Boolean(host.querySelector('.ask-card'));
}

export async function attachAskPlateBridge(): Promise<AskPlateHandle> {
  const unlisteners: Array<() => void> = [];
  let observer: MutationObserver | null = null;
  let activeAskId: number | null = null;

  try {
    const { listen } = await import('@tauri-apps/api/event');
    unlisteners.push(
      await listen<AskPromptLike>('kuro-ask', (ev) => {
        const payload = ev.payload;
        if (!payload) return;
        const now = Date.now();
        activeAskId = typeof payload.id === 'number' ? payload.id : null;
        decisionFeedback.setAskPlate(payload, now);
        if (decisionFeedback.claimExternalSound(now)) {
          playDecisionTone();
        }
      }),
    );
    unlisteners.push(
      await listen<{ id?: number }>('kuro-ask-cancel', (ev) => {
        const id = ev.payload?.id;
        if (activeAskId !== null && typeof id === 'number' && id !== activeAskId) return;
        activeAskId = null;
        decisionFeedback.clearAskPlate();
      }),
    );
  } catch {
    // Non-Tauri context (Node tests / OBS browser source)
  }

  if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
    const host = document.getElementById('ask-bubble');
    if (host) {
      observer = new MutationObserver(() => {
        if (activeAskId !== null && !isAskCardOpen()) {
          activeAskId = null;
          decisionFeedback.clearAskPlate();
        }
      });
      observer.observe(host, {
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
        subtree: true,
      });
    }
  }

  return {
    dispose(): void {
      observer?.disconnect();
      observer = null;
      for (const unlisten of unlisteners) unlisten();
      unlisteners.length = 0;
      activeAskId = null;
      decisionFeedback.clearAskPlate();
    },
  };
}
