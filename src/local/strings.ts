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

/**
 * `Alice 分体` / `Alice split` — the fifth keyboard layout, which only this fork ships
 * (see `src/local/keyboards.ts`). Upstream's four layouts have locale keys; ours must not, so the
 * pill's text is set from here.
 */
const LOCAL_KEYBOARD_LABEL: Record<string, string> = {
  'zh-CN': 'Alice 分体',
  'zh-TW': 'Alice 分體',
  'en-US': 'Alice split',
  'ja-JP': 'Alice 分割',
  'ko-KR': 'Alice 분리',
  'de-DE': 'Alice geteilt',
  'es-ES': 'Alice dividido',
  'pt-BR': 'Alice dividido',
  'ru-RU': 'Alice раздельная',
};

/** Label for the headphones `auto` pill, which this fork redefines as media playback. */
export function headphoneAutoLabel(locale: string = getActiveLocale()): string {
  return pick(HEADPHONE_AUTO_LABEL, locale);
}

/** Menu label for the local `alice` keyboard layout (拼写固定为 Alice，其余部分翻译). */
export function localKeyboardLabel(locale: string = getActiveLocale()): string {
  return pick(LOCAL_KEYBOARD_LABEL, locale);
}

/** Hint text for the menu's Orca bridge button. */
export function orcaBridgeLabel(locale: string = getActiveLocale()): string {
  return pick(ORCA_BRIDGE_LABEL, locale);
}
