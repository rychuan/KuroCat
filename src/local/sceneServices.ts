import { attachAngerPlateSettings, type AngerPlateSettingsHandle } from './angerPlateWiring.ts';
import { attachAliceLayoutMenu } from './aliceLayoutMenu.ts';
import { attachOrbitControls, type OrbitControlsOptions } from './orbitControls.ts';
import { createOrbitDeltaSync, sendOrbitDelta } from './orbitSync.ts';

export interface SceneServicesOptions {
  desktop?: Omit<OrbitControlsOptions, 'sync'>;
}

export async function attachSceneServices(options: SceneServicesOptions = {}): Promise<AngerPlateSettingsHandle> {
  const angerPlate = await attachAngerPlateSettings();
  const aliceMenu = attachAliceLayoutMenu();
  if (!options.desktop) {
    return {
      dispose(): void {
        aliceMenu.dispose();
        angerPlate.dispose();
      },
    };
  }

  const sync = createOrbitDeltaSync((dAzDeg, dElDeg) => {
    void sendOrbitDelta(dAzDeg, dElDeg);
  });
  const controls = attachOrbitControls({ ...options.desktop, sync });
  return {
    dispose(): void {
      aliceMenu.dispose();
      controls.dispose();
      sync.dispose();
      angerPlate.dispose();
    },
  };
}
