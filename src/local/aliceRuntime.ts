import type { KeyboardOrientation } from '../tailKeyTypes';
import type { AliceAssetLease } from './aliceAssets';
import type { AliceBoard } from './aliceBoard';

let assetsModule: typeof import('./aliceAssets') | null = null;
let boardModule: typeof import('./aliceBoard') | null = null;
let preparing: Promise<void> | null = null;

export function prepareAliceRuntime(): Promise<void> {
  if (assetsModule && boardModule) return Promise.resolve();
  return (preparing ??= Promise.all([import('./aliceAssets'), import('./aliceBoard')])
    .then(([a, b]) => { assetsModule = a; boardModule = b; })
    .finally(() => { preparing = null; }));
}
export const retainAliceAssets = (): AliceAssetLease | null => assetsModule?.retainAliceAssets() ?? null;
export const loadAliceAssets = (): Promise<AliceAssetLease> => assetsModule ? assetsModule.loadAliceAssets() : prepareAliceRuntime().then(() => assetsModule!.loadAliceAssets());
export function createAliceBoard(lease: AliceAssetLease, orientation: KeyboardOrientation): AliceBoard {
  if (!boardModule) throw new Error('Alice runtime is not ready');
  return boardModule.createAliceBoard(lease, orientation);
}
