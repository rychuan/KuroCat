import { invoke } from '@tauri-apps/api/core';
import { BELLY_TAP, resolveBellyPeekEdge } from './bellyTap';

export interface BellyPeekTarget {
  onBellyPeekRequest: ((clientX: number) => void) | null;
}

export interface BellyPeekWiringOptions {
  now: () => number;
  windowWidth: () => number;
  suppress: (until: number) => void;
  setEdge: (edge: 'left' | 'right') => void;
}

export function attachBellyPeekRequest(target: BellyPeekTarget, options: BellyPeekWiringOptions): void {
  target.onBellyPeekRequest = (clientX) => {
    options.suppress(options.now() + BELLY_TAP.dblclickSuppressMs);
    const applyEdge = (raw: string) => {
      const edge = resolveBellyPeekEdge(raw, clientX, options.windowWidth());
      options.setEdge(edge);
      void invoke('set_peek_edge', { edge }).catch((e) => console.error('[peek]', e));
    };
    void invoke<string>('peek_edge_for_cursor').then(applyEdge).catch(() => applyEdge(''));
  };
}
