import { normalizeKeyboardStyle, type KeyboardStyle } from './keyboardStyle.ts';
import { keyboardStyleLabel } from './strings.ts';

export interface KeyboardStyleMenuHost {
  getSettings(): { keyboardStyle?: unknown };
  applySettingsPatch(patch: { keyboardStyle?: KeyboardStyle }): void;
}

export interface KeyboardStyleMenuHandle {
  sync(): void;
}

export function attachKeyboardStyleMenu(host: KeyboardStyleMenuHost): KeyboardStyleMenuHandle {
  const layoutControl = document.querySelector('[data-kblayout]')?.closest('.seg-control');
  if (!layoutControl || document.getElementById('keyboard-style-control')) return { sync(): void {} };
  const row = document.createElement('div');
  row.id = 'keyboard-style-control';
  row.className = 'setting-row';
  const label = document.createElement('span');
  label.className = 'setting-label';
  const group = document.createElement('div');
  group.className = 'seg-control seg-2';
  const buttons = (['default', 'carnival'] as const).map((style) => {
    const button = document.createElement('button');
    button.className = 'seg-btn';
    button.type = 'button';
    button.dataset.keyboardStyle = style;
    button.addEventListener('click', () => host.applySettingsPatch({ keyboardStyle: style }));
    group.appendChild(button);
    return button;
  });
  row.append(label, group);
  layoutControl.parentNode?.insertBefore(row, layoutControl.nextSibling);

  const sync = (): void => {
    const selected = normalizeKeyboardStyle(host.getSettings().keyboardStyle);
    label.textContent = keyboardStyleLabel('title');
    for (const button of buttons) {
      const style = button.dataset.keyboardStyle as KeyboardStyle;
      button.textContent = keyboardStyleLabel(style);
      const active = style === selected;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  };
  sync();
  return { sync };
}
