import type { KeyboardLayoutDef, KeySpec } from '../keyboardLayout';
import placementJson from '../assets/alice/keycraft-keycap-placement.json';
import textureJson from '../assets/alice/keycraft-top-textures.json';

export interface AlicePlacementKey {
  id: string;
  side: 'left' | 'right';
  local_mm: [number, number, number];
  rotY_deg: number;
  key: string;
  color: string;
}

export interface AliceKeyDef {
  rawId: string;
  modelId: string;
  placement: AlicePlacementKey;
  spec: KeySpec;
}

const placement = placementJson as unknown as {
  regions: Record<'left' | 'right', { origin_mm: [number, number, number]; rotation_x_rad: number }>;
  keys: AlicePlacementKey[];
};
const textureItems = textureJson.items as unknown as Array<{
  id: string;
  texture_px: [number, number];
  uv: { repeat: [number, number]; offset: [number, number]; centre: [number, number]; rotation: number; flipY: boolean };
}>;

export const ALICE_TEXTURE_BY_ID = new Map(textureItems.map((item) => [item.id, item]));
export const ALICE_REGIONS = placement.regions;

export const ALICE_MODEL_IDS = [
  'kcm_e4ed933406c26ce3480d',
  'kcm_d582f5227ab3b6bf2a5d',
  'kcm_ce576ec9431232b7d3a9',
  'kcm_bf41055489d8d5317fb9',
  'kcm_dadefce6c832a92a85c6',
  'kcm_b2fac697b62a9af52a3b',
  'kcm_11eac90d1771d7d405c4',
  'kcm_b4398ae15e6486b311a4',
  'kcm_18d011ffc1790ceb7315',
  'kcm_d98a663ba0f67e5b1009',
  'kcm_83a9eef579b7f11818ad',
  'kcm_865b08dd8442f9f53155',
  'kcm_e1620c298524ef78c73c',
  'kcm_f6c7b75e320c9ba54676',
] as const;

function modelId(key: AlicePlacementKey): string {
  const row = Number(key.id.split(',')[0]);
  if (row === 0) return key.key === 'BACKSPACE' ? 'kcm_d582f5227ab3b6bf2a5d' : 'kcm_e4ed933406c26ce3480d';
  if (row === 1) return key.key === 'TAB' || key.key === 'BACKSLASH' ? 'kcm_ce576ec9431232b7d3a9' : 'kcm_bf41055489d8d5317fb9';
  if (row === 2) {
    if (key.key === 'CAPSLOCK') return 'kcm_dadefce6c832a92a85c6';
    if (key.key === 'ENTER') return 'kcm_b4398ae15e6486b311a4';
    if (key.key === 'DEL') return 'kcm_bf41055489d8d5317fb9';
    return key.key === 'F' || key.key === 'J' ? 'kcm_11eac90d1771d7d405c4' : 'kcm_b2fac697b62a9af52a3b';
  }
  if (row === 3) {
    if (key.key === 'LSHIFT') return 'kcm_18d011ffc1790ceb7315';
    if (key.key === 'RSHIFT') return 'kcm_83a9eef579b7f11818ad';
    return 'kcm_d98a663ba0f67e5b1009';
  }
  if (key.key === 'LCTRL' || key.key === 'LALT') return 'kcm_865b08dd8442f9f53155';
  if (key.id === '4,4') return 'kcm_e1620c298524ef78c73c';
  if (key.id === '4,7') return 'kcm_f6c7b75e320c9ba54676';
  return 'kcm_d98a663ba0f67e5b1009';
}

function internalId(key: AlicePlacementKey): string {
  if (key.key === 'Y' || key.key === 'B' || key.key === 'SPACE') {
    const base = key.key === 'SPACE' ? 'space' : key.key.toLowerCase();
    return key.side === 'left' ? base : `${base}_right`;
  }
  if (/^[A-Z]$/.test(key.key) || /^\d$/.test(key.key)) return key.key.toLowerCase();
  const ids: Record<string, string> = {
    ESC: 'esc', MINUS: 'minus', EQUAL: 'equal', BACKSPACE: 'bs', PGUP: 'pgup', PGDN: 'pgdn',
    TAB: 'tab', LBRACKET: 'lb', RBRACKET: 'rb', BACKSLASH: 'bslash', CAPSLOCK: 'caps',
    SEMICOLON: 'semi', QUOTE: 'quote', ENTER: 'enter', DEL: 'del', LSHIFT: 'lshift',
    RSHIFT: 'rshift', COMMA: 'comma', PERIOD: 'dot', SLASH: 'slash', UP: 'up',
    LCTRL: 'lctrl', LWIN: 'lwin', LALT: 'lalt', RCTRL: 'rctrl', LEFT: 'left', DOWN: 'down', RIGHT: 'right',
  };
  const id = ids[key.key];
  if (!id) throw new Error(`Unknown Alice key ${key.id}/${key.key}`);
  return id;
}

function width(key: AlicePlacementKey): number {
  if (key.key === 'BACKSPACE') return 2;
  if (key.key === 'TAB' || key.key === 'BACKSLASH' || key.key === 'LCTRL' || key.key === 'LALT') return 1.5;
  if (key.key === 'CAPSLOCK' || key.key === 'RSHIFT') return 1.75;
  if (key.key === 'LSHIFT' || key.key === 'ENTER' || key.id === '4,4') return 2.25;
  if (key.id === '4,7') return 2.75;
  return 1;
}

function label(key: string): { label: string; bubble: string } {
  const labels: Record<string, { label: string; bubble: string }> = {
    ESC: { label: 'Esc', bubble: 'Esc' }, MINUS: { label: '-', bubble: '-' }, EQUAL: { label: '=', bubble: '=' },
    BACKSPACE: { label: '⌫', bubble: '⌫' }, PGUP: { label: 'PU', bubble: 'PgUp' }, PGDN: { label: 'PD', bubble: 'PgDn' },
    TAB: { label: '↹', bubble: 'Tab' }, LBRACKET: { label: '[', bubble: '[' }, RBRACKET: { label: ']', bubble: ']' },
    BACKSLASH: { label: '\\', bubble: '\\' }, CAPSLOCK: { label: '⇪', bubble: 'Caps' }, SEMICOLON: { label: ';', bubble: ';' },
    QUOTE: { label: "'", bubble: "'" }, ENTER: { label: '↵', bubble: '↵' }, DEL: { label: 'Del', bubble: 'Del' },
    LSHIFT: { label: '⇧', bubble: '⇧' }, RSHIFT: { label: '⇧', bubble: '⇧' }, COMMA: { label: ',', bubble: ',' },
    PERIOD: { label: '.', bubble: '.' }, SLASH: { label: '/', bubble: '/' }, UP: { label: '↑', bubble: '↑' },
    LCTRL: { label: 'Ctrl', bubble: 'Ctrl' }, RCTRL: { label: 'Ctrl', bubble: 'Ctrl' }, LWIN: { label: 'Win', bubble: 'Win' },
    LALT: { label: 'Alt', bubble: 'Alt' }, SPACE: { label: '␣', bubble: '␣' }, LEFT: { label: '←', bubble: '←' },
    DOWN: { label: '↓', bubble: '↓' }, RIGHT: { label: '→', bubble: '→' },
  };
  return labels[key] ?? { label: key, bubble: key };
}

function vkCodes(key: string): number[] {
  if (/^[A-Z]$/.test(key)) return [key.charCodeAt(0)];
  if (/^\d$/.test(key)) return [key.charCodeAt(0)];
  const codes: Record<string, number[]> = {
    ESC: [0x1b], MINUS: [0xbd], EQUAL: [0xbb], BACKSPACE: [0x08], PGUP: [0x21], PGDN: [0x22],
    TAB: [0x09], LBRACKET: [0xdb], RBRACKET: [0xdd], BACKSLASH: [0xdc], CAPSLOCK: [0x14],
    SEMICOLON: [0xba], QUOTE: [0xde], ENTER: [0x0d, 0x10d], DEL: [0x2e], LSHIFT: [0xa0, 0x10],
    RSHIFT: [0xa1], COMMA: [0xbc], PERIOD: [0xbe], SLASH: [0xbf], UP: [0x26], LCTRL: [0xa2, 0x11],
    RCTRL: [0xa3], LWIN: [0x5b, 0x5c], LALT: [0xa4, 0x12], SPACE: [0x20], LEFT: [0x25],
    DOWN: [0x28], RIGHT: [0x27],
  };
  return codes[key] ?? [];
}

const MODIFIERS = new Set(['ESC', 'BACKSPACE', 'PGUP', 'PGDN', 'TAB', 'CAPSLOCK', 'DEL', 'LSHIFT', 'RSHIFT', 'UP', 'LCTRL', 'LWIN', 'LALT', 'RCTRL', 'LEFT', 'DOWN', 'RIGHT']);
const totalUnits = 20.65;

export const ALICE_KEY_DEFS: AliceKeyDef[] = placement.keys.map((key) => {
  const [row] = key.id.split(',').map(Number);
  const uWidth = width(key);
  const xMm = placement.regions[key.side].origin_mm[0] + key.local_mm[0];
  return {
    rawId: key.id,
    modelId: modelId(key),
    placement: key,
    spec: {
      id: internalId(key),
      ...label(key.key),
      row,
      uStart: xMm / 19.05 + totalUnits * 0.5 - uWidth * 0.5,
      uWidth,
      accent: key.key === 'ENTER' ? 'orange' : MODIFIERS.has(key.key) ? 'mod' : 'normal',
      vkCodes: vkCodes(key.key),
    },
  };
});

export const ALICE_KEY_BY_ID = new Map(ALICE_KEY_DEFS.map((key) => [key.spec.id, key]));
export const ALICE_KEY_BY_RAW_ID = new Map(ALICE_KEY_DEFS.map((key) => [key.rawId, key]));

export const ALICE_LAYOUT: KeyboardLayoutDef = {
  id: 'alice',
  totalUnits,
  totalRows: 5.66,
  keys: ALICE_KEY_DEFS.map((key) => key.spec),
};
