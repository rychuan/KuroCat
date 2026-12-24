import type { KeyboardOrientation } from '../tailKeyTypes';
import type { AliceAssetLease } from './aliceAssets';
import type { AliceBoard } from './aliceBoard';

let assetsModule: typeof import('./aliceAssets') | null = null;
let boardModule: typeof import('./aliceBoard') | null = null;
let preparing: Promise<void> | null = null;

export function prepareAliceRuntime(): Promise<void> {
  if (assetsModule && boardModule) return Promise.resolve();
  if (!preparing) {
    preparing = Promise.all([import('./aliceAssets'), import('./aliceBoard')])
      .then(([assets, board]) => {
        assetsModule = assets;
        boardModule = board;
      })
      .finally(() => {
        preparing = null;
      });
  }
  return preparing;
}

export function retainAliceAssets(): AliceAssetLease | null {
  return assetsModule?.retainAliceAssets() ?? null;
}

export function loadAliceAssets(): Promise<AliceAssetLease> {
  if (assetsModule) return assetsModule.loadAliceAssets();
  return prepareAliceRuntime().then(() => assetsModule!.loadAliceAssets());
}

export function createAliceBoard(lease: AliceAssetLease, orientation: KeyboardOrientation): AliceBoard {
  if (!boardModule) throw new Error('Alice runtime is not ready');
  return boardModule.createAliceBoard(lease, orientation);
}
