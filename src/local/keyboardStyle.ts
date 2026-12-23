import type * as THREE from 'three';
import type { KeyboardLayoutDef, KeySpec } from '../keyboardLayout.ts';

export type KeyboardStyle = 'default' | 'carnival';

export const CARNIVAL_COLORS = {
  alpha: '#B6ACDF',
  modifier: '#242030',
  accent: '#12B8BB',
  enter: '#F0CB16',
  case: '#BFC3C9',
} as const;

const NAVY_KEY_NAMES = new Set([
  'BACKSPACE', 'PGUP', 'PGDN', 'TAB', 'CAPSLOCK', 'DEL', 'LSHIFT', 'RSHIFT',
  'UP', 'LCTRL', 'RCTRL', 'LWIN', 'RWIN', 'LALT', 'RALT', 'LEFT', 'DOWN', 'RIGHT',
]);

const KEY_ID_TO_NAME: Record<string, string> = {
  esc: 'ESC', minus: 'MINUS', equal: 'EQUAL', bs: 'BACKSPACE', tab: 'TAB',
  lb: 'LBRACKET', rb: 'RBRACKET', bslash: 'BACKSLASH', caps: 'CAPSLOCK',
  semi: 'SEMICOLON', quote: 'QUOTE', enter: 'ENTER', lshift: 'LSHIFT', rshift: 'RSHIFT',
  comma: 'COMMA', dot: 'PERIOD', slash: 'SLASH', lctrl: 'LCTRL', rctrl: 'RCTRL',
  lwin: 'LWIN', rwin: 'RWIN', lalt: 'LALT', ralt: 'RALT', loption: 'LALT', roption: 'RALT',
  lcommand: 'LWIN', rcommand: 'RWIN', space: 'SPACE', pgup: 'PGUP', pgdn: 'PGDN',
  del: 'DEL', left: 'LEFT', down: 'DOWN', up: 'UP', right: 'RIGHT',
};

const EXTRA_NAVY_IDS = new Set([
  'fn', 'touchid', 'printscreen', 'scrolllock', 'pause', 'insert', 'home', 'end',
  'delete', 'numlock', 'np_num', 'np_lock',
]);

export function normalizeKeyboardStyle(raw: unknown): KeyboardStyle {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === 'carnival' ? 'carnival' : 'default';
}

export function carnivalColorForKeyName(rawName: string): string {
  const name = rawName.trim().toUpperCase().replace(/[\s-]+/g, '');
  if (name === 'ESC' || name === 'SPACE') return CARNIVAL_COLORS.accent;
  if (name === 'ENTER') return CARNIVAL_COLORS.enter;
  if (NAVY_KEY_NAMES.has(name) || /^F\d{1,2}$/.test(name) || name === 'FN' || name === 'TOUCHID') {
    return CARNIVAL_COLORS.modifier;
  }
  return CARNIVAL_COLORS.alpha;
}

export function carnivalColorForKey(spec: KeySpec): string {
  const id = spec.id.trim().toLowerCase();
  if (id === 'np_ent') return CARNIVAL_COLORS.enter;
  if (EXTRA_NAVY_IDS.has(id) || /^f\d{1,2}$/.test(id)) return CARNIVAL_COLORS.modifier;
  return carnivalColorForKeyName(KEY_ID_TO_NAME[id] ?? spec.label);
}

export function keyboardStyleColors(rawStyle: unknown, keys: readonly KeySpec[]): string[] | null {
  if (normalizeKeyboardStyle(rawStyle) === 'default') return null;
  return keys.map(carnivalColorForKey);
}

interface TopOriginal {
  texture: THREE.Texture;
  uv: Float32Array;
}

interface BoardState {
  layoutId: string;
  top: THREE.InstancedMesh;
  side: THREE.InstancedMesh;
  chassis: THREE.Mesh;
  texture: THREE.CanvasTexture;
}

const topOriginals = new WeakMap<THREE.InstancedMesh, TopOriginal>();
const sideOriginals = new WeakMap<THREE.InstancedMesh, Float32Array>();
const chassisOriginals = new WeakMap<THREE.Mesh, Float32Array>();
const boardStates = new WeakMap<THREE.Group, BoardState>();

function boardGroupFor(engine: unknown): THREE.Group | null {
  const desk = (engine as { desk?: { boardGroup?: THREE.Group } } | null)?.desk;
  return desk?.boardGroup ?? null;
}

function boardMeshes(board: THREE.Group): { top: THREE.InstancedMesh; side: THREE.InstancedMesh; chassis: THREE.Mesh } | null {
  let top: THREE.InstancedMesh | null = null;
  let side: THREE.InstancedMesh | null = null;
  let chassis: THREE.Mesh | null = null;
  for (const child of board.children) {
    const mesh = child as THREE.Mesh;
    if ((child as THREE.InstancedMesh).isInstancedMesh) {
      const instanced = child as THREE.InstancedMesh;
      const material = instanced.material as THREE.ShaderMaterial;
      if (material.isShaderMaterial && material.uniforms.uAtlas) top = instanced;
      else if (instanced.instanceColor) side = instanced;
    } else if (mesh.isMesh && mesh.geometry.getAttribute('color')) {
      chassis = mesh;
    }
  }
  return top && side && chassis ? { top, side, chassis } : null;
}

function captureOriginals(top: THREE.InstancedMesh, side: THREE.InstancedMesh, chassis: THREE.Mesh): void {
  if (!topOriginals.has(top)) {
    const material = top.material as THREE.ShaderMaterial;
    const uv = top.geometry.getAttribute('aUvRect') as THREE.InstancedBufferAttribute;
    topOriginals.set(top, {
      texture: material.uniforms.uAtlas.value as THREE.Texture,
      uv: new Float32Array(uv.array as Float32Array),
    });
  }
  if (!sideOriginals.has(side) && side.instanceColor) {
    sideOriginals.set(side, new Float32Array(side.instanceColor.array as Float32Array));
  }
  if (!chassisOriginals.has(chassis)) {
    const color = chassis.geometry.getAttribute('color') as THREE.BufferAttribute;
    chassisOriginals.set(chassis, new Float32Array(color.array as Float32Array));
  }
}

function restoreDefault(top: THREE.InstancedMesh, side: THREE.InstancedMesh, chassis: THREE.Mesh): void {
  const topOriginal = topOriginals.get(top);
  if (topOriginal) {
    (top.material as THREE.ShaderMaterial).uniforms.uAtlas.value = topOriginal.texture;
    const uv = top.geometry.getAttribute('aUvRect') as THREE.InstancedBufferAttribute;
    (uv.array as Float32Array).set(topOriginal.uv);
    uv.needsUpdate = true;
  }
  const sideOriginal = sideOriginals.get(side);
  if (sideOriginal && side.instanceColor) {
    (side.instanceColor.array as Float32Array).set(sideOriginal);
    side.instanceColor.needsUpdate = true;
  }
  const chassisOriginal = chassisOriginals.get(chassis);
  if (chassisOriginal) {
    const color = chassis.geometry.getAttribute('color') as THREE.BufferAttribute;
    (color.array as Float32Array).set(chassisOriginal);
    color.needsUpdate = true;
  }
}

function rgb(hex: string): [number, number, number] {
  return [Number.parseInt(hex.slice(1, 3), 16), Number.parseInt(hex.slice(3, 5), 16), Number.parseInt(hex.slice(5, 7), 16)];
}

function colorDistance(r: number, g: number, b: number, other: readonly number[]): number {
  return Math.hypot(r - other[0], g - other[1], b - other[2]);
}

function recolorTile(context: CanvasRenderingContext2D, x: number, y: number, size: number, targetHex: string, blank: boolean): void {
  const image = context.getImageData(x, y, size, size);
  const data = image.data;
  const target = rgb(targetHex);
  const targetInk = targetHex === CARNIVAL_COLORS.modifier ? rgb('#F9F8F3') : rgb(CARNIVAL_COLORS.modifier);
  const counts = new Map<number, { count: number; color: [number, number, number] }>();
  for (let i = 0; i < data.length; i += 4) {
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    const entry = counts.get(key) ?? { count: 0, color: [data[i], data[i + 1], data[i + 2]] };
    entry.count += 1;
    counts.set(key, entry);
  }
  const background = [...counts.values()].sort((a, b) => b.count - a.count)[0]?.color ?? [255, 255, 255];
  let ink = background;
  let farthest = -1;
  for (let i = 0; i < data.length; i += 4) {
    const distance = colorDistance(data[i], data[i + 1], data[i + 2], background);
    if (distance > farthest) {
      farthest = distance;
      ink = [data[i], data[i + 1], data[i + 2]];
    }
  }
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dBackground = colorDistance(r, g, b, background);
    const dInk = colorDistance(r, g, b, ink);
    const inkWeight = blank || dBackground + dInk < 1 ? 0 : dBackground / (dBackground + dInk);
    for (let channel = 0; channel < 3; channel += 1) {
      data[i + channel] = Math.round(target[channel] * (1 - inkWeight) + targetInk[channel] * inkWeight);
    }
  }
  context.putImageData(image, x, y);
}

function makeCarnivalAtlas(
  top: THREE.InstancedMesh,
  keys: readonly KeySpec[],
): THREE.CanvasTexture | null {
  const material = top.material as THREE.ShaderMaterial;
  const sourceTexture = material.uniforms.uAtlas.value as THREE.CanvasTexture;
  const source = sourceTexture.image as HTMLCanvasElement;
  const uv = top.geometry.getAttribute('aUvRect') as THREE.InstancedBufferAttribute;
  if (!source || typeof document === 'undefined' || uv.count !== keys.length) return null;
  const original = topOriginals.get(top);
  const sourceRects = original?.uv ?? new Float32Array(uv.array as Float32Array);
  const tile = Math.max(1, Math.round(sourceRects[2] * source.width));
  const columns = Math.ceil(Math.sqrt(keys.length));
  const rows = Math.ceil(keys.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = columns * tile;
  canvas.height = rows * tile;
  const context = canvas.getContext('2d');
  if (!context) return null;
  for (let i = 0; i < keys.length; i += 1) {
    const sx = Math.round(sourceRects[i * 4] * source.width);
    const sy = Math.round((1 - sourceRects[i * 4 + 1] - sourceRects[i * 4 + 3]) * source.height);
    const dx = (i % columns) * tile;
    const dy = Math.floor(i / columns) * tile;
    context.drawImage(source, sx, sy, tile, tile, dx, dy, tile, tile);
    recolorTile(context, dx, dy, tile, carnivalColorForKey(keys[i]), keys[i].id === 'space');
    uv.setXYZW(i, dx / canvas.width, 1 - (dy + tile) / canvas.height, tile / canvas.width, tile / canvas.height);
  }
  uv.needsUpdate = true;
  const TextureClass = sourceTexture.constructor as new (canvas: HTMLCanvasElement) => THREE.CanvasTexture;
  const texture = new TextureClass(canvas);
  texture.colorSpace = sourceTexture.colorSpace;
  texture.minFilter = sourceTexture.minFilter;
  texture.magFilter = sourceTexture.magFilter;
  texture.generateMipmaps = sourceTexture.generateMipmaps;
  texture.anisotropy = sourceTexture.anisotropy;
  return texture;
}

export function applyKeyboardStyle(engine: unknown, layout: KeyboardLayoutDef, rawStyle: unknown): void {
  const board = boardGroupFor(engine);
  if (!board) return;
  const style = normalizeKeyboardStyle(rawStyle);
  const previous = boardStates.get(board);
  if (style === 'default' && !previous) return;
  const meshes = boardMeshes(board);
  if (!meshes) return;
  const { top, side, chassis } = meshes;
  if (
    previous && previous.layoutId === layout.id && previous.top === top && previous.side === side && previous.chassis === chassis
  ) {
    if (style === 'carnival') return;
  }
  captureOriginals(top, side, chassis);
  if (previous?.texture) previous.texture.dispose();
  boardStates.delete(board);
  if (style === 'default') {
    restoreDefault(top, side, chassis);
    return;
  }
  const ColorClass = (engine as { desk?: { whiteColor?: THREE.Color } }).desk?.whiteColor?.constructor as
    | (new (hex?: string) => THREE.Color)
    | undefined;
  if (!ColorClass) return;
  const texture = makeCarnivalAtlas(top, layout.keys);
  if (!texture) return;
  (top.material as THREE.ShaderMaterial).uniforms.uAtlas.value = texture;
  const scratch = new ColorClass();
  for (let i = 0; i < layout.keys.length; i += 1) {
    side.setColorAt(i, scratch.set(carnivalColorForKey(layout.keys[i])));
  }
  if (side.instanceColor) side.instanceColor.needsUpdate = true;
  if (layout.id !== 'macbook') {
    const silver = new ColorClass(CARNIVAL_COLORS.case);
    const color = chassis.geometry.getAttribute('color') as THREE.BufferAttribute;
    for (let i = 0; i < color.count; i += 1) color.setXYZ(i, silver.r, silver.g, silver.b);
    color.needsUpdate = true;
  }
  boardStates.set(board, { layoutId: layout.id, top, side, chassis, texture });
}
