/**
 * Locks the surface this fork borrows from files upstream owns (MERGE_PLAYBOOK.md §5).
 *
 *   node scripts/test-compat-surface.mjs
 *
 * `test-local-customizations.mjs` locks *existence* (marker budgets, barrel singleness, CRLF),
 * and `test-orca-bridge-contract.mjs` locks the plugin↔adapter wire. Neither can see the failure
 * mode that costs the most after a merge: upstream renames a DOM class, a Rust helper or an
 * exported TS symbol, everything still compiles, and the local feature simply stops working.
 *
 * Every assertion reads a file as text — no build, no network, no app. When one goes red the fix
 * is NOT to patch the upstream hot file: add a thin shim under `src/local/` or
 * `src-tauri/src/local/` that maps the new name onto the old meaning, so the call site stays one
 * line (MERGE_PLAYBOOK.md §5.2). Update this file only when the dependency is deliberately
 * dropped.
 *
 * Four categories, matching the playbook's dependency table:
 *   1. TS symbols      — compile errors, caught by tsc, listed here so the pairing is explicit
 *   2. DOM / CSS       — silent failure (bubble not clickable / styling gone)
 *   3. event JSON keys — silent failure (bubble stops updating)
 *   4. Rust interfaces — compile errors, plus the local call sites that must keep resolving
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `上游契约漂移：${what} —— 按 MERGE_PLAYBOOK.md §5.2 在 src/local/ 或 src-tauri/src/local/ 加 shim，不要改上游热文件`;

/* ── 1. TS symbols: the upstream hot file must keep calling our barrel ───────────────────── */

test('agentCompanion.ts still imports every local symbol it drives the bubble stack with', () => {
  const hot = read('src/agentCompanion.ts');
  const barrel = read('src/local/index.ts');

  const importLine = hot.match(/import\s*\{([^}]*)\}\s*from\s*'\.\/local'/);
  assert.ok(importLine, lost("agentCompanion.ts 不再从 './local' 导入（barrel 那一行被上游吃掉）"));

  const names = importLine[1]
    .split(',')
    .map((raw) => raw.trim())
    .filter((raw) => raw && !raw.startsWith('type '))
    .map((raw) => raw.split(/\s+as\s+/)[0].trim());

  // The bubble stack is driven through exactly these; losing one silently disables a feature.
  for (const required of [
    'bubbleOrderChanged',
    'bubblePillView',
    'collectBubblePills',
    'phaseHintText',
    'selectBubbleEvictionKey',
    'selectVisiblePills',
    'createPhaseTicker',
    'localGuardEvent',
    'localAfterBubbleShown',
    'MAX_PILLS_PER_WORKSPACE',
  ]) {
    assert.ok(names.includes(required), lost(`agentCompanion.ts 的导入里没有 ${required}`));
  }
  for (const name of names) {
    const exported =
      new RegExp(`export\\s+(?:function|const|class|type|interface)\\s+${name}\\b`).test(barrel) ||
      new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*(?:from|;)`).test(barrel);
    assert.ok(exported, lost(`src/local/index.ts 不再导出 ${name}`));
  }
});

test('src/local/strings.ts still finds the locale getter it borrows from upstream i18n', () => {
  assert.ok(
    /export\s+function\s+getActiveLocale\b/.test(read('src/i18n.ts')),
    lost('src/i18n.ts 不再导出 getActiveLocale'),
  );
  assert.match(read('src/local/strings.ts'), /import\s*\{[^}]*getActiveLocale[^}]*\}\s*from\s*'\.\.\/i18n'/, lost('strings.ts 不再从 ../i18n 取 getActiveLocale'));
});

/* ── 2. DOM / CSS: the bubble itself is the contract ─────────────────────────────────────── */

test('the bubble DOM contract upstream renders and we decorate still holds', () => {
  const hot = read('src/agentCompanion.ts');
  const ui = read('src/local/bubbleUi.ts');
  const css = read('src/local/overrides.css');

  // Our CSS + overrides attach to these; upstream renaming the class makes every pill plain.
  assert.match(hot, /className\s*=\s*'agent-bubble'/, lost("agentCompanion.ts 不再生成 class 'agent-bubble'"));
  assert.ok(ui.includes("'.agent-bubble'"), lost("bubbleUi.ts 不再用 '.agent-bubble' 定位气泡"));

  // Click-to-jump: we set the attribute, upstream's render loop must keep emitting the element.
  assert.match(hot, /dataset\.jumpKey/, lost('agentCompanion.ts 不再写 dataset.jumpKey'));
  assert.match(ui, /JUMP_KEY_ATTR\s*=\s*'jumpKey'/, lost("bubbleUi.ts 的 JUMP_KEY_ATTR 变了"));
  assert.ok(css.includes('data-jump-key'), lost('overrides.css 不再给 data-jump-key 指针样式'));
  assert.ok(css.includes("data-jump-feedback='jumped'"), lost('overrides.css 不再有 jumped 回执样式'));
  assert.match(ui, /dataset\.jumpFeedback/, lost('bubbleUi.ts 不再写 dataset.jumpFeedback'));

  // The hit-rect maths normalize against the stage element by id.
  assert.ok(ui.includes("getElementById('pet-stage')"), lost("bubbleUi.ts 不再用 #pet-stage 取坐标系"));
  assert.match(read('index.html'), /id="pet-stage"/, lost('index.html 不再有 #pet-stage'));
});

/* ── 3. Event JSON keys: the bridge's wire the adapter reads ─────────────────────────────── */

test('the adapter still reads the Orca event keys the bridge actually sends', () => {
  const adapter = read('src-tauri/src/orca.rs');
  const sender = read('orca-plugin/kurocat-bridge/src/kurocat.ts');

  for (const key of ['state', 'paneKey', 'terminalId', 'outcome', 'mainAgentState', 'ts']) {
    assert.ok(adapter.includes(`"${key}"`), lost(`orca.rs 不再读事件字段 "${key}"`));
  }
  // Every adapter-read key must exist on the plugin's wire type, in one spelling.
  assert.ok(sender.includes('mainAgentState'), lost('桥不再转发 mainAgentState'));
  const wire = sender.match(/export interface KurocatEvent\s*\{([\s\S]*?)\n\}/);
  assert.ok(wire, lost('kurocat.ts 里找不到 KurocatEvent'));
  for (const key of ['state', 'paneKey', 'terminalId', 'outcome', 'ts']) {
    assert.ok(new RegExp(`\\b${key}\\??:`).test(wire[1]), lost(`KurocatEvent 不再声明 ${key}`));
  }
});

/* ── 4. Rust interfaces: what local/* calls into upstream modules ────────────────────────── */

test('every upstream Rust interface our local code calls is still exported where we call it', () => {
  // [owning module, signature fragment, the file on our side that must keep resolving it]
  // Verified 2026-12-11: local/*.rs borrows only obs; the Orca bridge borrows app_data_dir and
  // sha256_hex from mcp.rs (both via local/orca_bridge_install.rs); the menu's setup text borrows resolve_locale_tag from lib.rs.
  const surface = [
    ['src-tauri/src/obs.rs', 'pub fn has_clients', 'src-tauri/src/local/obs_gate.rs'],
    ['src-tauri/src/obs.rs', 'pub fn broadcast_raw', 'src-tauri/src/local/obs_gate.rs'],
    ['src-tauri/src/config.rs', 'pub fn app_data_dir', 'src-tauri/src/local/orca_bridge_install.rs'],
    ['src-tauri/src/updater.rs', 'fn sha256_hex', 'src-tauri/src/local/orca_bridge_install.rs'],
    ['src-tauri/src/mcp.rs', 'pub(crate) fn post_loopback_json', 'src-tauri/src/local/orca_bridge_install.rs'],
    ['src-tauri/src/mcp.rs', 'pub(crate) fn ask_broker', 'src-tauri/src/local/decision_mcp.rs'],
    ['src-tauri/src/mcp.rs', 'pub(crate) fn parse_ask_request', 'src-tauri/src/local/decision_mcp.rs'],
    ['src-tauri/src/mcp.rs', 'pub(crate) fn post_loopback_json_with_response', 'src-tauri/src/local/decision_mcp.rs'],
    ['src-tauri/src/i18n.rs', 'pub fn resolve_locale_tag', 'src-tauri/src/lib.rs'],
  ];

  for (const [module, signature, caller] of surface) {
    assert.ok(read(module).includes(signature), lost(`${module} 不再提供 ${signature}`));
    const fn = signature.split('fn ')[1].trim();
    assert.ok(
      read(caller).includes(`${fn}(`),
      lost(`${caller} 里已经没有对 ${fn}() 的调用 —— 依赖面变了就该更新这份清单`),
    );
  }
});

/* ── the i18n divergence that has no account in the trade-off table yet ─────────────────── */

test('the i18n semantics this fork added are still the ones resolve_locale_tag leans on', () => {
  const i18n = read('src-tauri/src/i18n.rs');
  for (const symbol of ['locale_base', 'is_locale_unset', 'LocaleProbe', 'resolve_locale_tag']) {
    assert.ok(i18n.includes(symbol), lost(`i18n.rs 里的 ${symbol} 不见了`));
  }
  // The probe order is the actual behaviour: an explicit env var must win over the OS default.
  assert.match(
    i18n,
    /fn\s+is_locale_unset/,
    lost('i18n.rs 的 is_locale_unset 判定没了 —— C.UTF-8 会再次被当成英文（见 9ce1bf0）'),
  );
});
