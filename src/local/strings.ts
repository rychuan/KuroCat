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
 * The shout baked into the anger plate. The owner picked the Japanese lettering for the design
 * itself, so every CJK catalog keeps it; the rest of the world gets a Latin line in the same
 * font stack (Hiragino/PingFang carry it fine) instead of kanji they cannot read.
 */
const ANGER_PLATE_TEXT: Record<string, string> = {
  'zh-CN': '極・限界突破!!',
  'zh-TW': '極・限界突破!!',
  'ja-JP': '極・限界突破!!',
  'en-US': 'LIMIT BREAK!!',
};

/** The plate's lettering, keyed by the resolved locale. */
export function angerPlateText(locale: string = getActiveLocale()): string {
  return pick(ANGER_PLATE_TEXT, locale);
}

/**
 * The anger plate's menu copy (`menu.html`, the 「表情互动」 card): the switch's label, the two rows'
 * labels and the intensity tiers' three names.
 *
 * `angerPlateLabel` instead of `data-i18n` on purpose — a `data-i18n` key would have to exist in all
 * nine `locales/*.json`, which upstream rewrites wholesale every release. `menu.html` therefore ships
 * empty `<span data-anger-plate-text="…">` placeholders and `menuMain.ts` fills them from here, the
 * same way the 「Orca 桥」 button's hint is filled.
 */
export type AngerPlateLabelKey = 'title' | 'scale' | 'shake' | 'low' | 'mid' | 'high';

const ANGER_PLATE_LABELS: Record<string, Record<AngerPlateLabelKey, string>> = {
  'zh-CN': { title: '生气字牌', scale: '尺寸', shake: '强度', low: '低', mid: '中', high: '高' },
  'zh-TW': { title: '生氣字牌', scale: '尺寸', shake: '強度', low: '低', mid: '中', high: '高' },
  'en-US': { title: 'Anger sign', scale: 'Size', shake: 'Intensity', low: 'Low', mid: 'Mid', high: 'High' },
  'ja-JP': { title: '怒りの看板', scale: 'サイズ', shake: '強さ', low: '弱', mid: '中', high: '強' },
  'ko-KR': { title: '화남 팻말', scale: '크기', shake: '강도', low: '약', mid: '중', high: '강' },
  'de-DE': { title: 'Wut-Schild', scale: 'Größe', shake: 'Stärke', low: 'Niedrig', mid: 'Mittel', high: 'Hoch' },
  'es-ES': { title: 'Cartel de enfado', scale: 'Tamaño', shake: 'Intensidad', low: 'Baja', mid: 'Media', high: 'Alta' },
  'pt-BR': { title: 'Placa de raiva', scale: 'Tamanho', shake: 'Intensidade', low: 'Baixa', mid: 'Média', high: 'Alta' },
  'ru-RU': { title: 'Табличка злости', scale: 'Размер', shake: 'Сила', low: 'Низкая', mid: 'Средняя', high: 'Высокая' },
};

/** One of the plate's six menu labels, keyed by the resolved locale. */
export function angerPlateLabel(key: AngerPlateLabelKey, locale: string = getActiveLocale()): string {
  const table = pickValue(ANGER_PLATE_LABELS, locale);
  return table[key] ?? ANGER_PLATE_LABELS['en-US'][key];
}

/**
 * The two plate rows' tooltips — what 「尺寸」 and 「强度」 actually do. They ride the `title`
 * attribute (an attribute cannot carry a `data-i18n` lookup, and a long sentence does not belong in
 * the ten-character label slot), yet the copy still lives here rather than in `locales/*.json`, for
 * the same reason as the labels above: upstream rewrites all nine catalogs on most releases.
 *
 * `zh-CN` is the owner's own wording, verbatim. A long sentence is only worth translating where the
 * menu's audience reads it, so `zh-TW` and `en-US` carry the translation and every other catalog
 * falls back to `en-US` — through the same `pickValue` fallback the labels use.
 */
export type AngerPlateHintKey = 'scale' | 'shake';

const ANGER_PLATE_HINTS: Record<string, Partial<Record<AngerPlateHintKey, string>>> = {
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

/** One of the two rows' tooltips, keyed by the resolved locale. */
export function angerPlateHint(key: AngerPlateHintKey, locale: string = getActiveLocale()): string {
  const table = pickValue(ANGER_PLATE_HINTS, locale) ?? {};
  return table[key] ?? ANGER_PLATE_HINTS['en-US'][key] ?? '';
}
