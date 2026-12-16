/**
 * Round 114: Keycraft Alice-68 as the 5th 3D keyboard layout.
 *
 * Only created when `settings.keyboardLayout === 'alice'`. Keycaps are unlit InstancedMesh per GLB model,
 * preserving each placement's fill without depending on the cat scene's lighting. The full stone-wash silver
 * chassis lives **outside** `boardGroup` so it never enters the plate projection. Legend SVG files
 * are rasterized once into a shared CanvasTexture atlas and drawn as top-face decals (the low-poly
 * keycap UVs cannot be calibrated reliably); a failed legend is recorded, never replaced with a
 * colour block.
 */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import manifestJson from '../assets/keycraft/manifest.json';
import { ALICE_KEYS } from './keycraftKeys';
import { createKeycraftChassis } from './keycraftChassis';
import {
  ALICE_VK,
  KEYCRAFT_UNIT,
  atlasCellUv,
  keycraftDecalSize,
  keycraftLayoutCenter,
  keycraftPlacementLocal,
  type KeycraftManifest,
  type KeycraftPlacement,
} from './keycraftLayout';

const manifest = manifestJson as unknown as KeycraftManifest;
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
const ATLAS_COLS = 8;
const ATLAS_CELL = 128;

export interface KeycraftHit {
  id: string;
  vk: number;
}

export interface KeycraftEntry {
  spec: (typeof ALICE_KEYS)[number];
  x: number;
  z: number;
  scaleX: number;
  scaleZ: number;
  depth: number;
}

export interface KeycraftMissingLegend {
  id: string;
  key: string;
  reason: string;
}

const urlFor = (table: Record<string, string>, file: string): string | undefined => {
  const base = file.split('/').pop();
  if (!base) return undefined;
  for (const [key, url] of Object.entries(table)) if (key.endsWith(base)) return url;
  return undefined;
};

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

interface MeshPart {
  mesh: THREE.InstancedMesh;
  placements: KeycraftPlacement[];
}

export class KeycraftKeyboard {
  public readonly group: THREE.Group;
  public readonly chassis: THREE.Group;
  public readonly entries: KeycraftEntry[];
  public readonly boardWidth: number;
  public readonly missingLegends: KeycraftMissingLegend[] = [];
  public readonly centerX: number;
  public readonly centerY: number;
  private readonly parts: MeshPart[] = [];
  private readonly decals: Array<{ mesh: THREE.Mesh; id: string }> = [];
  private readonly atlasTexture: THREE.CanvasTexture | null;
  private readonly atlasMaterial: THREE.MeshBasicMaterial | null;
  private readonly raycaster = new THREE.Raycaster();

  public constructor(
    group: THREE.Group,
    chassis: THREE.Group,
    parts: MeshPart[],
    decals: Array<{ mesh: THREE.Mesh; id: string }>,
    entries: KeycraftEntry[],
    atlasTexture: THREE.CanvasTexture | null,
    atlasMaterial: THREE.MeshBasicMaterial | null,
    centerX: number,
    centerY: number,
    boardWidth: number,
  ) {
    this.group = group;
    this.chassis = chassis;
    this.parts = parts;
    this.decals = decals;
    this.entries = entries;
    this.atlasTexture = atlasTexture;
    this.atlasMaterial = atlasMaterial;
    this.centerX = centerX;
    this.centerY = centerY;
    this.boardWidth = boardWidth;
  }

  public hitTestAt(
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    canvas: HTMLCanvasElement,
  ): KeycraftHit | null {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
    this.raycaster.far = 100;
    const hits = this.raycaster.intersectObjects(this.parts.map((p) => p.mesh), false);
    for (const hit of hits) {
      const part = this.parts.find((p) => p.mesh === hit.object);
      if (!part || typeof hit.instanceId !== 'number') continue;
      const placement = part.placements[hit.instanceId];
      if (placement) {
        const vk = ALICE_VK[placement.key];
        if (typeof vk === 'number') return { id: placement.id, vk };
      }
    }
    return null;
  }

  /** Press only the matching placement's instance (and its legend decal). */
  public setKeyDown(placementId: string, down: boolean): void {
    for (const part of this.parts) {
      const idx = part.placements.findIndex((p) => p.id === placementId);
      if (idx < 0) continue;
      const base = part.mesh.userData.baseMatrices as THREE.Matrix4[];
      const m = base[idx].clone();
      if (down) m.elements[13] -= 0.012;
      part.mesh.setMatrixAt(idx, m);
      part.mesh.instanceMatrix.needsUpdate = true;
      break;
    }
    for (const decal of this.decals) {
      if (decal.id !== placementId) continue;
      const base = decal.mesh.userData.baseY as number;
      decal.mesh.position.y = down ? base - 0.012 : base;
    }
  }

  public dispose(): void {
    this.group.removeFromParent();
    this.chassis.removeFromParent();
    for (const root of [this.group, this.chassis]) {
      root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose?.();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        const materials = Array.isArray(material) ? material : material ? [material] : [];
        for (const item of materials) {
          (item as THREE.MeshBasicMaterial).map?.dispose();
          item.dispose();
        }
      });
    }
    this.atlasMaterial?.dispose();
    this.atlasTexture?.dispose();
  }

}

export function applyKeycapVertexShade(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const shade = 0.8 + 0.2 * (normal ? Math.abs(normal.getY(i)) : 1);
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade;
    colors[i * 3 + 2] = shade;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function createKeycapMaterial(source: THREE.Material): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: source.side,
    toneMapped: false,
  });
}

function firstGeometry(scene: THREE.Object3D): { geometry: THREE.BufferGeometry; material: THREE.Material } {
  let found: { geometry: THREE.BufferGeometry; material: THREE.Material } | null = null;
  scene.updateMatrixWorld(true);
  scene.traverse((obj) => {
    if (found) return;
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    applyKeycapVertexShade(geometry);
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    found = { geometry, material };
  });
  if (!found) throw new Error('keycraft model has no mesh');
  return found;
}

async function buildLegendAtlas(
  placements: readonly KeycraftPlacement[],
  missing: KeycraftMissingLegend[],
): Promise<{
  texture: THREE.CanvasTexture;
  material: THREE.MeshBasicMaterial;
  uv: Map<string, { u0: number; v0: number; u1: number; v1: number }>;
} | null> {
  const used = placements.filter((p) => p.legend);
  const images = await Promise.all(
    used.map(async (p) => {
      const url = urlFor(LEGEND_URLS, p.legend!);
      if (!url) {
        missing.push({ id: p.id, key: p.key, reason: `missing legend url ${p.legend}` });
        return null;
      }
      const img = await loadImage(url);
      if (!img) missing.push({ id: p.id, key: p.key, reason: 'SVG decode failed' });
      return img;
    }),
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
    const pad = 8;
    const decalSize = keycraftDecalSize(p);
    const cellUv = atlasCellUv(cell, ATLAS_COLS, ATLAS_CELL, width, height, decalSize.width / decalSize.height, pad);
    const regionX = cellUv.u0 * width;
    const regionY = (1 - cellUv.v1) * height;
    const regionW = (cellUv.u1 - cellUv.u0) * width;
    const regionH = (cellUv.v1 - cellUv.v0) * height;
    const scale = Math.min(regionW / Math.max(1, img.width), regionH / Math.max(1, img.height));
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(
      img,
      regionX + (regionW - dw) / 2,
      regionY + (regionH - dh) / 2,
      dw,
      dh,
    );
    uv.set(p.id, cellUv);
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

export async function createKeycraftKeyboard(boardGroup: THREE.Object3D): Promise<KeycraftKeyboard> {
  const placements = manifest.placements;
  if (placements.length !== 68) throw new Error(`keycraft placements ${placements.length} != 68`);
  const center = keycraftLayoutCenter(placements);
  const missing: KeycraftMissingLegend[] = [];
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  await MeshoptDecoder.ready;
  const byModel = new Map<string, KeycraftPlacement[]>();
  for (const p of placements) {
    const list = byModel.get(p.model) ?? [];
    list.push(p);
    byModel.set(p.model, list);
  }
  const modelScenes = new Map<string, THREE.Object3D>();
  await Promise.all(
    [...byModel.keys()].map(async (file) => {
      const url = urlFor(MODEL_URLS, file);
      if (!url) throw new Error(`missing model url ${file}`);
      modelScenes.set(file, (await loader.loadAsync(url)).scene);
    }),
  );

  const group = new THREE.Group();
  group.name = 'keycraft-alice68';
  const parts: MeshPart[] = [];
  const entries: KeycraftEntry[] = [];
  const decals: Array<{ mesh: THREE.Mesh; id: string }> = [];
  const atlas = await buildLegendAtlas(placements, missing);
  const specById = new Map(ALICE_KEYS.map((spec) => [spec.id, spec]));
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const centerV = new THREE.Vector3();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scaleV = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();

  for (const [file, list] of byModel) {
    const scene = modelScenes.get(file);
    if (!scene) throw new Error(`model not loaded ${file}`);
    const { geometry, material } = firstGeometry(scene);
    box.setFromBufferAttribute(geometry.getAttribute('position') as THREE.BufferAttribute);
    box.getSize(size);
    const baseMat = createKeycapMaterial(material);
    const mesh = new THREE.InstancedMesh(geometry, baseMat, list.length);
    mesh.frustumCulled = false;
    mesh.userData.baseMatrices = [] as THREE.Matrix4[];
    (mesh.userData.baseMatrices as THREE.Matrix4[]) = [];
    list.forEach((p, i) => {
      const local = keycraftPlacementLocal(p, center.x, center.y);
      const sx = (p.w * KEYCRAFT_UNIT * 0.96) / Math.max(1e-6, size.x);
      const sz = (p.h * KEYCRAFT_UNIT * 0.96) / Math.max(1e-6, size.z);
      const sy = Math.min(sx, sz);
      box.getCenter(centerV);
      const cos = Math.cos(local.yaw);
      const sin = Math.sin(local.yaw);
      const offX = -centerV.x * sx;
      const offZ = -centerV.z * sz;
      position.set(
        local.x + offX * cos - offZ * sin,
        -box.min.y * sy,
        local.z + offX * sin + offZ * cos,
      );
      quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), local.yaw);
      scaleV.set(sx, sy, sz);
      matrix.compose(position, quaternion, scaleV);
      mesh.setMatrixAt(i, matrix);
      (mesh.userData.baseMatrices as THREE.Matrix4[])[i] = matrix.clone();
      mesh.setColorAt(i, color.set(p.fill));
      entries.push({
        spec: specById.get(p.id)!,
        x: local.x,
        z: local.z,
        scaleX: p.w * KEYCRAFT_UNIT,
        scaleZ: p.h * KEYCRAFT_UNIT,
        depth: (box.max.y - box.min.y) * sy,
      });
      if (atlas && p.legend) {
        const uv = atlas.uv.get(p.id);
        if (uv) {
          const decalSize = keycraftDecalSize(p);
          const plane = new THREE.PlaneGeometry(decalSize.width, decalSize.height);
          const attr = plane.getAttribute('uv') as THREE.BufferAttribute;
          attr.setXY(0, uv.u0, uv.v1);
          attr.setXY(1, uv.u1, uv.v1);
          attr.setXY(2, uv.u0, uv.v0);
          attr.setXY(3, uv.u1, uv.v0);
          attr.needsUpdate = true;
          const decal = new THREE.Mesh(plane, atlas.material);
          decal.rotation.x = -Math.PI / 2;
          decal.rotation.z = 0;
          decal.position.set(local.x, (box.max.y - box.min.y) * sy + 0.0015, local.z);
          const holder = new THREE.Group();
          holder.position.set(local.x, 0, local.z);
          holder.rotation.y = local.yaw;
          holder.add(decal);
          decal.position.set(0, (box.max.y - box.min.y) * sy + 0.0015, 0);
          decal.userData.baseY = decal.position.y;
          group.add(holder);
          decals.push({ mesh: decal, id: p.id });
        }
      }
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
    parts.push({ mesh, placements: list });
  }

  const boardWidth = center.width * KEYCRAFT_UNIT + 0.14;
  const chassis = await createKeycraftChassis(boardGroup, loader, boardWidth);

  const keyboard = new KeycraftKeyboard(
    group,
    chassis,
    parts,
    decals,
    entries,
    atlas?.texture ?? null,
    atlas?.material ?? null,
    center.x,
    center.y,
    boardWidth,
  );
  keyboard.missingLegends.push(...missing);
  boardGroup.add(group);
  return keyboard;
}
