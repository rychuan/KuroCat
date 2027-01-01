import type { KeyboardLayoutDef, KeySpec } from '../keyboardLayout';
import placementJson from '../assets/alice/keycraft-keycap-placement.json';
import textureJson from '../assets/alice/keycraft-top-textures.json';

export interface AlicePlacementKey { id: string; side: 'left' | 'right'; local_mm: [number, number, number]; rotY_deg: number; key: string; color: string }
export interface AliceKeyDef { rawId: string; modelId: string; placement: AlicePlacementKey; spec: KeySpec }

const placement = placementJson as unknown as { regions: Record<'left' | 'right', { origin_mm: [number, number, number]; rotation_x_rad: number }>; keys: AlicePlacementKey[] };
const textureItems = textureJson.items as unknown as Array<{ id: string; texture_px: [number, number]; uv: { repeat: [number, number]; offset: [number, number]; centre: [number, number]; rotation: number; flipY: boolean } }>;

export const ALICE_TEXTURE_BY_ID = new Map(textureItems.map((item) => [item.id, item]));
export const ALICE_REGIONS = placement.regions;
export const ALICE_MODEL_IDS = [
  'kcm_e4ed933406c26ce3480d', 'kcm_d582f5227ab3b6bf2a5d', 'kcm_ce576ec9431232b7d3a9', 'kcm_bf41055489d8d5317fb9',
  'kcm_dadefce6c832a92a85c6', 'kcm_b2fac697b62a9af52a3b', 'kcm_11eac90d1771d7d405c4', 'kcm_b4398ae15e6486b311a4',
  'kcm_18d011ffc1790ceb7315', 'kcm_d98a663ba0f67e5b1009', 'kcm_83a9eef579b7f11818ad', 'kcm_865b08dd8442f9f53155',
  'kcm_e1620c298524ef78c73c', 'kcm_f6c7b75e320c9ba54676',
] as const;

const KEY_IDS: Record<string, string> = {
  ESC: 'esc', MINUS: 'minus', EQUAL: 'equal', BACKSPACE: 'bs', PGUP: 'pgup', PGDN: 'pgdn', TAB: 'tab', LBRACKET: 'lb', RBRACKET: 'rb', BACKSLASH: 'bslash',
  CAPSLOCK: 'caps', SEMICOLON: 'semi', QUOTE: 'quote', ENTER: 'enter', DEL: 'del', LSHIFT: 'lshift', RSHIFT: 'rshift', COMMA: 'comma', PERIOD: 'dot', SLASH: 'slash',
  UP: 'up', LCTRL: 'lctrl', LWIN: 'lwin', LALT: 'lalt', RCTRL: 'rctrl', LEFT: 'left', DOWN: 'down', RIGHT: 'right',
};
const LABELS: Record<string, [string, string]> = {
  ESC: ['Esc', 'Esc'], MINUS: ['-', '-'], EQUAL: ['=', '='], BACKSPACE: ['⌫', '⌫'], PGUP: ['PU', 'PgUp'], PGDN: ['PD', 'PgDn'], TAB: ['↹', 'Tab'],
  LBRACKET: ['[', '['], RBRACKET: [']', ']'], BACKSLASH: ['\\', '\\'], CAPSLOCK: ['⇪', 'Caps'], SEMICOLON: [';', ';'], QUOTE: ["'", "'"], ENTER: ['↵', '↵'],
  DEL: ['Del', 'Del'], LSHIFT: ['⇧', '⇧'], RSHIFT: ['⇧', '⇧'], COMMA: [',', ','], PERIOD: ['.', '.'], SLASH: ['/', '/'], UP: ['↑', '↑'],
  LCTRL: ['Ctrl', 'Ctrl'], RCTRL: ['Ctrl', 'Ctrl'], LWIN: ['Win', 'Win'], LALT: ['Alt', 'Alt'], SPACE: ['␣', '␣'], LEFT: ['←', '←'], DOWN: ['↓', '↓'], RIGHT: ['→', '→'],
};
const VK_CODES: Record<string, number[]> = {
  ESC: [0x1b], MINUS: [0xbd], EQUAL: [0xbb], BACKSPACE: [0x08], PGUP: [0x21], PGDN: [0x22], TAB: [0x09], LBRACKET: [0xdb], RBRACKET: [0xdd], BACKSLASH: [0xdc],
  CAPSLOCK: [0x14], SEMICOLON: [0xba], QUOTE: [0xde], ENTER: [0x0d, 0x10d], DEL: [0x2e], LSHIFT: [0xa0, 0x10], RSHIFT: [0xa1], COMMA: [0xbc], PERIOD: [0xbe],
  SLASH: [0xbf], UP: [0x26], LCTRL: [0xa2, 0x11], RCTRL: [0xa3], LWIN: [0x5b, 0x5c], LALT: [0xa4, 0x12], SPACE: [0x20], LEFT: [0x25], DOWN: [0x28], RIGHT: [0x27],
};
const MODIFIERS = new Set(['ESC', 'BACKSPACE', 'PGUP', 'PGDN', 'TAB', 'CAPSLOCK', 'DEL', 'LSHIFT', 'RSHIFT', 'UP', 'LCTRL', 'LWIN', 'LALT', 'RCTRL', 'LEFT', 'DOWN', 'RIGHT']);

function modelId(k: AlicePlacementKey): string {
  const row = Number(k.id.split(',')[0]);
  if (row === 0) return k.key === 'BACKSPACE' ? 'kcm_d582f5227ab3b6bf2a5d' : 'kcm_e4ed933406c26ce3480d';
  if (row === 1) return k.key === 'TAB' || k.key === 'BACKSLASH' ? 'kcm_ce576ec9431232b7d3a9' : 'kcm_bf41055489d8d5317fb9';
  if (row === 2) return k.key === 'CAPSLOCK' ? 'kcm_dadefce6c832a92a85c6' : k.key === 'ENTER' ? 'kcm_b4398ae15e6486b311a4' : k.key === 'DEL' ? 'kcm_bf41055489d8d5317fb9' : k.key === 'F' || k.key === 'J' ? 'kcm_11eac90d1771d7d405c4' : 'kcm_b2fac697b62a9af52a3b';
  if (row === 3) return k.key === 'LSHIFT' ? 'kcm_18d011ffc1790ceb7315' : k.key === 'RSHIFT' ? 'kcm_83a9eef579b7f11818ad' : 'kcm_d98a663ba0f67e5b1009';
  if (k.key === 'LCTRL' || k.key === 'LALT') return 'kcm_865b08dd8442f9f53155';
  return k.id === '4,4' ? 'kcm_e1620c298524ef78c73c' : k.id === '4,7' ? 'kcm_f6c7b75e320c9ba54676' : 'kcm_d98a663ba0f67e5b1009';
}

function internalId(k: AlicePlacementKey): string {
  if (k.key === 'Y' || k.key === 'B' || k.key === 'SPACE') { const base = k.key.toLowerCase(); return k.side === 'left' ? base : `${base}_right`; }
  if (/^[A-Z0-9]$/.test(k.key)) return k.key.toLowerCase();
  const id = KEY_IDS[k.key];
  if (!id) throw new Error(`Unknown Alice key ${k.id}/${k.key}`);
  return id;
}

const keyWidth = (k: AlicePlacementKey): number =>
  k.key === 'BACKSPACE' ? 2 : k.key === 'TAB' || k.key === 'BACKSLASH' || k.key === 'LCTRL' || k.key === 'LALT' ? 1.5
  : k.key === 'CAPSLOCK' || k.key === 'RSHIFT' ? 1.75 : k.key === 'LSHIFT' || k.key === 'ENTER' || k.id === '4,4' ? 2.25
  : k.id === '4,7' ? 2.75 : 1;

const totalUnits = 20.65;

export const ALICE_KEY_DEFS: AliceKeyDef[] = placement.keys.map((key) => {
  const row = Number(key.id.split(',')[0]), uWidth = keyWidth(key), xMm = placement.regions[key.side].origin_mm[0] + key.local_mm[0];
  const [label, bubble] = LABELS[key.key] ?? [key.key, key.key];
  return {
    rawId: key.id, modelId: modelId(key), placement: key,
    spec: {
      id: internalId(key), label, bubble, row, uStart: xMm / 19.05 + totalUnits * 0.5 - uWidth * 0.5, uWidth,
      accent: key.key === 'ENTER' ? 'orange' : MODIFIERS.has(key.key) ? 'mod' : 'normal',
      vkCodes: /^[A-Z0-9]$/.test(key.key) ? [key.key.charCodeAt(0)] : VK_CODES[key.key] ?? [],
    },
  };
});

export const ALICE_KEY_BY_ID = new Map(ALICE_KEY_DEFS.map((k) => [k.spec.id, k]));
export const ALICE_KEY_BY_RAW_ID = new Map(ALICE_KEY_DEFS.map((k) => [k.rawId, k]));
export const ALICE_LAYOUT: KeyboardLayoutDef = { id: 'alice', totalUnits, totalRows: 5.66, keys: ALICE_KEY_DEFS.map((k) => k.spec) };
