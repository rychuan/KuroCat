import { aliceLayoutLabel } from './strings.ts';

export interface AliceLayoutMenuHandle { sync(layout?: string): void; dispose(): void }

export function ensureAliceLayoutButtons(root: ParentNode = document): void {
  for (const c of root.querySelectorAll<HTMLElement>('.seg-control.seg-4, .kb-pills.kb-pills-4')) {
    if (!c.querySelector('[data-kblayout="65"]')) continue;
    let btn = c.querySelector<HTMLButtonElement>('[data-kblayout="alice"]');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button'; btn.dataset.kblayout = 'alice';
      btn.className = c.classList.contains('kb-pills') ? 'kb-pill' : 'seg-btn';
      c.appendChild(btn);
    }
    const label = aliceLayoutLabel();
    if (btn.textContent !== label) btn.textContent = label;
    c.style.gridTemplateColumns = 'repeat(5, minmax(0, 1fr))';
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
      for (const b of root.querySelectorAll<HTMLButtonElement>('[data-kblayout]')) {
        const active = b.dataset.kblayout === layout;
        b.classList.toggle('active', active); b.setAttribute('aria-pressed', String(active));
      }
      for (const f of root.querySelectorAll<HTMLElement>('[data-mac-finish]')) f.classList.toggle('hidden', layout !== 'macbook');
      const summary = layout === 'alice' ? root.getElementById('sys-sum-input') : null;
      if (summary) {
        const rest = (summary.textContent ?? '').split(' · ').slice(1).join(' · ');
        const text = rest ? `${aliceLayoutLabel()} · ${rest}` : aliceLayoutLabel();
        if (summary.textContent !== text) summary.textContent = text;
      }
    },
    dispose() { observer?.disconnect(); },
  };
}
