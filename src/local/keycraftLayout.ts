/**
 * Round 113: pure Keycraft ADJ9C5 Alice-68 layout data and mapping.
 *
 * The share data has 382 `scene.objects` (kit candidates/variants); the real keyboard is the 68
 * `data.combination.placements` + `layout_preview`. This module never touches the 382 objects and
 * keys everything by the placement id, because B / Y / SPACE appear more than once.
 */

export interface KeycraftPlacement {
  id: string;
  key: string;
  keyId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  row: number;
  fill: string;
  metalness: number;
  roughness: number;
  normalScale: number;
  modelId: string;
  model: string;
  legend: string | null;
  legendResourceId: string | null;
  legendTint: string | null;
}

export interface KeycraftChassisMaterial {
  linearRgb: [number, number, number];
  metalness: number;
  roughness: number;
  sourcePolicy: 'inherit' | 'replace';
}

export interface KeycraftChassisPart {
  id: string;
  nodes: string[];
  replacesGeometry: boolean;
  materials: Record<string, KeycraftChassisMaterial>;
}

export interface KeycraftChassisAsset {
  file: string;
  checksum: string;
  bytes: number;
  triangles: number;
  nodeCount: number;
  sourceChecksum: string;
  sourceBytes: number;
  compression: string;
}

export interface KeycraftChassisManifest extends KeycraftChassisAsset {
  hiddenNodes: string[];
  parts: KeycraftChassisPart[];
  badges: KeycraftChassisAsset;
}

export interface KeycraftManifest {
  placements: KeycraftPlacement[];
  models: Array<{ id: string; file: string; row: string; w: number; h: number }>;
  legends: Array<{ id: string; file: string; width: number; height: number }>;
  layoutUnits: { width: number; height: number };
  chassis: KeycraftChassisManifest;
}

/** World units per 1u key. The existing 65% board is ~15u × 0.15, so Alice stays in the same room. */
// Alice is scaled to the old 65% board width (15u × 0.15) so plate size stays within 5%.
export const KEYCRAFT_UNIT = (15 * 0.15) / 19.550018;

/** Alice key label → primary VK (Windows virtual-key codes, the engine's own vocabulary). */
export const ALICE_VK: Readonly<Record<string, number>> = {
  ESC: 0x1b,
  '1': 0x31, '2': 0x32, '3': 0x33, '4': 0x34, '5': 0x35,
  '6': 0x36, '7': 0x37, '8': 0x38, '9': 0x39, '0': 0x30,
  MINUS: 0xbd, EQUAL: 0xbb, BACKSPACE: 0x08, PGUP: 0x21,
  TAB: 0x09,
  Q: 0x51, W: 0x57, E: 0x45, R: 0x52, T: 0x54, Y: 0x59,
  U: 0x55, I: 0x49, O: 0x4f, P: 0x50,
  LBRACKET: 0xdb, RBRACKET: 0xdd, BACKSLASH: 0xdc, PGDN: 0x22,
  CAPSLOCK: 0x14,
  A: 0x41, S: 0x53, D: 0x44, F: 0x46, G: 0x47, H: 0x48, J: 0x4a, K: 0x4b, L: 0x4c,
  SEMICOLON: 0xba, QUOTE: 0xde, ENTER: 0x0d, DEL: 0x2e,
  LSHIFT: 0xa0,
  Z: 0x5a, X: 0x58, C: 0x43, V: 0x56, B: 0x42, N: 0x4e, M: 0x4d,
  COMMA: 0xbc, PERIOD: 0xbe, SLASH: 0xbf, RSHIFT: 0xa1,
  UP: 0x26,
  LCTRL: 0xa2, LWIN: 0x5b, LALT: 0xa4,
  DOWN: 0x28, RIGHT: 0x27, LEFT: 0x25,
  SPACE: 0x20,
  RCTRL: 0xa3,
};

const KEY_ID_ALIASES: Readonly<Record<string, string>> = {
  ESC: 'esc',
  BACKSPACE: 'bs',
  TAB: 'tab',
  CAPSLOCK: 'caps',
  ENTER: 'enter',
  LSHIFT: 'lshift',
  RSHIFT: 'rshift',
  SPACE: 'space',
  LCTRL: 'lctrl',
  RCTRL: 'rctrl',
  LALT: 'lalt',
  LWIN: 'lwin',
  LBRACKET: 'lbracket',
  RBRACKET: 'rbracket',
  BACKSLASH: 'backslash',
  SEMICOLON: 'semicolon',
  QUOTE: 'quote',
  COMMA: 'comma',
  PERIOD: 'period',
  SLASH: 'slash',
  MINUS: 'minus',
  EQUAL: 'equal',
  PGUP: 'pgup',
  PGDN: 'pgdn',
  DEL: 'del',
  UP: 'up',
  DOWN: 'down',
  LEFT: 'left',
  RIGHT: 'right',
};

/** Keycraft label → the engine's existing 65% key id (so `setKeyDown(id, …)` keeps working). */
export function aliceKeyId(label: string): string {
  return KEY_ID_ALIASES[label] ?? label.toLowerCase();
}

/** VK for a placement label, or null when the label is not in the Alice-68 map. */
export function aliceVk(label: string): number | null {
  return ALICE_VK[label] ?? null;
}

/** Placement centre in 3D key units, relative to the layout centre. */
export function keycraftPlacementLocal(p: KeycraftPlacement, centerX: number, centerY: number): {
  x: number;
  z: number;
  yaw: number;
} {
  return {
    x: (p.x + p.w / 2 - centerX) * KEYCRAFT_UNIT,
    z: (p.y + p.h / 2 - centerY) * KEYCRAFT_UNIT,
    yaw: (p.angle * Math.PI) / 180,
  };
}

export function keycraftLayoutCenter(placements: readonly KeycraftPlacement[]): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of placements) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, width: maxX - minX, height: maxY - minY };
}

export function keycraftDecalSize(p: Pick<KeycraftPlacement, 'w' | 'h'>): { width: number; height: number } {
  return {
    width: p.w * KEYCRAFT_UNIT * 0.62,
    height: p.h * KEYCRAFT_UNIT * 0.42,
  };
}

/** Atlas UVs cropped to a centered region with the target decal's aspect ratio. */
export function atlasCellUv(
  index: number,
  cols: number,
  cell: number,
  width: number,
  height: number,
  aspect = 1,
  pad = 0,
): { u0: number; v0: number; u1: number; v1: number } {
  const col = index % cols;
  const row = Math.floor(index / cols);
  const available = Math.max(1, cell - pad * 2);
  let regionW = available;
  let regionH = regionW / Math.max(1e-6, aspect);
  if (regionH > available) {
    regionH = available;
    regionW = regionH * aspect;
  }
  const x = col * cell + (cell - regionW) / 2;
  const y = row * cell + (cell - regionH) / 2;
  return {
    u0: x / width,
    v1: 1 - y / height,
    u1: (x + regionW) / width,
    v0: 1 - (y + regionH) / height,
  };
}
