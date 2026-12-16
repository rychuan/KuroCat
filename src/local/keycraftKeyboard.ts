/**
 * Round 113: the embedded Keycraft ADJ9C5 Alice-68 keyboard for the 3D cat.
 *
 * The 68 real placements come from `src/assets/keycraft/manifest.json` (never the 382 kit objects).
 * Each placement clones one of the 33 low-poly GLBs, recolours it from its `surface.fill.color`, and
 * gets a legend decal sampled from one shared SVG atlas — one texture and one material for all
 * legends, one model/material clone per key. If anything fails the caller keeps the procedural
 * keyboard; this module never throws into the frame loop.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import manifestJson from '../assets/keycraft/manifest.json';
import {
  ALICE_VK,
  KEYCRAFT_UNIT,
  aliceKeyId,
  atlasCellUv,
  keycraftLayoutCenter,
  keycraftPlacementLocal,
  type KeycraftManifest,
  type KeycraftPlacement,
} from './keycraftLayout';

const manifest = manifestJson as KeycraftManifest;

const MODEL_URLS = import.meta.glob<string>('../assets/keycraft/models/*.glb', {
  query: '?url',
  import: 'default',
  eager: true,
});
const LEGEND_URLS = import.meta.glob<string>('../assets/keycraft/legends/*.svg', {
  query: '?url',
  import: 'default',
  eager: true,
});

const urlFor = (table: Record<string, string>, file: string): string | undefined => {
  const base = file.split('/').pop();
  if (!base) return undefined;
  for (const [key, url] of Object.entries(table)) {
    if (key.endsWith(`/${base}`) || key.endsWith(base)) return url;
  }
  return undefined;
};

const ATLAS_COLS = 8;
const ATLAS_CELL = 128;

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

interface BuiltKey {
  placement: KeycraftPlacement;
  vk: number | null;
  keyId: string;
  root: THREE.Group;
  meshes: THREE.Mesh[];
}

export class KeycraftKeyboard {
  public readonly group: THREE.Group;
  private readonly keys: BuiltKey[] = [];
  private readonly hitMeshes: THREE.Mesh[] = [];
  private readonly atlasTexture: THREE.CanvasTexture | null;
  private readonly atlasMaterial: THREE.MeshBasicMaterial | null;
  private readonly raycaster = new THREE.Raycaster();

  public constructor(
    group: THREE.Group,
    keys: BuiltKey[],
    hitMeshes: THREE.Mesh[],
    atlasTexture: THREE.CanvasTexture | null,
    atlasMaterial: THREE.MeshBasicMaterial | null,
  ) {
    this.group = group;
    this.keys = keys;
    this.hitMeshes = hitMeshes;
    this.atlasTexture = atlasTexture;
    this.atlasMaterial = atlasMaterial;
  }

  public get keyCount(): number {
    return this.keys.length;
  }

  /** VK of the nearest keycap under the cursor, or null in a gap. Reuses one raycaster. */
  public hitTestAt(clientX: number, clientY: number, camera: THREE.Camera, canvas: HTMLCanvasElement): number | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
    this.raycaster.far = 100;
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    for (const hit of hits) {
      const vk = (hit.object.userData as { keycraftVk?: number }).keycraftVk;
      if (typeof vk === 'number') return vk;
    }
    return null;
  }

  /** Discrete press sink / release for the keycap (and its legend) with this engine key id. */
  public setKeyDown(keyId: string, down: boolean): void {
    for (const key of this.keys) {
      if (key.keyId !== keyId) continue;
      key.root.position.y = down ? -0.012 : 0;
    }
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry?.dispose?.();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material?.dispose?.();
    });
    this.atlasMaterial?.dispose();
    this.atlasTexture?.dispose();
  }
}

async function buildLegendAtlas(
  placements: readonly KeycraftPlacement[],
): Promise<{
  texture: THREE.CanvasTexture;
  material: THREE.MeshBasicMaterial;
  uv: Map<string, { u0: number; v0: number; u1: number; v1: number }>;
} | null> {
  const used = placements.filter((p) => p.legend && urlFor(LEGEND_URLS, p.legend));
  if (used.length === 0) return null;
  const images = await Promise.all(
    used.map(async (p) => loadImage(urlFor(LEGEND_URLS, p.legend!)!)),
  );
  const loaded = used.filter((_, i) => images[i]);
  if (loaded.length === 0) return null;
  const rows = Math.ceil(loaded.length / ATLAS_COLS);
  const width = ATLAS_COLS * ATLAS_CELL;
  const height = rows * ATLAS_CELL;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const uv = new Map<string, { u0: number; v0: number; u1: number; v1: number }>();
  let cell = 0;
  for (const p of loaded) {
    const img = images[used.indexOf(p)];
    if (!img) continue;
    const col = cell % ATLAS_COLS;
    const row = Math.floor(cell / ATLAS_COLS);
    const pad = 8;
    const box = ATLAS_CELL - pad * 2;
    const scale = Math.min(box / Math.max(1, img.width), box / Math.max(1, img.height));
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(
      img,
      col * ATLAS_CELL + (ATLAS_CELL - dw) / 2,
      row * ATLAS_CELL + (ATLAS_CELL - dh) / 2,
      dw,
      dh,
    );
    uv.set(p.id, atlasCellUv(cell, ATLAS_COLS, ATLAS_CELL, width, height));
    cell += 1;
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  return { texture, material, uv };
}

function cloneKeyMaterial(
  source: THREE.Material,
  placement: KeycraftPlacement,
): THREE.Material {
  const clone = source.clone();
  const mat = clone as THREE.MeshStandardMaterial;
  // The share's keycap GLBs carry a dark baked base-colour map that hides `surface.fill.color`;
  // drop it (keeping the normal map) so the Alice theme's own fill is what the owner sees.
  // The share's GLBs bake a dark base-colour map / vertex colours that hide `surface.fill.color`.
  // Drop every colour source except the normal map so the Alice theme fill is what renders.
  mat.map = null;
  mat.vertexColors = false;
  if (mat.aoMap) mat.aoMap = null;
  if (mat.emissiveMap) mat.emissiveMap = null;
  if (mat.emissive) mat.emissive.set(0x000000);
  if (mat.color) mat.color.set(placement.fill);
  mat.needsUpdate = true;
  if ('metalness' in mat) mat.metalness = placement.metalness;
  if ('roughness' in mat) mat.roughness = placement.roughness;
  if (mat.normalMap && mat.normalScale) mat.normalScale.setScalar(placement.normalScale);
  return clone;
}

export async function createKeycraftKeyboard(boardGroup: THREE.Object3D): Promise<KeycraftKeyboard | null> {
  const placements = manifest.placements;
  if (placements.length !== 68) throw new Error(`keycraft placements ${placements.length} != 68`);
  const center = keycraftLayoutCenter(placements);

  // Load only the models the 68 placements actually use (15 of the 33 embedded files).
  const loader = new GLTFLoader();
  const usedModels = [...new Set(placements.map((p) => p.model))];
  const loaded = new Map<string, THREE.Object3D>();
  await Promise.all(
    usedModels.map(async (file) => {
      const url = urlFor(MODEL_URLS, file);
      if (!url) throw new Error(`missing model url ${file}`);
      const gltf = await loader.loadAsync(url);
      loaded.set(file, gltf.scene);
    }),
  );

  const atlas = await buildLegendAtlas(placements);
  const group = new THREE.Group();
  group.name = 'keycraft-alice68';
  const keys: BuiltKey[] = [];
  const hitMeshes: THREE.Mesh[] = [];
  // A plain base plate so the floating low-poly keycaps read as one keyboard (the share has no case).
  const baseW = center.width * KEYCRAFT_UNIT + 0.12;
  const baseD = center.height * KEYCRAFT_UNIT + 0.12;
  const basePlate = new THREE.Mesh(
    new THREE.BoxGeometry(baseW, 0.06, baseD),
    new THREE.MeshStandardMaterial({ color: 0x17171d, roughness: 0.62, metalness: 0.15 }),
  );
  basePlate.position.y = -0.03;
  basePlate.name = 'keycraft-base';
  group.add(basePlate);
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const centerV = new THREE.Vector3();

  for (const p of placements) {
    const source = loaded.get(p.model);
    if (!source) throw new Error(`model not loaded ${p.model}`);
    const root = new THREE.Group();
    const local = keycraftPlacementLocal(p, center.x, center.y);
    root.position.set(local.x, 0, local.z);
    root.rotation.y = local.yaw;
    root.userData = { keycraftPlacementId: p.id, keycraftKeyId: aliceKeyId(p.key) };

    const model = source.clone(true);
    box.setFromObject(model);
    box.getSize(size);
    const desiredW = p.w * KEYCRAFT_UNIT * 0.96;
    const desiredD = p.h * KEYCRAFT_UNIT * 0.96;
    const sx = desiredW / Math.max(1e-6, size.x);
    const sz = desiredD / Math.max(1e-6, size.z);
    const sy = Math.min(sx, sz);
    model.scale.set(sx, sy, sz);
    box.setFromObject(model);
    box.getCenter(centerV);
    model.position.x -= centerV.x;
    model.position.z -= centerV.z;
    model.position.y -= box.min.y;

    const meshes: THREE.Mesh[] = [];
    model.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const material = mesh.material as THREE.Material | THREE.Material[];
      mesh.material = Array.isArray(material)
        ? material.map((m) => cloneKeyMaterial(m, p))
        : cloneKeyMaterial(material, p);
      mesh.userData = {
        ...(mesh.userData ?? {}),
        keycraftPlacementId: p.id,
        keycraftKeyId: aliceKeyId(p.key),
        keycraftVk: ALICE_VK[p.key] ?? null,
      };
      meshes.push(mesh);
      hitMeshes.push(mesh);
    });
    root.add(model);

    if (atlas && p.legend) {
      const uv = atlas.uv.get(p.id);
      if (uv) {
        const plane = new THREE.PlaneGeometry(p.w * KEYCRAFT_UNIT * 0.62, p.h * KEYCRAFT_UNIT * 0.42);
        const attr = plane.getAttribute('uv') as THREE.BufferAttribute;
        attr.setXY(0, uv.u0, uv.v1);
        attr.setXY(1, uv.u1, uv.v1);
        attr.setXY(2, uv.u0, uv.v0);
        attr.setXY(3, uv.u1, uv.v0);
        attr.needsUpdate = true;
        const decal = new THREE.Mesh(plane, atlas.material);
        decal.rotation.x = -Math.PI / 2;
        decal.position.y = box.max.y + 0.0015;
        decal.renderOrder = 2;
        root.add(decal);
      }
    }

    group.add(root);
    keys.push({
      placement: p,
      vk: ALICE_VK[p.key] ?? null,
      keyId: aliceKeyId(p.key),
      root,
      meshes,
    });
  }

  boardGroup.add(group);
  return new KeycraftKeyboard(group, keys, hitMeshes, atlas?.texture ?? null, atlas?.material ?? null);
}
