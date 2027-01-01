import * as THREE from 'three';
import { loadGlbModel } from '../glbCharacter3d';
import caseUrl from '../assets/alice/case.glb?url';
import badgesUrl from '../assets/alice/badges.glb?url';
import { ALICE_KEY_DEFS, ALICE_MODEL_IDS, ALICE_TEXTURE_BY_ID } from './aliceLayoutData';

const keycapUrls = import.meta.glob<string>('../assets/alice/keycaps/*.glb', { eager: true, import: 'default', query: '?url' });
const textureUrls = import.meta.glob<string>('../assets/alice/textures/*.png', { eager: true, import: 'default', query: '?url' });

export const ALICE_ASSET_TIMEOUT_MS = 8000;
export const ALICE_LEGEND_TEXTURE_SCALE = 0.25;
export const ALICE_LEGEND_ATLAS_WIDTH = 2048;
export const ALICE_LEGEND_ATLAS_HEIGHT = 1024;
const GUTTER = 4;

export interface AliceLegendAtlas {
  texture: THREE.CanvasTexture; rects: Map<string, { x: number; y: number; width: number; height: number }>;
  transforms: Map<string, [number, number, number, number]>; bytesWithMipmaps: number;
}
export interface AliceAssets {
  caseModel: THREE.Object3D; badgesModel: THREE.Object3D; keycapModels: Map<string, THREE.Object3D>;
  textures: Map<string, THREE.Texture>; legendAtlas: AliceLegendAtlas;
}
export interface AliceAssetLease { assets: AliceAssets; release(): void }
export interface AliceAssetProvider { retain(): AliceAssetLease | null; load(): Promise<AliceAssetLease> }
export interface AliceAssetStoreOptions { timeoutMs?: number; loadGlb?: (url: string) => Promise<THREE.Object3D>; loadTexture?: (url: string) => Promise<THREE.Texture> }

const defaultGlb = async (url: string): Promise<THREE.Object3D> => (await loadGlbModel(url, { materialTuning: false })).gltf.scene;

function configureLegendTexture(texture: THREE.Texture, rawId: string): THREE.Texture {
  const item = ALICE_TEXTURE_BY_ID.get(rawId);
  if (!item) throw new Error(`Missing Alice UV data for ${rawId}`);
  const src = texture.image as { width?: number; height?: number; close?: () => void } | undefined;
  if (src?.width && src.height && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * ALICE_LEGEND_TEXTURE_SCALE));
    c.height = Math.max(1, Math.round(src.height * ALICE_LEGEND_TEXTURE_SCALE));
    const ctx = c.getContext('2d');
    if (ctx) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src as CanvasImageSource, 0, 0, c.width, c.height); texture.image = c; src.close?.(); }
  }
  texture.colorSpace = THREE.SRGBColorSpace; texture.repeat.fromArray(item.uv.repeat); texture.offset.fromArray(item.uv.offset);
  texture.center.set(0, 0); texture.rotation = item.uv.rotation; texture.flipY = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter; texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true; texture.anisotropy = 8; texture.needsUpdate = true;
  return texture;
}

export function createAliceLegendAtlas(textures: Map<string, THREE.Texture>): AliceLegendAtlas {
  const canvas = document.createElement('canvas');
  canvas.width = ALICE_LEGEND_ATLAS_WIDTH; canvas.height = ALICE_LEGEND_ATLAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Cannot create the Alice legend atlas');
  const transforms = new Map<string, [number, number, number, number]>(), rects = new Map<string, { x: number; y: number; width: number; height: number }>();
  let cx = 0, cy = 0, rowH = 0;
  for (const key of ALICE_KEY_DEFS) {
    const tex = textures.get(key.rawId), item = ALICE_TEXTURE_BY_ID.get(key.rawId);
    const src = tex?.image as (CanvasImageSource & { width: number; height: number }) | undefined;
    if (!tex || !item || !src?.width || !src.height) throw new Error(`Missing Alice atlas image for ${key.rawId}`);
    if (item.uv.rotation !== 0) throw new Error(`Rotated Alice legend requires an atlas transform: ${key.rawId}`);
    const w = src.width, h = src.height, ow = w + GUTTER * 2, oh = h + GUTTER * 2;
    if (cx + ow > canvas.width) { cx = 0; cy += rowH; rowH = 0; }
    if (cy + oh > canvas.height) throw new Error('Alice legend atlas overflow');
    const x = cx + GUTTER, y = cy + GUTTER;
    for (const [sx, sy, sw, sh, dx, dy, dw, dh] of [
      [0, 0, w, h, x, y, w, h], [0, 0, 1, h, x - GUTTER, y, GUTTER, h], [w - 1, 0, 1, h, x + w, y, GUTTER, h],
      [0, 0, w, 1, x, y - GUTTER, w, GUTTER], [0, h - 1, w, 1, x, y + h, w, GUTTER],
      [0, 0, 1, 1, x - GUTTER, y - GUTTER, GUTTER, GUTTER], [w - 1, 0, 1, 1, x + w, y - GUTTER, GUTTER, GUTTER],
      [0, h - 1, 1, 1, x - GUTTER, y + h, GUTTER, GUTTER], [w - 1, h - 1, 1, 1, x + w, y + h, GUTTER, GUTTER],
    ] as const) ctx.drawImage(src, sx, sy, sw, sh, dx, dy, dw, dh);
    const scaleX = w / canvas.width, scaleY = h / canvas.height;
    rects.set(key.rawId, { x, y, width: w, height: h });
    transforms.set(key.rawId, [scaleX * item.uv.repeat[0], scaleY * item.uv.repeat[1], x / canvas.width + scaleX * item.uv.offset[0], 1 - (y + h) / canvas.height + scaleY * item.uv.offset[1]]);
    cx += ow; rowH = Math.max(rowH, oh);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'alice-legend-atlas'; texture.colorSpace = THREE.SRGBColorSpace; texture.flipY = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter; texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true; texture.anisotropy = 8; texture.needsUpdate = true;
  return { texture, rects, transforms, bytesWithMipmaps: canvas.width * canvas.height * 4 * 4 / 3 };
}

function disposeObject(root: THREE.Object3D, disposed: Set<unknown>): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && !disposed.has(mesh.geometry)) { disposed.add(mesh.geometry); mesh.geometry.dispose(); }
    for (const m of Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []) {
      if (disposed.has(m)) continue;
      disposed.add(m);
      for (const v of Object.values(m)) if ((v as THREE.Texture)?.isTexture && !disposed.has(v)) { disposed.add(v); (v as THREE.Texture).dispose(); }
      m.dispose();
    }
  });
}

export function disposeAliceAssets(assets: AliceAssets): void {
  const disposed = new Set<unknown>();
  disposeObject(assets.caseModel, disposed); disposeObject(assets.badgesModel, disposed);
  for (const m of assets.keycapModels.values()) disposeObject(m, disposed);
  for (const t of assets.textures.values()) if (!disposed.has(t)) { disposed.add(t); t.dispose(); }
  if (!disposed.has(assets.legendAtlas.texture)) assets.legendAtlas.texture.dispose();
}

export class AliceAssetStore implements AliceAssetProvider {
  private assets: AliceAssets | null = null; private pending: Promise<AliceAssets> | null = null; private refs = 0;
  private readonly timeoutMs: number;
  private readonly loadGlb: (url: string) => Promise<THREE.Object3D>;
  private readonly loadTexture: (url: string) => Promise<THREE.Texture>;

  constructor(options: AliceAssetStoreOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? ALICE_ASSET_TIMEOUT_MS;
    this.loadGlb = options.loadGlb ?? defaultGlb;
    this.loadTexture = options.loadTexture ?? ((url) => new THREE.TextureLoader().loadAsync(url));
  }

  retain(): AliceAssetLease | null { return this.assets ? this.lease(this.assets) : null; }
  load(): Promise<AliceAssetLease> { return (this.assets ? Promise.resolve(this.assets) : (this.pending ?? this.start())).then((a) => this.lease(a)); }

  private lease(assets: AliceAssets): AliceAssetLease {
    this.refs += 1; let released = false;
    return { assets, release: () => { if (!released && (released = true, --this.refs === 0 && this.assets === assets)) { this.assets = null; disposeAliceAssets(assets); } } };
  }

  private start(): Promise<AliceAssets> {
    let expired = false, timer: ReturnType<typeof setTimeout> | undefined;
    const raw = this.loadAll();
    void raw.then((a) => { if (expired) disposeAliceAssets(a); }, () => {});
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { expired = true; reject(new Error(`Alice assets timed out after ${this.timeoutMs} ms`)); }, this.timeoutMs); });
    const pending: Promise<AliceAssets> = Promise.race([raw, timeout])
      .then((a) => (this.assets = a))
      .finally(() => { if (timer) clearTimeout(timer); if (this.pending === pending) this.pending = null; });
    return (this.pending = pending);
  }

  private async loadAll(): Promise<AliceAssets> {
    for (const id of ALICE_MODEL_IDS) if (!keycapUrls[`../assets/alice/keycaps/${id}.glb`]) throw new Error(`Missing Alice keycap ${id}`);
    for (const key of ALICE_KEY_DEFS) if (!textureUrls[`../assets/alice/textures/${key.rawId}.png`]) throw new Error(`Missing Alice texture ${key.rawId}`);
    const settled = await Promise.allSettled<THREE.Object3D | THREE.Texture>([
      this.loadGlb(caseUrl), this.loadGlb(badgesUrl),
      ...ALICE_MODEL_IDS.map((id) => this.loadGlb(keycapUrls[`../assets/alice/keycaps/${id}.glb`])),
      ...ALICE_KEY_DEFS.map((k) => this.loadTexture(textureUrls[`../assets/alice/textures/${k.rawId}.png`]).then((t) => configureLegendTexture(t, k.rawId))),
    ]);
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) {
      for (const r of settled) if (r.status === 'fulfilled') (r.value as THREE.Texture).isTexture ? (r.value as THREE.Texture).dispose() : disposeObject(r.value as THREE.Object3D, new Set());
      throw failed.reason;
    }
    const vals = settled.map((r) => (r as PromiseFulfilledResult<THREE.Object3D | THREE.Texture>).value);
    const texOff = 2 + ALICE_MODEL_IDS.length;
    const textures = new Map(ALICE_KEY_DEFS.map((k, i) => [k.rawId, vals[texOff + i] as THREE.Texture]));
    return {
      caseModel: vals[0] as THREE.Object3D, badgesModel: vals[1] as THREE.Object3D,
      keycapModels: new Map(ALICE_MODEL_IDS.map((id, i) => [id, vals[2 + i] as THREE.Object3D])),
      textures, legendAtlas: createAliceLegendAtlas(textures),
    };
  }
}

const sharedStore = new AliceAssetStore();
let provider: AliceAssetProvider = sharedStore;
export const retainAliceAssets = (): AliceAssetLease | null => provider.retain();
export const loadAliceAssets = (): Promise<AliceAssetLease> => provider.load();
export const setAliceAssetProviderForTests = (next: AliceAssetProvider | null): void => { provider = next ?? sharedStore; };
