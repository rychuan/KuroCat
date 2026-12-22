import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { currentOrcaBridgeMenuStatus, type OrcaBridgeStatus } from './orcaBridgeMenu';
import { orcaBridgeMenuCopy } from './strings';

const ORCA_BRIDGE_CHECK_COMMANDS = [
  '# Orca 连接状态检查',
  'orca plugin list --json',
  'orca plugin dev request local.kurocat-bridge status --json',
].join('\n');

export function orcaBridgeCopyText(
  status: Pick<OrcaBridgeStatus, 'availability'> | null,
  installCommands: string,
): string {
  return status && (status.availability === 'error' || status.availability === 'cli_missing')
    ? ORCA_BRIDGE_CHECK_COMMANDS
    : installCommands;
}

/** Copies the bridge setup, or read-only checks when availability cannot be established. */
export async function copyOrcaBridgeSetup(): Promise<void> {
  const hint = document.getElementById('orca-copy-hint');
  const copy = orcaBridgeMenuCopy();
  const status = currentOrcaBridgeMenuStatus();
  const checking = orcaBridgeCopyText(status, '') === ORCA_BRIDGE_CHECK_COMMANDS;
  try {
    const setup = checking
      ? ORCA_BRIDGE_CHECK_COMMANDS
      : await invoke<string>('get_orca_bridge_setup');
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
      hint.textContent = checking ? copy.copiedCheck : t('menu.copied_hint');
      hint.classList.add('copied');
      setTimeout(() => {
        hint.textContent = copy.copyButton;
        hint.classList.remove('copied');
      }, 1800);
    }
  } catch (err) {
    console.error('Failed to copy Orca bridge setup:', err);
  }
}
