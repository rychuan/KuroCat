/**
 * The anger plate's default text and colours — the **only** copy of them (plan-01 task A).
 *
 * Why this file exists: the plate's rows are becoming configurable (`angerPlateContent` in
 * `settings.json`), and the Rust side deliberately stores only the locales the owner edited. The
 * defaults therefore have to live in exactly one place, or a hex value would drift between TS and
 * Rust. This module is that place: `angerPlate.ts` re-exports the palette pieces it used to own,
 * `strings.ts` takes the text table from here, and the future menu editor expands defaults with the
 * same functions.
 *
 * **It may not import `angerPlate.ts` or `strings.ts`** — either edge would close a cycle
 * (`angerPlate` → defaults → `strings` → `angerPlate`). Keep it dependency-free.
 *
 * See `/tmp/kurocat-plan/plan-01-anger-plate-config.md` §2.3 and `LOCAL_FORK.md` #23.
 */

/** The colours one line of the rotation lays over `ANGER_PLATE_PALETTE`. */
export interface AngerPlateTint {
  glow: string;
  hardEdge: string;
  extrudeFrom: string;
  extrudeTo: string;
  fillSolid: string;
}

/** One editable line: its text plus the six colours `drawPlate` reads for it. */
export interface AngerPlateLine extends AngerPlateTint {
  text: string;
  /** The shared dark outline; every default row uses `ANGER_PLATE_EDGE`. */
  edge: string;
}

/** The six `#RRGGBB` fields a stored line carries, in the order the docs and errors list them. */
export const ANGER_PLATE_COLOR_KEYS = [
  'fillSolid',
  'edge',
  'hardEdge',
  'glow',
  'extrudeFrom',
  'extrudeTo',
] as const;

export type AngerPlateColorKey = (typeof ANGER_PLATE_COLOR_KEYS)[number];

/**
 * The dark outline, shared by every default line (round 23–36). It is deliberately not part of a
 * tint: it is what keeps ~18 px of ink readable over any desktop. The new per-line model can differ
 * per row, but the defaults all use this one value, so the shipped look is unchanged.
 */
export const ANGER_PLATE_EDGE = '#1B0833';

/**
 * Round 36: one colour scheme per line of the rotation, so two shouts that say different things do not
 * look the same. The scheme follows the line's **position** in the rotation, never its wording.
 *
 * The first entry is the look every round before this one shipped (flat white on purple), so the first
 * line of every language is the plate as it was. Every fill is a light, saturated colour for the same
 * reason — a dark fill would merge into the outline.
 */
export const ANGER_PLATE_TINTS: readonly AngerPlateTint[] = [
  // 1 — 白字紫边：the shipped look.
  { glow: '#D946EF', hardEdge: '#7C3AED', extrudeFrom: '#160628', extrudeTo: '#3B0764', fillSolid: '#FFFFFF' },
  // 2 — 红.
  { glow: '#F43F5E', hardEdge: '#BE123C', extrudeFrom: '#1F0308', extrudeTo: '#881337', fillSolid: '#FF7B7B' },
  // 3 — 金 / 橙.
  { glow: '#F59E0B', hardEdge: '#EA580C', extrudeFrom: '#231000', extrudeTo: '#7C2D12', fillSolid: '#FFE45C' },
  // 4 — 绿.
  { glow: '#22C55E', hardEdge: '#15803D', extrudeFrom: '#02170C', extrudeTo: '#14532D', fillSolid: '#7CF0B8' },
  // 5 — 蓝.
  { glow: '#38BDF8', hardEdge: '#2563EB', extrudeFrom: '#020A1A', extrudeTo: '#1E3A8A', fillSolid: '#86D9FF' },
];

/**
 * The shouts the plate rotates through by default (round 36), keyed by locale, in rotation order.
 * Only these four locales have their own catalogue; every other locale falls back (see
 * `angerPlateDefaultTexts`). The owner picked the Japanese lettering for the design itself, so every
 * CJK catalogue keeps it; the rest of the world gets Latin lines in the same font stack.
 *
 * The **first** line of each list is the one the plate had before the pool existed, so the first
 * outburst after launch is byte-identical to round 35. The lines other than the first are
 * placeholders this fork drafted — the owner has not chosen them.
 */
export const ANGER_PLATE_TEXTS: Record<string, readonly string[]> = {
  'zh-CN': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'zh-TW': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'ja-JP': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'en-US': ['LIMIT BREAK!!', 'HAD ENOUGH!!', 'TEMPER LOST!!', 'I HAVE HAD IT!!', 'DO NOT MASH!!!'],
};

/** The locales with an explicit default catalogue; all others fall back to one of these. */
export const ANGER_PLATE_TEXT_LOCALES = ['zh-CN', 'zh-TW', 'ja-JP', 'en-US'] as const;

/** The row contract the menu and the Rust validator both enforce (plan-01 §2.5, §5.1). */
export const ANGER_PLATE_CONTENT = {
  minLines: 3,
  maxLines: 8,
  maxTextCodepoints: 16,
} as const;

/** `#RRGGBB`, both cases; no `#RGB`, alpha, `rgb()` or colour names. */
export const ANGER_PLATE_HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

/**
 * The same fallback `strings.ts` has always used: exact locale first, then Chinese for any `zh-*`
 * variant we do not ship, English for everything else.
 */
export function pickAngerPlateLocale<T>(table: Record<string, T>, locale: string): T {
  const hit = table[locale];
  if (hit) return hit;
  return locale.toLowerCase().startsWith('zh') ? table['zh-CN'] : table['en-US'];
}

/** The default lines' text for a locale, after fallback (5 lines). */
export function angerPlateDefaultTexts(locale: string): readonly string[] {
  return pickAngerPlateLocale(ANGER_PLATE_TEXTS, locale);
}

/** The tint row `index` uses; any integer is accepted and wraps the five schemes. */
export function angerPlateTintFor(index: number): AngerPlateTint {
  const n = ANGER_PLATE_TINTS.length;
  return ANGER_PLATE_TINTS[((index % n) + n) % n];
}

/** One default line: the text plus the `index % 5` tint and the shared `edge`. */
export function angerPlateLineAt(text: string, index: number): AngerPlateLine {
  return { text, ...angerPlateTintFor(index), edge: ANGER_PLATE_EDGE };
}

/** Every line for a list of texts, colours cycling through the five shipped schemes (rows 6–8 included). */
export function expandAngerPlateLines(texts: readonly string[]): AngerPlateLine[] {
  return texts.slice(0, ANGER_PLATE_CONTENT.maxLines).map((text, index) => angerPlateLineAt(text, index));
}

/** The default rows for a locale (5 today), for the first render, before any override exists. */
export function angerPlateDefaultLines(locale: string): AngerPlateLine[] {
  return expandAngerPlateLines(angerPlateDefaultTexts(locale));
}

/**
 * The full default row at `index`, including rows 6–8. There is no sixth shipped sentence, so the
 * text cycles the locale's five defaults (duplicates are legal in this model) while the colours keep
 * cycling by position. Used only to fill a row that cannot be read — never to invent a colour.
 */
export function angerPlateDefaultLineAt(locale: string, index: number): AngerPlateLine {
  const texts = angerPlateDefaultTexts(locale);
  return angerPlateLineAt(texts[index % texts.length], index);
}

export function isAngerPlateHex(value: string): boolean {
  return ANGER_PLATE_HEX_PATTERN.test(value);
}

/** What a stored text becomes after trimming, and why it may be unusable. */
export interface AngerPlateTextCheck {
  text: string;
  ok: boolean;
  reason?: 'empty' | 'too-long' | 'control';
}

/** Trim, then enforce 1–16 Unicode code points and a single line (no controls). */
export function checkAngerPlateText(raw: string): AngerPlateTextCheck {
  const text = String(raw ?? '').trim();
  if (text.length === 0) return { text, ok: false, reason: 'empty' };
  if ([...text].length > ANGER_PLATE_CONTENT.maxTextCodepoints) return { text, ok: false, reason: 'too-long' };
  if ([...text].some((ch) => /\p{Cc}/u.test(ch))) return { text, ok: false, reason: 'control' };
  return { text, ok: true };
}

/** The first thing wrong with a stored row, or `null`. Duplicate texts are allowed by design. */
export function angerPlateLineProblem(line: Partial<AngerPlateLine>): string | null {
  const check = checkAngerPlateText(line.text ?? '');
  if (!check.ok) return `text: ${check.reason}`;
  for (const key of ANGER_PLATE_COLOR_KEYS) {
    if (!isAngerPlateHex(String(line[key] ?? ''))) return `${key}: not #RRGGBB`;
  }
  return null;
}

/** The first thing wrong with a locale's override, or `null`. */
export function angerPlateLocaleProblem(lines: readonly Partial<AngerPlateLine>[]): string | null {
  if (lines.length < ANGER_PLATE_CONTENT.minLines || lines.length > ANGER_PLATE_CONTENT.maxLines) {
    return `line count ${lines.length} outside ${ANGER_PLATE_CONTENT.minLines}..=${ANGER_PLATE_CONTENT.maxLines}`;
  }
  for (const [index, line] of lines.entries()) {
    const problem = angerPlateLineProblem(line);
    if (problem) return `line ${index + 1}: ${problem}`;
  }
  return null;
}

/**
 * The effective rows for a locale: the repair path every reader (the plate, the menu preview, the
 * future editor) shares, so a hand-edited `settings.json` can never paint a broken row.
 *
 *   - no override (or one whose line count is outside 3–8): the default rows;
 *   - any unusable **text**: the whole override is rejected — there is no default sentence for an
 *     arbitrary position beyond the five, so per-row text repair would invent content;
 *   - an invalid **colour**: that row only becomes the default row at its position (rows 6–8 cycle
 *     the five shipped texts and colours; no new colour is ever introduced).
 *
 * Duplicate texts are kept: the row model allows them, and `poolEntries` (task B) will key on the row,
 * not on `poolLines(text).indexOf(text)`.
 */
export function resolveAngerPlateLines(
  locale: string,
  override?: readonly Partial<AngerPlateLine>[] | null,
): AngerPlateLine[] {
  const defaults = angerPlateDefaultLines(locale);
  if (!override || override.length === 0) return defaults;
  if (angerPlateLocaleProblem(override)?.startsWith('line count')) return defaults;
  // No default sentence exists for an arbitrary position beyond the five, so a bad *text* rejects
  // the whole override instead of inventing one. A bad colour is repaired row by row below.
  if (override.some((line) => !checkAngerPlateText(line.text ?? '').ok)) return defaults;
  return override.map((line, index) => {
    const text = checkAngerPlateText(line.text ?? '');
    const colorsOk = ANGER_PLATE_COLOR_KEYS.every((key) => isAngerPlateHex(String(line[key] ?? '')));
    if (!colorsOk) return angerPlateDefaultLineAt(locale, index);
    return {
      text: text.text,
      fillSolid: String(line.fillSolid),
      edge: String(line.edge),
      hardEdge: String(line.hardEdge),
      glow: String(line.glow),
      extrudeFrom: String(line.extrudeFrom),
      extrudeTo: String(line.extrudeTo),
    };
  });
}
