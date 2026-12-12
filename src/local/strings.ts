/**
 * LOCAL FORK strings — text this fork adds on top of upstream, kept out of
 * `locales/*.json` on purpose.
 *
 * Upstream rewrites all nine locale files in one sweep on most releases, so
 * every key we add there is a merge conflict on a file we otherwise never
 * touch. Strings that only this fork needs therefore live here: a plain table
 * keyed by the resolved locale, with Chinese/English as the fallback instead of
 * an English-only one (the pet's own audience reads both).
 *
 * Pattern for anything added later: add a small exported function, key it by
 * the resolved locale, always provide a `zh-CN` and an `en-US` entry, and call
 * it from the one or two places that need it — never from a `data-i18n`
 * attribute, which would look the key up in the catalogs again.
 *
 * See LOCAL_FORK.md; `scripts/test-local-customizations.mjs` fails if an Orca
 * key reappears in `locales/`.
 */

import { getActiveLocale } from '../i18n';
import { ANGER_PLATE_TIMING, angerPlateLine, setAngerPlateTextSource } from './angerPlate';

/** `Orca 桥` — the tooltip/hint on the menu's "copy the Orca bridge setup" button. */
const ORCA_BRIDGE_LABEL: Record<string, string> = {
  'zh-CN': 'Orca 桥',
  'zh-TW': 'Orca 橋',
  'en-US': 'Orca bridge',
  'ja-JP': 'Orca ブリッジ',
  'ko-KR': 'Orca 브리지',
  'de-DE': 'Orca-Brücke',
  'es-ES': 'Puente Orca',
  'pt-BR': 'Ponte Orca',
  'ru-RU': 'Мост Orca',
};

function pick(table: Record<string, string>, locale: string): string {
  return pickValue(table, locale)
}

/**
 * The same fallback as `pick`, for a table whose values are objects: an unsupported tag still
 * resolves to something readable (Chinese for any `zh-*` variant we do not ship, English for
 * everything else) rather than to `undefined`.
 */
function pickValue<T>(table: Record<string, T>, locale: string): T {
  const hit = table[locale];
  if (hit) return hit;
  return locale.toLowerCase().startsWith('zh') ? table['zh-CN'] : table['en-US'];
}

/**
 * `自动` — the headphone row's `auto` pill. Upstream called it "游戏自动"; this fork made `auto`
 * follow music and video as well, so the label says nothing about games either way.
 */
const HEADPHONE_AUTO_LABEL: Record<string, string> = {
  'zh-CN': '自动',
  'zh-TW': '自動',
  'en-US': 'Auto',
  'ja-JP': '自動',
  'ko-KR': '자동',
  'de-DE': 'Auto',
  'es-ES': 'Auto',
  'pt-BR': 'Auto',
  'ru-RU': 'Авто',
};

/** Label for the headphones `auto` pill, which this fork redefines as media playback. */
export function headphoneAutoLabel(locale: string = getActiveLocale()): string {
  return pick(HEADPHONE_AUTO_LABEL, locale);
}

/** Hint text for the menu's Orca bridge button. */
export function orcaBridgeLabel(locale: string = getActiveLocale()): string {
  return pick(ORCA_BRIDGE_LABEL, locale);
}

/**
 * The shouts the plate rotates through (round 36), keyed by the resolved locale, in rotation order.
 * The owner picked the Japanese lettering for the design itself, so every CJK catalog keeps it; the
 * rest of the world gets Latin lines in the same font stack (Hiragino/PingFang carry them fine)
 * instead of kanji they cannot read.
 *
 * The **first** line of each list is the one the plate had before the pool existed, so the first
 * outburst after launch is byte-identical to round 35. Every line of a list was chosen to set at
 * nearly the type size of that first one (within 3 % for the CJK lists, within 9 % for the Latin one,
 * measured on the real face): the bake fits the line to its canvas, so a shorter line is set larger
 * and a longer one smaller.
 *
 * The lines other than the first are placeholders this fork drafted — the owner has not chosen them.
 */
const ANGER_PLATE_TEXTS: Record<string, readonly string[]> = {
  'zh-CN': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'zh-TW': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'ja-JP': ['極・限界突破!!', '激・逆鱗爆発!!', '怒・限界超過!!', '激・瞬間沸騰!!', '怒・我慢限界!!'],
  'en-US': ['LIMIT BREAK!!', 'HAD ENOUGH!!', 'TEMPER LOST!!', 'I HAVE HAD IT!!', 'DO NOT MASH!!!'],
};

/** Every line the plate may shout, in rotation order, keyed by the resolved locale. */
function angerPlateTexts(locale: string): readonly string[] {
  return pickValue(ANGER_PLATE_TEXTS, locale);
}

/**
 * The plate's lettering for the next shout, keyed by the resolved locale: the line of the pool that
 * is next in the rotation. Which one that is belongs to the plate (`angerPlateLine`, which moves on
 * every time a plate is hidden), so the engine can keep asking for it every frame of a shout and get
 * the same answer until the shout is over.
 */
export function angerPlateText(locale: string = getActiveLocale()): string {
  const lines = angerPlateTexts(locale);
  return lines[angerPlateLine() % lines.length];
}

// Hand the pool to the plate (round 36): it bakes every line ahead of time, one per idle slice.
setAngerPlateTextSource(() => angerPlateTexts(getActiveLocale()));

/**
 * The anger plate's menu copy (`menu.html`, the 「表情互动」 card): the switch's label, the three rows'
 * labels ('hold' is round 29's 「持续」 row, 's2'/'s3'/'s5' its three tiers) and the intensity tiers'
 * three names.
 *
 * `angerPlateLabel` instead of `data-i18n` on purpose — a `data-i18n` key would have to exist in all
 * nine `locales/*.json`, which upstream rewrites wholesale every release. `menu.html` therefore ships
 * empty `<span data-anger-plate-text="…">` placeholders and `menuMain.ts` fills them from here, the
 * same way the 「Orca 桥」 button's hint is filled.
 */
export type AngerPlateLabelKey = 'title' | 'scale' | 'shake' | 'hold' | 'low' | 'mid' | 'high' | 's2' | 's3' | 's5';

const ANGER_PLATE_LABELS: Record<string, Record<AngerPlateLabelKey, string>> = {
  'zh-CN': { title: '生气字牌', scale: '尺寸', shake: '强度', hold: '持续', low: '低', mid: '中', high: '高', s2: '2s', s3: '3s', s5: '5s' },
  'zh-TW': { title: '生氣字牌', scale: '尺寸', shake: '強度', hold: '持續', low: '低', mid: '中', high: '高', s2: '2s', s3: '3s', s5: '5s' },
  'en-US': { title: 'Anger sign', scale: 'Size', shake: 'Intensity', hold: 'Duration', low: 'Low', mid: 'Mid', high: 'High', s2: '2s', s3: '3s', s5: '5s' },
  'ja-JP': { title: '怒りの看板', scale: 'サイズ', shake: '強さ', hold: '表示', low: '弱', mid: '中', high: '強', s2: '2s', s3: '3s', s5: '5s' },
  'ko-KR': { title: '화남 팻말', scale: '크기', shake: '강도', hold: '지속', low: '약', mid: '중', high: '강', s2: '2s', s3: '3s', s5: '5s' },
  'de-DE': { title: 'Wut-Schild', scale: 'Größe', shake: 'Stärke', hold: 'Dauer', low: 'Niedrig', mid: 'Mittel', high: 'Hoch', s2: '2s', s3: '3s', s5: '5s' },
  'es-ES': { title: 'Cartel de enfado', scale: 'Tamaño', shake: 'Intensidad', hold: 'Duración', low: 'Baja', mid: 'Media', high: 'Alta', s2: '2s', s3: '3s', s5: '5s' },
  'pt-BR': { title: 'Placa de raiva', scale: 'Tamanho', shake: 'Intensidade', hold: 'Duração', low: 'Baixa', mid: 'Média', high: 'Alta', s2: '2s', s3: '3s', s5: '5s' },
  'ru-RU': { title: 'Табличка злости', scale: 'Размер', shake: 'Сила', hold: 'Время', low: 'Низкая', mid: 'Средняя', high: 'Высокая', s2: '2s', s3: '3s', s5: '5s' },
};

/** One of the plate's menu labels, keyed by the resolved locale. */
export function angerPlateLabel(key: AngerPlateLabelKey, locale: string = getActiveLocale()): string {
  const table = pickValue(ANGER_PLATE_LABELS, locale);
  return table[key] ?? ANGER_PLATE_LABELS['en-US'][key];
}

/**
 * The three rows' tooltips — what 「尺寸」, 「强度」 and 「持续」 actually do. They ride the `title`
 * attribute (an attribute cannot carry a `data-i18n` lookup, and a long sentence does not belong in
 * the ten-character label slot), yet the copy still lives here rather than in `locales/*.json`, for
 * the same reason as the labels above: upstream rewrites all nine catalogs on most releases.
 *
 * `zh-CN` is the owner's own wording, verbatim. A long sentence is only worth translating where the
 * menu's audience reads it, so `zh-TW` and `en-US` carry the translation and every other catalog
 * falls back to `en-US` — through the same `pickValue` fallback the labels use.
 *
 * `hold` is the one hint that is **computed**, because the row's three answers are hold segments and a
 * fixed 「3 秒」 sentence would be a lie on the 2 s and 5 s buttons. The sentence names both numbers —
 * the hold and the lifetime — so nobody reads 「3 秒」 as 「3 秒 in total」: the 220 ms pop and the 260 ms
 * fade are fixed feel, and the arithmetic is taken from `ANGER_PLATE_TIMING` rather than retyped.
 */
export type AngerPlateHintKey = 'scale' | 'shake' | 'hold';

const ANGER_PLATE_HINTS: Record<string, Partial<Record<'scale' | 'shake', string>>> = {
  'zh-CN': {
    scale: '相对倍率，1.0 = 跟随宠物大小（会按窗口与猫脸自动钳制）',
    shake: '只影响入场抖动与放大过冲；不改字号、字距与停留时间',
  },
  'zh-TW': {
    scale: '相對倍率，1.0 = 跟隨寵物大小（會依視窗與貓臉自動鉗制）',
    shake: '只影響入場抖動與放大過衝；不改字號、字距與停留時間',
  },
  'en-US': {
    scale: "Relative multiplier: 1.0 follows the pet's size (auto-clamped to the window and the cat's face)",
    shake: 'Only the entrance shake and the pop overshoot change; font size, letter spacing and hold time stay put',
  },
};

/**
 * 「持续」's tooltip, per locale, from the two numbers that make it: `holdSec` (the hold) and
 * `totalSec` (hold + the fixed pop + fade). Same fallback as the labels: `zh-TW` and `en-US` are
 * translated, everything else reads `en-US`.
 */
const ANGER_PLATE_HOLD_HINTS: Record<
  string,
  (holdSec: string, popSec: string, fadeSec: string, totalSec: string) => string
> = {
  'zh-CN': (hold, pop, fade, total) => `停留 ${hold} 秒；加上弹入 ${pop}s 与淡出 ${fade}s，总 ${total} 秒`,
  'zh-TW': (hold, pop, fade, total) => `停留 ${hold} 秒；加上彈入 ${pop}s 與淡出 ${fade}s，總 ${total} 秒`,
  'en-US': (hold, pop, fade, total) => `Holds for ${hold}s; plus a ${pop}s pop-in and a ${fade}s fade-out, ${total}s in total`,
};

/** `2` → `2`, `3.0` → `3` — the row's tiers are whole seconds, and 「停留 3.0 秒」 reads like a measurement. */
function wholeSeconds(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * One of the three rows' tooltips, keyed by the resolved locale.
 *
 * `holdSec` only matters for `'hold'` and defaults to the shipped 3 s, so a caller that only wants a
 * static row can ignore it.
 */
export function angerPlateHint(
  key: AngerPlateHintKey,
  locale: string = getActiveLocale(),
  holdSec?: number,
): string {
  if (key === 'hold') {
    const hold = Number.isFinite(holdSec) ? (holdSec as number) : 3;
    // Both remaining segments come from the timing table, not from the copy: retuning the pop in
    // `angerPlate.ts` cannot leave this sentence describing the old one.
    const pop = ANGER_PLATE_TIMING.popMs / 1000;
    const fade = ANGER_PLATE_TIMING.fadeMs / 1000;
    const build = pickValue(ANGER_PLATE_HOLD_HINTS, locale) ?? ANGER_PLATE_HOLD_HINTS['en-US'];
    return build(
      wholeSeconds(hold),
      pop.toFixed(2),
      fade.toFixed(2),
      (hold + pop + fade).toFixed(2),
    );
  }
  const table = pickValue(ANGER_PLATE_HINTS, locale) ?? {};
  return table[key] ?? ANGER_PLATE_HINTS['en-US'][key] ?? '';
}

/**
 * The size readout's tooltip when the window could not give the slider what it asked for (round 33).
 *
 * The slider goes to 1.4× but a typical window tops out near 1.25×; past that, the plate is silently
 * scaled down (`plateScaleFit`). The readout then shows the size that is really on screen, and this
 * sentence — which only appears then — says why. Both numbers come from the measurement, so the two
 * can never disagree with the pet. Same three-catalog policy as the hints above.
 *
 * @param shown What the plate is really drawn at (`fit.scale`).
 * @param requested What the slider is set to (`fit.requested`).
 */
const ANGER_PLATE_CLAMPED_HINTS: Record<string, (shown: string, requested: string) => string> = {
  'zh-CN': (shown, requested) => `当前窗口最多显示到 ${shown}（你设的是 ${requested}，已自动缩小）`,
  'zh-TW': (shown, requested) => `目前視窗最多顯示到 ${shown}（你設的是 ${requested}，已自動縮小）`,
  'en-US': (shown, requested) => `This window shows it at ${shown} at most; you set ${requested}, so it is scaled down`,
};

/** `angerPlateClampedHint(1.25, 1.4)` → the readout's tooltip for a clamped plate. */
export function angerPlateClampedHint(shown: number, requested: number, locale: string = getActiveLocale()): string {
  const build = pickValue(ANGER_PLATE_CLAMPED_HINTS, locale) ?? ANGER_PLATE_CLAMPED_HINTS['en-US'];
  return build(shown.toFixed(2).replace(/(\.\d)0$/, '$1'), requested.toFixed(2).replace(/(\.\d)0$/, '$1'));
}
