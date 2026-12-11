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
  const hit = table[locale];
  if (hit) return hit;
  // An unsupported locale tag still resolves to something readable: Chinese for
  // any `zh-*` variant we do not ship, English for everything else.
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
 * The four plates the keyboard glow shows (`src/local/keyboardGlow.ts`).
 *
 * These are JoJo sound and move names, not UI copy: the owner's reference panel writes them in
 * katakana on purpose, so every locale keeps the same panel text. The table is still keyed by
 * locale, so one language can be retitled later without touching the effect or the other eight.
 */
const GLOW_LABELS: Record<string, { max: string; cry: string; burst: string; menacing: string }> = {
  'zh-CN': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'zh-TW': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'en-US': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'ja-JP': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'ko-KR': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'de-DE': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'es-ES': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'pt-BR': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
  'ru-RU': { max: 'LV.3 MAX!', cry: 'キィイン!!', burst: '極・限界突破!!', menacing: 'ゴゴゴ…' },
};

/** The keyboard glow's four plates, resolved for the active locale. */
export function keyboardGlowLabels(
  locale: string = getActiveLocale(),
): { max: string; cry: string; burst: string; menacing: string } {
  const hit = GLOW_LABELS[locale];
  if (hit) return hit;
  // Same fallback rule as `pick`: Chinese for any `zh-*`, English for everything else.
  return locale.toLowerCase().startsWith('zh') ? GLOW_LABELS['zh-CN'] : GLOW_LABELS['en-US'];
}
