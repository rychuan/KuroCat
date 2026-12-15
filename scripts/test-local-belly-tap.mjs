/**
 * Round 105: double-click the belly → Edge-Peek.
 *
 * Pure half: the scalar tap tracker, the click-half direction and the quick peek spring.
 * Source half: the engine wiring (immediate single tap, let-offs, no level-up punch) and the
 * shared Rust snap used by both `set_peek_edge` and the post-drag finalizer.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (code) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const { BELLY_TAP, BellyTapTracker, bellyPeekEdge } = await import('../src/local/bellyTap.ts');

test('round 105: 300 ms / 16 px body double-tap boundaries', () => {
  assert.equal(BELLY_TAP.maxIntervalSec, 0.3);
  assert.equal(BELLY_TAP.maxDistancePx, 16);

  const ok = new BellyTapTracker();
  assert.equal(ok.tap(0, 100, 100, 'body', true), false, '第一击就触发了');
  assert.equal(ok.tap(0.299, 115, 100, 'body', true), true, '299ms / 15px 没有触发');
  assert.equal(ok.pending, false, '命中后候选没有清掉');

  const slow = new BellyTapTracker();
  slow.tap(0, 100, 100, 'body', true);
  assert.equal(slow.tap(0.301, 100, 100, 'body', true), false, '301ms 还触发');
  assert.equal(slow.pending, true, '超时后第二击没有成为新候选');

  const far = new BellyTapTracker();
  far.tap(0, 100, 100, 'body', true);
  assert.equal(far.tap(0.2, 117, 100, 'body', true), false, '17px 还触发');

  const edge = new BellyTapTracker();
  edge.tap(0, 100, 100, 'body', true);
  assert.equal(edge.tap(0.3, 116, 100, 'body', true), true, '恰好 300ms / 16px 没有触发');

  for (const zone of ['nose', 'chin', 'head', 'tail', null]) {
    const t = new BellyTapTracker();
    t.tap(0, 100, 100, 'body', true);
    assert.equal(t.tap(0.1, 101, 100, zone, true), false, `${zone} 也配成了双击`);
    assert.equal(t.pending, false, `${zone} 没有清掉候选`);
  }

  const blocked = new BellyTapTracker();
  blocked.tap(0, 100, 100, 'body', true);
  assert.equal(blocked.tap(0.1, 100, 100, 'body', false), false, '不合格状态仍触发');
  assert.equal(blocked.pending, false);
});

test('round 105: the peek side follows the click half of the window (280 → split at 140)', () => {
  assert.equal(bellyPeekEdge(139, 280), 'left');
  assert.equal(bellyPeekEdge(140, 280), 'right');
  assert.equal(bellyPeekEdge(141, 280), 'right');
  assert.equal(bellyPeekEdge(0, 280), 'left');
  assert.equal(bellyPeekEdge(279, 280), 'right');
});

test('round 105: the single body tap keeps its immediate feedback (no delayed replay)', () => {
  const engine = strip(read('src/catEngine3d.ts'));
  const tapStart = engine.indexOf('public onCatTapAtClientPoint(');
  const tapEnd = engine.indexOf('private triggerBellyPeek(', tapStart);
  const tap = engine.slice(tapStart, tapEnd);
  assert.ok(tap.includes('this.applyRemoteTap(zone);'), '单击没有走原来的 applyRemoteTap');
  assert.ok(!tap.includes('setTimeout'), '单击被延迟了');
  const bodyAt = engine.indexOf("} else if (zone === 'body') {");
  const body = engine.slice(bodyAt, bodyAt + 220);
  assert.match(body, /this\.wake\('gentle'\);/, 'body 单击没有立刻 wake');
  assert.match(body, /this\.sSquash\.kick\(0\.55\);/, 'body 单击没有立刻 squash');
  // The first tap is recorded, not swallowed: the tracker call returns false for it.
  assert.ok(
    tap.indexOf('this.bellyTap.tap(') < tap.indexOf('this.applyRemoteTap(zone);'),
    '第一击没有先记录再给反馈',
  );
});

test('round 105: peek let-offs are wired and clear the pending pair', () => {
  const engine = strip(read('src/catEngine3d.ts'));
  const tap = engine.slice(engine.indexOf('public onCatTapAtClientPoint('), engine.indexOf('private triggerBellyPeek('));
  for (const token of [
    '!this.asleep',
    '!this.desk.isGamepadActive()',
    '!this.isDragging',
    "this.currentSkin?.id !== 'naiwa'",
    "this.peekEdge === 'none'",
    'this.boopAmt <= 0.01',
    'this.tailRecoil',
    'this.scruffAmt',
  ]) {
    assert.ok(tap.includes(token), `双击资格没有排除 ${token}`);
  }
  assert.match(engine, /public setDragging\(dragging: boolean, velX = 0\): void \{\s*if \(dragging\) this\.bellyTap\.cancel\(\);/, '拖拽没有取消候选');
  assert.match(engine, /public triggerBoopDemo\(\): void \{[\s\S]*?this\.bellyTap\.cancel\(\);/, 'boop 没有清候选');
  assert.match(engine, /public triggerTailPokeDemo\(\): void \{[\s\S]*?this\.bellyTap\.cancel\(\);/, 'tail 没有清候选');
});

test('round 105: the double-click peek is quick but does not fire a level-up punch', async () => {
  const engine = strip(read('src/catEngine3d.ts'));
  const start = engine.indexOf('private triggerBellyPeek(');
  const end = engine.indexOf('\n  }', start);
  const body = engine.slice(start, end);
  assert.ok(body.includes('BELLY_TAP.quickHz'), '没有切到双击专用弹簧频率');
  assert.ok(body.includes('this.setPeekEdge(edge)'), '没有复用 setPeekEdge');
  assert.ok(body.includes('BELLY_TAP.quickRestoreMs'), '没有恢复计时');
  assert.ok(body.includes('BELLY_TAP.normalHz'), '没有恢复拖拽频率');
  assert.ok(body.includes('this.onBellyPeekRequest?.(edge)'), '没有通知主窗口去移窗');
  for (const forbidden of ['levelUpPunch', 'levelUpPunchOnRise', 'sDeskHop', 'sSquash.kick', 'isCross = true']) {
    assert.ok(!body.includes(forbidden), `双击收边触发了 ${forbidden}`);
  }

  // The quick spring really is at 0.95 well inside the 260–320 ms band, and the normal rate is the
  // drag feel we restore to.
  class Spring {
    constructor(x = 0, hz = 2, damping = 0.7) {
      this.x = x;
      this.v = 0;
      this.hz = hz;
      this.damping = damping;
    }
    step(target, dt) {
      const w = 2 * Math.PI * this.hz;
      const n = Math.max(1, Math.ceil(dt * 240));
      const h = dt / n;
      for (let i = 0; i < n; i += 1) {
        this.v += (w * w * (target - this.x) - 2 * this.damping * w * this.v) * h;
        this.x += this.v * h;
      }
      return this.x;
    }
    kick(v) {
      this.v += v;
    }
  }
  const spring = new Spring(0, BELLY_TAP.quickHz, 0.72);
  spring.kick(1.4);
  assert.ok(spring.step(1, 0.26) >= 0.95, '260ms 内没有达到 0.95');
  spring.kick(0); // no-op, keep the sampled value
  assert.equal(BELLY_TAP.normalHz, 4.4);
  assert.equal(BELLY_TAP.quickRestoreMs, 300);
});

test('round 105: main routes the gesture through set_peek_edge and setAllPeekEdge', () => {
  const main = strip(read('src/main.ts'));
  const start = main.indexOf('target.onBellyPeekRequest =');
  assert.ok(start >= 0, 'main 没有接 onBellyPeekRequest');
  const block = main.slice(start, main.indexOf('};', start));
  assert.ok(block.includes('setAllPeekEdge(edge)'), '没有同步两个引擎的 peekEdge');
  assert.ok(block.includes("invoke('set_peek_edge', { edge })"), '没有调用 set_peek_edge');
});

test('round 105: both peek routes call the one shared Rust snap function', () => {
  const lib = strip(read('src-tauri/src/lib.rs'));
  const helper = lib.indexOf('fn snap_window_to_peek_edge(');
  assert.ok(helper >= 0, '没有抽出共享 snap 函数');
  const helperEnd = lib.indexOf('\n}', helper);
  const helperBody = lib.slice(helper, helperEnd);
  assert.ok(helperBody.includes('macos_peek_snap_origin('), 'macOS 侧没有用现有 snap');
  assert.ok(helperBody.includes('compute_edge_peek_snap_pos('), '其它平台没有用现有 snap');

  const setStart = lib.indexOf('async fn set_peek_edge(');
  const setEnd = lib.indexOf('\n}', setStart);
  assert.ok(
    lib.slice(setStart, setEnd).includes('snap_window_to_peek_edge(&app, &clean)'),
    'set_peek_edge 没有调用共享 snap',
  );

  const finStart = lib.indexOf('fn finalize_peek_edge_for_app(');
  const finEnd = lib.indexOf('\n}', finStart);
  assert.ok(
    lib.slice(finStart, finEnd).includes('snap_window_to_peek_edge(app, &detected)'),
    '拖拽 finalizer 没有调用共享 snap',
  );
  // No new Tauri command was registered for the gesture.
  assert.ok(!/belly/i.test(lib), 'Rust 侧为双击新增了 command/名称');
});

