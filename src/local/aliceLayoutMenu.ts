import { aliceLayoutLabel } from './strings.ts';

export interface AliceLayoutMenuHandle {
  sync(layout?: string): void;
  dispose(): void;
}

export function ensureAliceLayoutButtons(root: ParentNode = document): void {
  for (const container of root.querySelectorAll<HTMLElement>('.seg-control.seg-4, .kb-pills.kb-pills-4')) {
    if (!container.querySelector('[data-kblayout="65"]')) continue;
    let button = container.querySelector<HTMLButtonElement>('[data-kblayout="alice"]');
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.kblayout = 'alice';
      button.className = container.classList.contains('kb-pills') ? 'kb-pill' : 'seg-btn';
      container.appendChild(button);
    }
    const label = aliceLayoutLabel();
    if (button.textContent !== label) button.textContent = label;
    container.style.gridTemplateColumns = 'repeat(5, minmax(0, 1fr))';
  }
}

export function attachAliceLayoutMenu(root: Document = document): AliceLayoutMenuHandle {
  const ensure = () => ensureAliceLayoutButtons(root);
  ensure();
  const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(ensure);
  observer?.observe(root, { childList: true, subtree: true });
  return {
    sync(layout) {
      ensure();
      if (!layout) return;
      for (const button of root.querySelectorAll<HTMLButtonElement>('[data-kblayout]')) {
        const active = button.dataset.kblayout === layout;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
      }
      for (const finish of root.querySelectorAll<HTMLElement>('[data-mac-finish]')) {
        finish.classList.toggle('hidden', layout !== 'macbook');
      }
      if (layout === 'alice') {
        const summary = root.getElementById('sys-sum-input');
        if (summary) {
          const rest = (summary.textContent ?? '').split(' · ').slice(1).join(' · ');
          const text = rest ? `${aliceLayoutLabel()} · ${rest}` : aliceLayoutLabel();
          if (summary.textContent !== text) summary.textContent = text;
        }
      }
    },
    dispose() {
      observer?.disconnect();
    },
  };
}
