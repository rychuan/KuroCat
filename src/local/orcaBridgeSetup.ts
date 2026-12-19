import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { orcaBridgeLabel } from './strings';

/** Copies the `orca plugin dev load` commands for the bridge KuroCat materialized in app data. */
export async function copyOrcaBridgeSetup(): Promise<void> {
  const hint = document.getElementById('orca-copy-hint');
  try {
    const setup = await invoke<string>('get_orca_bridge_setup');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(setup);
    } else {
      const ta = document.createElement('textarea');
      ta.value = setup;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    if (hint) {
      hint.textContent = t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = orcaBridgeLabel();
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Orca bridge setup:', err);
  }
}
