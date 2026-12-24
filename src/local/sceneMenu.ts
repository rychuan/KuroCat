import { attachAngerPlateMenu, type AngerPlateMenuHandle, type AngerPlateMenuHost, type AngerPlateMenuSettings } from './angerPlateMenu.ts';
import { attachAliceLayoutMenu } from './aliceLayoutMenu.ts';
import { broadcastOrbitReset } from './orbitSync.ts';
import { orbitControlsHint, orbitResetViewLabel } from './strings.ts';

export interface OrbitResetMenuHandle {
  sync(): void;
}

export function attachOrbitResetMenu(
  reset: () => void | Promise<void> = broadcastOrbitReset,
): OrbitResetMenuHandle {
  const anchor = document.getElementById('render-mode-row');
  if (!anchor || document.getElementById('orbit-control')) return { sync(): void {} };
  const row = document.createElement('div');
  row.id = 'orbit-control';
  row.className = 'setting-row';
  const button = document.createElement('button');
  button.id = 'orbit-reset-view';
  button.className = 'orbit-reset-button';
  button.type = 'button';
  button.addEventListener('click', () => {
    void reset();
  });
  row.appendChild(button);
  anchor.parentNode?.insertBefore(row, anchor.nextSibling);

  const sync = (): void => {
    button.textContent = orbitResetViewLabel();
    button.title = orbitControlsHint();
    button.setAttribute('aria-label', orbitResetViewLabel());
  };
  sync();
  return { sync };
}

export function attachSceneMenu<S extends AngerPlateMenuSettings & { keyboardLayout?: string }>(
  host: AngerPlateMenuHost<S>,
): AngerPlateMenuHandle {
  const angerPlate = attachAngerPlateMenu(host);
  const orbit = attachOrbitResetMenu();
  const alice = attachAliceLayoutMenu();
  return {
    sync(): void {
      angerPlate.sync();
      orbit.sync();
      alice.sync(host.getSettings().keyboardLayout);
    },
  };
}
