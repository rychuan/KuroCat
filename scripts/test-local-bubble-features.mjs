/**
 * Locks the five bubble features this fork adds on top of upstream's agent pills.
 *
 *   node scripts/test-local-bubble-features.mjs
 *
 * Each feature has a home of its own — `src/localBubblePolicy.ts` for the rules,
 * `src/localBubbleUi.ts` for the DOM, `src-tauri/src/local_*.rs` for the native half — and only a
 * one-line call site inside the upstream hot files. The tests below lock BOTH halves: the rule
 * itself (pure functions, loaded straight from the `.ts` sources) and the call site (read as text,
 * because a merge can drop a line without breaking a type).
 *
 * See LOCAL_FORK.md for the merge table this mirrors.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  bubbleTooltipText,
  jumpTargetOf,
  stackHitRect,
} from '../src/localBubbleUi.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `本地气泡定制丢了：${what}`;

// ---------------------------------------------------------------- 1. hover + click

test('a clipped pill explains itself in full on hover', () => {
  // The pill is one 8.5px nowrap line, so the tooltip is the only place the whole sentence fits.
  assert.equal(
    bubbleTooltipText({ label: 'sockeye', text: 'Bash 中… · 2m' }),
    'sockeye · Bash 中… · 2m',
  );
  assert.equal(bubbleTooltipText({ label: '', text: 'Bash 中…' }), 'Bash 中…');
  assert.equal(bubbleTooltipText({ label: 'sockeye', text: '' }), 'sockeye');
  // A merged group says how many sessions it stands for, and the cost pill keeps its own line.
  assert.equal(
    bubbleTooltipText({ label: 'sockeye', text: 'Bash 中…', meta: '¥0.0012 · 缓存 83%', count: 3 }),
    'sockeye · Bash 中…\n共 3 个会话\n¥0.0012 · 缓存 83%',
  );
  // The label is not repeated when the text already starts with it (upstream groups do that).
  assert.equal(bubbleTooltipText({ label: 'sockeye', text: 'sockeye · 写代码中' }), 'sockeye · 写代码中');
  assert.equal(bubbleTooltipText({}), '', 'an empty pill has an empty tooltip');
});

test('a pill names the session a click should raise', () => {
  assert.deepEqual(
    jumpTargetOf({ jumpKey: 'term_abc', tip: 'sockeye · Bash 中…' }),
    { sessionKey: 'term_abc', tip: 'sockeye · Bash 中…' },
  );
  assert.deepEqual(jumpTargetOf({ jumpKey: '  term_x  ' }), { sessionKey: 'term_x', tip: '' });
  assert.equal(jumpTargetOf({ jumpKey: '' }), null, 'a pill with no handle is not clickable');
  assert.equal(jumpTargetOf({}), null);
  assert.equal(jumpTargetOf(null), null);
});

test('the reported hit box is normalized to the pet stage', () => {
  const stage = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 400, height: 300 }) };
  const host = { getBoundingClientRect: () => ({ left: 200, top: 200, width: 200, height: 60 }) };
  assert.deepEqual(stackHitRect(host, stage), [0.25, 0, 0.5, 0.2]);
  // No stage element (OBS source, early boot): fall back to the viewport frame.
  assert.deepEqual(stackHitRect(host, null), [200, 200, 200, 60]);
  // A hidden stack measures zero and must claim nothing at all.
  const hidden = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }) };
  assert.equal(stackHitRect(hidden, stage), null);
  assert.equal(stackHitRect(null, stage), null);
});

test('the pill, not the stack, takes the mouse back from click-through', () => {
  const css = read('src/local-overrides.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(
    css,
    /\.agent-bubble\s*\{[^}]*pointer-events:\s*auto/,
    lost('local-overrides.css 没有为 .agent-bubble 恢复 pointer-events: auto'),
  );
  // Upstream keeps the stack itself transparent to clicks: the gaps must stay click-through.
  const pet = read('src/pet.css');
  assert.match(
    pet,
    /\.agent-bubble-stack\s*\{[^}]*pointer-events:\s*none/,
    lost('上游 .agent-bubble-stack 的 pointer-events: none 被动过了（猫的点击穿透会坏）'),
  );

  // The native hit test may only stop being click-through over the reported box.
  const lib = read('src-tauri/src/lib.rs');
  assert.match(lib, /^mod local_bubble_hit;$/m, lost('lib.rs 里没有 mod local_bubble_hit'));
  assert.match(
    lib,
    /local_bubble_hit::cursor_over\(rx, ry\)/,
    lost('lib.rs 的穿透判定不再问 local_bubble_hit'),
  );
  assert.match(lib, /local_bubble_hit::set_bubble_hit_rect/, lost('lib.rs 没注册 set_bubble_hit_rect'));
  assert.match(lib, /^mod local_orca_jump;$/m, lost('lib.rs 里没有 mod local_orca_jump'));
  assert.match(lib, /local_orca_jump::local_orca_jump/, lost('lib.rs 没注册 local_orca_jump'));

  // Wiring: delegated once on the stack, never per pill.
  const main = read('src/main.ts');
  assert.match(main, /attachBubbleStack\(agentBubbleEl\)/, lost('main.ts 没有挂上气泡的悬停/点击'));
  assert.match(main, /reportBubbleHitRect\(agentBubbleEl\)/, lost('main.ts 不再上报气泡堆的命中框'));
  const ui = read('src/localBubbleUi.ts');
  assert.match(ui, /addEventListener\('click'/, lost('localBubbleUi.ts 没有点击处理'));
  assert.match(ui, /closest\?\.\('\.agent-bubble'\)/, lost('localBubbleUi.ts 不是委托式的点击处理'));

  // The render loop only stamps the two attributes the UI needs.
  const companion = read('src/agentCompanion.ts');
  assert.match(companion, /el\.dataset\.jumpKey = g\.sessionKey/, lost('气泡不再带跳转用的会话 key'));
  assert.match(companion, /el\.title = tip/, lost('气泡不再设置悬停全文（title）'));
});
