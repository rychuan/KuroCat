import * as THREE from 'three';
import { loadGlbModel } from '../glbCharacter3d';
import caseUrl from '../assets/alice/case.glb?url';
import badgesUrl from '../assets/alice/badges.glb?url';
import { ALICE_KEY_DEFS, ALICE_MODEL_IDS, ALICE_TEXTURE_BY_ID } from './aliceLayoutData';

const keycapUrls = import.meta.glob<string>('../assets/alice/keycaps/*.glb', {
  eager: true,
  import: 'default',
  query: '?url',
});
const textureUrls = import.meta.glob<string>('../assets/alice/textures/*.png', {
  eager: true,
  import: 'default',
  query: '?url',
});

export const ALICE_ASSET_TIMEOUT_MS = 5000;
export const ALICE_LEGEND_TEXTURE_SCALE = 0.25;

export interface AliceAssets {
  caseModel: THREE.Object3D;
  badgesModel: THREE.Object3D;
  keycapModels: Map<string, THREE.Object3D>;
  textures: Map<string, THREE.Texture>;
}

export interface AliceAssetLease {
  assets: AliceAssets;
  release(): void;
}

export interface AliceAssetProvider {
  retain(): AliceAssetLease | null;
  load(): Promise<AliceAssetLease>;
}

export interface AliceAssetStoreOptions {
  timeoutMs?: number;
  loadGlb?: (url: string) => Promise<THREE.Object3D>;
  loadTexture?: (url: string) => Promise<THREE.Texture>;
}

async function defaultGlb(url: string): Promise<THREE.Object3D> {
  const { gltf } = await loadGlbModel(url, { materialTuning: false });
  return gltf.scene;
}

function configureLegendTexture(texture: THREE.Texture, rawId: string): THREE.Texture {
  const item = ALICE_TEXTURE_BY_ID.get(rawId);
  if (!item) throw new Error(`Missing Alice UV data for ${rawId}`);
  const source = texture.image as { width?: number; height?: number; close?: () => void } | undefined;
  if (source?.width && source.height && typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.width * ALICE_LEGEND_TEXTURE_SCALE));
    canvas.height = Math.max(1, Math.round(source.height * ALICE_LEGEND_TEXTURE_SCALE));
    const context = canvas.getContext('2d');
    if (context) {
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(source as CanvasImageSource, 0, 0, canvas.width, canvas.height);
      texture.image = canvas;
      source.close?.();
    }
  }
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.repeat.fromArray(item.uv.repeat);
  texture.offset.fromArray(item.uv.offset);
  texture.center.set(0, 0);
  texture.rotation = item.uv.rotation;
  texture.flipY = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function disposeObject(root: THREE.Object3D, disposed: Set<unknown>): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry && !disposed.has(mesh.geometry)) {
      disposed.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      if (disposed.has(material)) continue;
      disposed.add(material);
      for (const value of Object.values(material)) {
        if ((value as THREE.Texture)?.isTexture && !disposed.has(value)) {
          disposed.add(value);
          (value as THREE.Texture).dispose();
        }
      }
      material.dispose();
    }
  });
}

export function disposeAliceAssets(assets: AliceAssets): void {
  const disposed = new Set<unknown>();
  disposeObject(assets.caseModel, disposed);
  disposeObject(assets.badgesModel, disposed);
  for (const model of assets.keycapModels.values()) disposeObject(model, disposed);
  for (const texture of assets.textures.values()) {
    if (!disposed.has(texture)) {
      disposed.add(texture);
      texture.dispose();
    }
  }
}

function disposeLoadedValue(value: THREE.Object3D | THREE.Texture): void {
  if ((value as THREE.Texture).isTexture) (value as THREE.Texture).dispose();
  else disposeObject(value as THREE.Object3D, new Set());
}

export class AliceAssetStore implements AliceAssetProvider {
  private assets: AliceAssets | null = null;
  private pending: Promise<AliceAssets> | null = null;
  private refs = 0;
  private readonly timeoutMs: number;
  private readonly loadGlb: (url: string) => Promise<THREE.Object3D>;
  private readonly loadTexture: (url: string) => Promise<THREE.Texture>;

  constructor(options: AliceAssetStoreOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? ALICE_ASSET_TIMEOUT_MS;
    this.loadGlb = options.loadGlb ?? defaultGlb;
    this.loadTexture = options.loadTexture ?? ((url) => new THREE.TextureLoader().loadAsync(url));
  }

  retain(): AliceAssetLease | null {
    return this.assets ? this.lease(this.assets) : null;
  }

  load(): Promise<AliceAssetLease> {
    if (this.assets) return Promise.resolve(this.lease(this.assets));
    const pending = this.pending ?? this.start();
    return pending.then((assets) => this.lease(assets));
  }

  private lease(assets: AliceAssets): AliceAssetLease {
    this.refs += 1;
    let released = false;
    return {
      assets,
      release: () => {
        if (released) return;
        released = true;
        this.refs -= 1;
        if (this.refs === 0 && this.assets === assets) {
          this.assets = null;
          disposeAliceAssets(assets);
        }
      },
    };
  }

  private start(): Promise<AliceAssets> {
    let expired = false;
    const raw = this.loadAll();
    void raw.then((assets) => {
      if (expired) disposeAliceAssets(assets);
    }, () => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        reject(new Error(`Alice assets timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });
    const pending: Promise<AliceAssets> = Promise.race([raw, timeout])
      .then((assets) => {
        this.assets = assets;
        return assets;
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
        if (this.pending === pending) this.pending = null;
      });
    this.pending = pending;
    return pending;
  }

  private async loadAll(): Promise<AliceAssets> {
    for (const id of ALICE_MODEL_IDS) {
      if (!keycapUrls[`../assets/alice/keycaps/${id}.glb`]) throw new Error(`Missing Alice keycap ${id}`);
    }
    for (const key of ALICE_KEY_DEFS) {
      if (!textureUrls[`../assets/alice/textures/${key.rawId}.png`]) throw new Error(`Missing Alice texture ${key.rawId}`);
    }
    const modelTasks = ALICE_MODEL_IDS.map((id) => this.loadGlb(keycapUrls[`../assets/alice/keycaps/${id}.glb`]));
    const textureTasks = ALICE_KEY_DEFS.map((key) =>
      this.loadTexture(textureUrls[`../assets/alice/textures/${key.rawId}.png`])
        .then((texture) => configureLegendTexture(texture, key.rawId)),
    );
    const tasks: Promise<THREE.Object3D | THREE.Texture>[] = [
      this.loadGlb(caseUrl),
      this.loadGlb(badgesUrl),
      ...modelTasks,
      ...textureTasks,
    ];
    const settled = await Promise.allSettled(tasks);
    const failed = settled.find((result) => result.status === 'rejected');
    if (failed) {
      for (const result of settled) {
        if (result.status === 'fulfilled') disposeLoadedValue(result.value);
      }
      throw failed.reason;
    }
    const values = settled.map((result) => (result as PromiseFulfilledResult<THREE.Object3D | THREE.Texture>).value);
    const modelOffset = 2;
    const textureOffset = modelOffset + ALICE_MODEL_IDS.length;
    return {
      caseModel: values[0] as THREE.Object3D,
      badgesModel: values[1] as THREE.Object3D,
      keycapModels: new Map(ALICE_MODEL_IDS.map((id, index) => [id, values[modelOffset + index] as THREE.Object3D])),
      textures: new Map(ALICE_KEY_DEFS.map((key, index) => [key.rawId, values[textureOffset + index] as THREE.Texture])),
    };
  }
}

const sharedStore = new AliceAssetStore();
let provider: AliceAssetProvider = sharedStore;

export function retainAliceAssets(): AliceAssetLease | null {
  return provider.retain();
}

export function loadAliceAssets(): Promise<AliceAssetLease> {
  return provider.load();
}

export function setAliceAssetProviderForTests(next: AliceAssetProvider | null): void {
  provider = next ?? sharedStore;
}
