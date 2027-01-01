/**
 * Single source of truth for default anger plate text and colours (dependency-free).
 */

export interface AngerPlateTint {
  glow: string;
  hardEdge: string;
  extrudeFrom: string;
  extrudeTo: string;
  fillSolid: string;
}

export interface AngerPlateLine extends AngerPlateTint {
  text: string;
  edge: string;
}

export const ANGER_PLATE_COLOR_KEYS = ['fillSolid', 'edge', 'hardEdge', 'glow', 'extrudeFrom', 'extrudeTo'] as const;
export type AngerPlateColorKey = (typeof ANGER_PLATE_COLOR_KEYS)[number];
export const ANGER_PLATE_EDGE = '#1B0833';

export const ANGER_PLATE_TINTS: readonly AngerPlateTint[] = [
  { glow: '#D946EF', hardEdge: '#7C3AED', extrudeFrom: '#160628', extrudeTo: '#3B0764', fillSolid: '#FFFFFF' },
  { glow: '#F43F5E', hardEdge: '#BE123C', extrudeFrom: '#1F0308', extrudeTo: '#881337', fillSolid: '#FF7B7B' },
  { glow: '#F59E0B', hardEdge: '#EA580C', extrudeFrom: '#231000', extrudeTo: '#7C2D12', fillSolid: '#FFE45C' },
  { glow: '#22C55E', hardEdge: '#15803D', extrudeFrom: '#02170C', extrudeTo: '#14532D', fillSolid: '#7CF0B8' },
  { glow: '#38BDF8', hardEdge: '#2563EB', extrudeFrom: '#020A1A', extrudeTo: '#1E3A8A', fillSolid: '#86D9FF' },
];

export const ANGER_PLATE_TEXTS: Record<string, readonly string[]> = {
  'zh-CN': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'zh-TW': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'ja-JP': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'en-US': ['LIMIT BREAK!!', 'HAD ENOUGH!!', 'TEMPER LOST!!', 'I HAVE HAD IT!!', 'DO NOT MASH!!!'],
};

export const ANGER_PLATE_TEXT_LOCALES = ['zh-CN', 'zh-TW', 'ja-JP', 'en-US'] as const;
export const ANGER_PLATE_CONTENT = { minLines: 3, maxLines: 8, maxTextCodepoints: 16 } as const;
const ANGER_PLATE_HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export function angerPlateDefaultTexts(locale: string): readonly string[] {
  return ANGER_PLATE_TEXTS[locale] ?? (locale.toLowerCase().startsWith('zh') ? ANGER_PLATE_TEXTS['zh-CN'] : ANGER_PLATE_TEXTS['en-US']);
}

export function angerPlateLineAt(text: string, index: number): AngerPlateLine {
  const n = ANGER_PLATE_TINTS.length;
  return { text, ...ANGER_PLATE_TINTS[((index % n) + n) % n], edge: ANGER_PLATE_EDGE };
}

export const expandAngerPlateLines = (texts: readonly string[]): AngerPlateLine[] =>
  texts.slice(0, ANGER_PLATE_CONTENT.maxLines).map((text, index) => angerPlateLineAt(text, index));

export const angerPlateDefaultLines = (locale: string): AngerPlateLine[] =>
  expandAngerPlateLines(angerPlateDefaultTexts(locale));

export const isAngerPlateHex = (value: string): boolean => ANGER_PLATE_HEX_PATTERN.test(value);

export function checkAngerPlateText(raw: string): { text: string; ok: boolean; reason?: 'empty' | 'too-long' | 'control' } {
  const text = String(raw ?? '').trim();
  if (text.length === 0) return { text, ok: false, reason: 'empty' };
  const chars = [...text];
  if (chars.length > ANGER_PLATE_CONTENT.maxTextCodepoints) return { text, ok: false, reason: 'too-long' };
  if (chars.some((ch) => /\p{Cc}/u.test(ch))) return { text, ok: false, reason: 'control' };
  return { text, ok: true };
}

export function resolveAngerPlateLines(
  locale: string,
  override?: readonly Partial<AngerPlateLine>[] | null,
): AngerPlateLine[] {
  const defaults = angerPlateDefaultLines(locale);
  const { minLines, maxLines } = ANGER_PLATE_CONTENT;
  if (!override || override.length < minLines || override.length > maxLines) return defaults;
  if (override.some((line) => !checkAngerPlateText(line.text ?? '').ok)) return defaults;
  const texts = angerPlateDefaultTexts(locale);
  return override.map((line, index) => {
    if (!ANGER_PLATE_COLOR_KEYS.every((k) => isAngerPlateHex(String(line[k] ?? '')))) {
      return angerPlateLineAt(texts[index % texts.length], index);
    }
    const out = { text: checkAngerPlateText(line.text ?? '').text } as AngerPlateLine;
    for (const k of ANGER_PLATE_COLOR_KEYS) out[k] = String(line[k]);
    return out;
  });
}
