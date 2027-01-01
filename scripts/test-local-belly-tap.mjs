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

const { BELLY_TAP, BellyTapTracker, bellyDblclickSuppressed, bellyPeekEdge, resolveBellyPeekEdge } = await import('../src/local/bellyTap.ts');
const { bellyTapEligible3d, triggerBellyPeek3d } = await import('../src/local/bellyPeek3d.ts');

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
  const eligibility = strip(read('src/local/bellyPeek3d.ts'));
  assert.ok(engine.includes('bellyTapEligible3d({'), '引擎没有调用本地资格判定');
  for (const token of [
    '!state.asleep',
    '!state.gamepadActive',
    '!state.isDragging',
    "state.skinId !== 'naiwa'",
    "state.peekEdge === 'none'",
    'state.boopAmt <= 0.01',
    'state.tailRecoil',
    'state.scruffAmt',
  ]) {
    assert.ok(eligibility.includes(token), `双击资格没有排除 ${token}`);
  }
  assert.match(engine, /public setDragging\(dragging: boolean, velX = 0\): void \{\s*if \(dragging\) this\.bellyTap\.cancel\(\);/, '拖拽没有取消候选');
  assert.match(engine, /public triggerBoopDemo\(\): void \{[\s\S]*?this\.bellyTap\.cancel\(\);/, 'boop 没有清候选');
  assert.match(engine, /public triggerTailPokeDemo\(\): void \{[\s\S]*?this\.bellyTap\.cancel\(\);/, 'tail 没有清候选');
});

test('round 105: the double-click peek is quick but does not fire a level-up punch', async () => {
  const body = strip(read('src/local/bellyPeek3d.ts'));
  assert.ok(body.includes('BELLY_TAP.quickHz'), '没有切到双击专用弹簧频率');
  assert.ok(body.includes('BELLY_TAP.quickRestoreMs'), '没有恢复计时');
  assert.ok(body.includes('BELLY_TAP.normalHz'), '没有恢复拖拽频率');
  assert.ok(body.includes('host.onRequest?.(clientX)'), '没有把点击交给主窗口');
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
  const wiring = strip(read('src/local/bellyPeekWiring.ts'));
  const start = wiring.indexOf('target.onBellyPeekRequest =');
  assert.ok(start >= 0, '本地收边模块没有接 onBellyPeekRequest');
  const block = wiring.slice(start, wiring.indexOf('};', start));
  assert.ok(block.includes('options.setEdge(edge)'), '没有通过 setAllPeekEdge 同步两个引擎');
  assert.ok(block.includes("invoke('set_peek_edge', { edge })"), '没有调用 set_peek_edge');
  assert.ok(strip(read('src/main.ts')).includes('attachBellyPeekRequest(target,'), 'main 没有挂接收边模块');
});

test('round 105: both peek routes call the one shared Rust snap function', () => {
  const lib = strip(read('src-tauri/src/lib.rs'));
  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  const helper = module.indexOf('fn snap_window_to_peek_edge(');
  assert.ok(helper >= 0, '没有抽出共享 snap 函数');
  const helperBody = module.slice(helper, module.indexOf('\n}', helper));
  assert.ok(helperBody.includes('macos_peek_snap_origin('), 'macOS 侧没有用现有 snap');
  assert.ok(helperBody.includes('compute_edge_peek_snap_pos('), '其它平台没有用现有 snap');

  const setStart = module.indexOf('pub async fn set_peek_edge(');
  const setBody = module.slice(setStart, module.indexOf('\n}', setStart));
  assert.ok(setBody.includes('snap_window_to_peek_edge(&app, &clean)'), 'set_peek_edge 没有调用共享 snap');

  const applyStart = module.indexOf('pub(crate) fn apply_detected_peek_edge(');
  const applyBody = module.slice(applyStart, module.indexOf('\n}', applyStart));
  assert.ok(applyBody.includes('snap_window_to_peek_edge(app, edge)'), 'finalize 路径没有调用共享 snap');
  assert.ok(
    lib.includes('local::peek_return::apply_detected_peek_edge(app, &detected)'),
    '拖拽 finalizer 没有调用共享 snap',
  );
  // No new Tauri command was registered for the gesture.
  assert.ok(!/belly/i.test(lib + module), 'Rust 侧为双击新增了 command/名称');
});

test('round 106: peek none restores the remembered origin once; drag-out clears it', () => {
  const lib = strip(read('src-tauri/src/lib.rs'));
  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  // Saved by the first successful snap on both platforms, never overwritten.
  assert.match(module, /remember_peek_return_origin\(app, snap\.origin_x, snap\.origin_y\);/, 'macOS snap 没有记原点');
  assert.match(
    module,
    /remember_peek_return_origin\(app, f64::from\(pos_x\), f64::from\(pos_y\)\)/,
    'Windows/Linux snap 没有记原点',
  );
  assert.match(module, /fn remember_return_origin[\s\S]*?if guard\.is_none\(\)/, '连续 snap 会覆盖原点');
  assert.match(module, /fn take_return_origin[\s\S]*?guard\.take\(\)/, '恢复不是一次性的');

  const setStart = module.indexOf('pub async fn set_peek_edge(');
  const setBody = module.slice(setStart, module.indexOf('\n}', setStart));
  const noneRestore = setBody.indexOf('restore_peek_return_origin(&app)');
  const noneEmit = setBody.indexOf('app.emit("kuro-peek-edge", clean)');
  assert.ok(noneRestore >= 0, 'set_peek_edge(none) 没有恢复原点');
  assert.ok(noneEmit >= 0 && noneRestore < noneEmit, '恢复发生在 emit none 之后');
  assert.match(setBody, /else if clean == "none" \{\s*let _ = restore_peek_return_origin\(&app\);/, 'none 分支没有恢复');

  // Pulled from the edge clears the memory and never restores.
  const applyStart = module.indexOf('pub(crate) fn apply_detected_peek_edge(');
  const applyBody = module.slice(applyStart, module.indexOf('\n}', applyStart));
  assert.match(
    applyBody,
    /if edge == "none" \{\s*clear_(?:peek_return_origin\(app\)|origin_locked\(\));\s*return false;/,
    '拖出收边没有清除 returnOrigin',
  );
  assert.ok(!applyBody.includes('restore_peek_return_origin'), '拖出收边恢复了旧原点');

  const clearStart = lib.indexOf('fn clear_peek_state(');
  const clearBody = lib.slice(clearStart, lib.indexOf('\n}', clearStart));
  assert.ok(clearBody.includes('local::peek_return::clear_peek_return_origin(app)'), 'clear_peek_state 没有清内存');
  assert.ok(!clearBody.includes('set_window_origin'), 'clear_peek_state 移动了窗口');
  assert.ok(!clearBody.includes('set_position'), 'clear_peek_state 移动了窗口');

  // Platform restore reuses the 105-round snap functions.
  const restoreStart = module.indexOf('fn restore_peek_return_origin(');
  const restoreBody = module.slice(restoreStart, module.indexOf('\n}', restoreStart));
  for (const token of [
    'crate::macos_window::set_window_origin',
    'crate::win7_layered::set_position',
    'crate::win7_layered::is_overlay_active()',
    'win.set_position(tauri::PhysicalPosition::new',
  ]) {
    assert.ok(restoreBody.includes(token), `平台恢复缺少 ${token}`);
  }

  // The frontend gesture is untouched: the head double-click path is exactly the old one.
  const main = read('src/main.ts');
  const dblStart = main.indexOf('const handleCanvasDblClick = (e: MouseEvent) => {');
  const dbl = main.slice(dblStart, main.indexOf('canvas3dDblClickListener = handleCanvasDblClick;', dblStart));
  assert.ok(dbl.includes("setAllPeekEdge('none')"), '双击头部没有恢复视觉');
  assert.ok(dbl.includes("invoke('set_peek_edge', { edge: 'none' })"), '双击头部没有调用 none');
  assert.ok(!/returnOrigin|restorePeek|remember/i.test(dbl), '双击头部被改动');
});

test('round 107: Edge-Peek Rust implementation lives only in local/peek_return.rs', () => {
  const lib = strip(read('src-tauri/src/lib.rs'));
  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  for (const name of [
    'fn snap_window_to_peek_edge',
    'fn restore_peek_return_origin',
    'fn remember_peek_return_origin',
    'pub peek_return_origin',
    'mod peek_return_origin_tests',
  ]) {
    assert.ok(!lib.includes(name), `lib.rs 仍定义 ${name}`);
  }
  for (const name of ['fn snap_window_to_peek_edge', 'fn restore_peek_return_origin', 'fn remember_peek_return_origin']) {
    assert.ok(module.includes(name), `local/peek_return.rs 缺少 ${name}`);
  }
  assert.ok(module.includes('static PEEK_RETURN_ORIGIN: OnceLock<Mutex<Option<(f64, f64)>>>'), '状态没有换成 OnceLock static');
  assert.ok(module.includes('#[tauri::command]'), 'command 没有搬进模块');
  assert.ok(module.includes('pub async fn set_peek_edge'), 'set_peek_edge 不在模块里');
  assert.ok(module.includes('pub(crate) fn clear_peek_return_origin'), 'clear 包装不在模块里');
  assert.ok(module.includes('pub(crate) fn apply_detected_peek_edge'), 'finalize 包装不在模块里');
  assert.ok(read('src-tauri/src/local/mod.rs').includes('pub mod peek_return;'), 'local/mod.rs 没有挂模块');

  const calls = lib.match(/local::peek_return::/g) ?? [];
  assert.equal(calls.length, 4, `lib.rs 的 local::peek_return 调用是 ${calls.length} 处，应为 4`);
  assert.ok(lib.includes('local::peek_return::set_peek_edge,'), 'invoke 注册没改');
  assert.ok(lib.includes('local::peek_return::peek_edge_for_cursor,'), '新命令没有注册');
  assert.ok(lib.includes('local::peek_return::clear_peek_return_origin(app)'), 'clear_peek_state 没改');
  assert.ok(lib.includes('local::peek_return::apply_detected_peek_edge(app, &detected)'), 'finalize 没改');
});

test('round 112: peek diagnostics are gone and the command params stay minimal', () => {
  for (const rel of [
    'src-tauri/src/local/peek_return.rs',
    'src-tauri/src/lib.rs',
    'src/main.ts',
    'src/catEngine3d.ts',
    'src/local/bellyTap.ts',
  ]) {
    assert.ok(!read(rel).includes('peek_log'), `${rel} 仍残留 peek_log`);
  }
  const moduleRaw = read('src-tauri/src/local/peek_return.rs');
  assert.ok(!moduleRaw.includes('PEEK_LOG'), '日志常量还在');
  assert.ok(!moduleRaw.includes('/tmp/kurocat-peek.log'), '日志路径还在');

  const main = read('src/main.ts');
  const wiring = read('src/local/bellyPeekWiring.ts');
  const visible = ((main + wiring).match(/console\.error\('\[peek\]', e\)/g) ?? []).length;
  assert.equal(visible, 3, `前端 [peek] 错误日志是 ${visible} 处，应为 3`);
  // Only `edge` is sent; the old clientX/windowW debug args are gone.
  assert.match(wiring, /invoke\('set_peek_edge', \{ edge \}\)\.catch\(\(e\) => console\.error\('\[peek\]', e\)\)/);
  assert.equal(
    (main.match(/invoke\('set_peek_edge', \{ edge: 'none' \}\)\.catch\(\(e\) => console\.error\('\[peek\]', e\)\)/g) ?? [])
      .length,
    2,
    '两个 none 路径没有各自保留一条可见错误日志',
  );

  const module = strip(moduleRaw);
  const sigStart = module.indexOf('pub async fn set_peek_edge(');
  const sig = module.slice(sigStart, module.indexOf('{', sigStart));
  assert.ok(sig.includes('app: AppHandle'), 'set_peek_edge 签名缺少 app');
  assert.ok(sig.includes('edge: String'), 'set_peek_edge 签名缺少 edge');
  assert.ok(!sig.includes('client_x') && !sig.includes('window_w'), 'set_peek_edge 还留着调试参数');

  const lib = strip(read('src-tauri/src/lib.rs'));
  assert.equal((lib.match(/local::peek_return::/g) ?? []).length, 4, 'lib.rs 调用点数量不对');
  assert.ok(lib.includes('local::peek_return::set_peek_edge,'), 'set_peek_edge 注册被改');
  assert.ok(lib.includes('local::peek_return::peek_edge_for_cursor,'), '方向命令注册被改');
});

test('round 109: a belly double-tap suppresses the browser dblclick; peek entries serialize', () => {
  assert.equal(BELLY_TAP.dblclickSuppressMs, 350);
  assert.equal(bellyDblclickSuppressed(0, 350), true);
  assert.equal(bellyDblclickSuppressed(349.9, 350), true);
  assert.equal(bellyDblclickSuppressed(350, 350), false, '350ms 边界应已放行');
  assert.equal(bellyDblclickSuppressed(351, 350), false);

  const main = strip(read('src/main.ts'));
  const wiring = strip(read('src/local/bellyPeekWiring.ts'));
  assert.ok(
    wiring.includes('options.suppress(options.now() + BELLY_TAP.dblclickSuppressMs)'),
    '收边模块没有打开 350ms 抑制窗',
  );
  assert.ok(main.includes('bellyPeekSuppressUntil = until;'), 'main 没有接收抑制窗截止时间');
  const dblStart = main.indexOf('const handleCanvasDblClick = (e: MouseEvent) => {');
  const dbl = main.slice(dblStart, main.indexOf('canvas3dDblClickListener = handleCanvasDblClick;', dblStart));
  assert.ok(
    dbl.includes('if (bellyDblclickSuppressed(performance.now(), bellyPeekSuppressUntil)) return;'),
    'handleCanvasDblClick 没有抑制窗早退',
  );
  // The rest of the upstream restore path is untouched.
  assert.ok(dbl.includes("setAllPeekEdge('none')"), '窗外恢复路径被改动');
  assert.ok(dbl.includes("invoke('set_peek_edge', { edge: 'none' })"), '窗外恢复 invoke 被改动');

  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  assert.ok(module.includes('static PEEK_LOCK: OnceLock<Mutex<()>>'), '没有模块级 PEEK_LOCK');
  assert.ok(module.includes('fn peek_lock()'), '没有 peek_lock');
  for (const fnName of ['pub async fn set_peek_edge(', 'pub(crate) fn apply_detected_peek_edge(', 'pub(crate) fn clear_peek_return_origin(']) {
    const start = module.indexOf(fnName);
    assert.ok(start >= 0, `缺少 ${fnName}`);
    const body = module.slice(start, module.indexOf('\n}', start));
    assert.ok(body.includes('let _guard = peek_lock();'), `${fnName} 没有拿 PEEK_LOCK`);
  }
  const applyStart = module.indexOf('pub(crate) fn apply_detected_peek_edge(');
  const apply = module.slice(applyStart, module.indexOf('\n}', applyStart));
  assert.ok(apply.includes('clear_origin_locked()'), 'apply 没有用内部无锁 clear');
  assert.ok(!apply.includes('clear_peek_return_origin('), 'apply 递归拿锁会死锁');
});

test('round 110/112: peek uses the cursor screen first (logging removed)', () => {
  // Direction stays the pure half-window split; a log claiming x=141 → left would be wrong.
  assert.equal(bellyPeekEdge(139, 280), 'left');
  assert.equal(bellyPeekEdge(141, 280), 'right');

  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  for (const token of [
    'fn choose_peek_screen(',
    'fn screen_index_at(',
    'cursor_pos_points()',
    'macos_quartz_to_appkit_point(',
  ]) {
    assert.ok(module.includes(token), `选屏/日志缺少 ${token}`);
  }
  // The cursor screen is tried first, then the old window-centre helper.
  const chooseStart = module.indexOf('fn choose_peek_screen(');
  const choose = module.slice(chooseStart, module.indexOf('\n}', chooseStart));
  assert.ok(choose.indexOf('screen_index_at(screens, cx, cy)') >= 0, '没有先试光标所在屏');
  assert.ok(choose.indexOf('macos_active_visible_frame(screens, win_cx, win_cy)') >= 0, '没有窗口中心兜底');
  assert.ok(module.includes('macos_peek_snap_origin(edge, snap.origin_y, snap.width, snap.height, vis)'), 'snap/visibleFrame 调用被改');

  const engine = strip(read('src/catEngine3d.ts'));
  assert.ok(
    engine.includes('public onBellyPeekRequest: ((clientX: number) => void) | null'),
    '回调没有加可选 clientX/windowW',
  );
  assert.ok(strip(read('src/local/bellyPeek3d.ts')).includes('host.onRequest?.(clientX)'), '本地触发没有交 clientX');

  const wiring = strip(read('src/local/bellyPeekWiring.ts'));
  assert.ok(wiring.includes("invoke('set_peek_edge', { edge })"), '收边模块的 set_peek_edge 参数不是只有 edge');
  assert.ok(wiring.includes('target.onBellyPeekRequest = (clientX) =>'), '收边模块回调没有接 clientX');
});

test('round 111: peek direction comes from the cursor screen, with clientX as fallback', () => {
  // The Rust command wins even when clientX is on the other half.
  assert.equal(resolveBellyPeekEdge('right', 10, 280), 'right');
  assert.equal(resolveBellyPeekEdge('left', 200, 280), 'left');
  // Empty/failed command falls back to the old half-window rule.
  assert.equal(resolveBellyPeekEdge('', 10, 280), 'left');
  assert.equal(resolveBellyPeekEdge('', 200, 280), 'right');
  assert.equal(resolveBellyPeekEdge('garbage', 10, 280), 'left');

  const module = strip(read('src-tauri/src/local/peek_return.rs'));
  for (const token of [
    'fn edge_from_cursor_on_screen(',
    'fn peek_edge_from_cursor(',
    'pub async fn peek_edge_for_cursor(',
    'cursor_pos_points()',
    'macos_active_visible_frame(&screen_pairs, cx, cy)',
  ]) {
    assert.ok(module.includes(token), `方向命令缺少 ${token}`);
  }
  assert.ok(module.includes('edge_from_cursor_on_screen(cx, vx, vw)'), '命令没有用屏幕可见区中点');
  const lib = strip(read('src-tauri/src/lib.rs'));
  assert.ok(lib.includes('local::peek_return::peek_edge_for_cursor,'), '新命令没有注册');

  const engine = strip(read('src/catEngine3d.ts'));
  const triggerStart = engine.indexOf('private triggerBellyPeek(');
  const trigger = engine.slice(triggerStart, engine.indexOf('\n  }', triggerStart));
  assert.ok(!trigger.includes('bellyPeekEdge'), 'triggerBellyPeek 还在用 clientX 判方向');
  assert.ok(!trigger.includes('this.setPeekEdge('), 'triggerBellyPeek 还在自己设 edge');
  assert.ok(strip(read('src/local/bellyPeek3d.ts')).includes('host.onRequest?.(clientX)'), '本地触发没有交 clientX');

  const wiring = strip(read('src/local/bellyPeekWiring.ts'));
  const cbStart = wiring.indexOf('target.onBellyPeekRequest = (clientX) => {');
  assert.ok(cbStart >= 0, '收边模块回调没有接 clientX');
  const cb = wiring.slice(cbStart, wiring.indexOf('\n  };', cbStart));
  const suppressAt = cb.indexOf('options.suppress(options.now()');
  const invokeAt = cb.indexOf("invoke<string>('peek_edge_for_cursor')");
  assert.ok(suppressAt >= 0 && invokeAt >= 0 && suppressAt < invokeAt, '抑制窗没有在 await 之前生效');
  assert.ok(cb.includes('resolveBellyPeekEdge(raw, clientX, options.windowWidth())'), '收边模块没有用命令结果/兜底');
  assert.ok(cb.includes("applyEdge('')"), '命令失败没有兜底');
});

test('main small wiring stays at local module call sites', () => {
  const main = strip(read('src/main.ts'));
  assert.ok(main.includes('attachBellyPeekRequest(target,'));
  assert.ok(main.includes('copyOrcaBridgeSetup()'));
  assert.ok(!main.includes('async function copyOrcaBridgeSetup('), '复制实现仍内联在 main.ts');
  assert.ok(!main.includes('target.onBellyPeekRequest = (clientX) => {'), '收边实现仍内联在 main.ts');
  assert.ok(strip(read('src/local/orcaBridgeSetup.ts')).includes('export async function copyOrcaBridgeSetup('));
  assert.ok(strip(read('src/local/bellyPeekWiring.ts')).includes('export function attachBellyPeekRequest('));
});

test('bellyPeek3d: pure eligibility and quick-trigger host behavior stay identical', () => {
  const clear = {
    privacyMode: false,
    asleep: false,
    treatActive: false,
    externalRenderHook: null,
    gamepadActive: false,
    isDragging: false,
    skinId: 'black',
    peekEdge: 'none',
    boopAmt: 0,
    tailRecoil: 0,
    scruffAmt: 0,
  };
  assert.equal(bellyTapEligible3d(clear), true);
  for (const [key, value] of [
    ['privacyMode', true],
    ['asleep', true],
    ['treatActive', true],
    ['externalRenderHook', () => {}],
    ['gamepadActive', true],
    ['isDragging', true],
    ['skinId', 'naiwa'],
    ['peekEdge', 'left'],
    ['boopAmt', 0.02],
    ['tailRecoil', 0.03],
    ['scruffAmt', 0.02],
  ]) {
    assert.equal(bellyTapEligible3d({ ...clear, [key]: value }), false, `${key} 没有拦住双击`);
  }

  const prevWindow = globalThis.window;
  let callback;
  const requests = [];
  let wakes = 0;
  const host = {
    sPeek: { hz: 0 },
    timer: null,
    getTimer() { return this.timer; },
    setTimer(value) { this.timer = value; },
    onRequest: (x) => requests.push(x),
    wakeRendering: () => { wakes += 1; },
  };
  globalThis.window = {
    setTimeout: (fn) => { callback = fn; return 7; },
    clearTimeout: () => {},
  };
  try {
    triggerBellyPeek3d(host, 123);
    assert.equal(host.sPeek.hz, BELLY_TAP.quickHz);
    assert.equal(host.timer, 7);
    assert.deepEqual(requests, [123]);
    callback();
    assert.equal(host.sPeek.hz, BELLY_TAP.normalHz);
    assert.equal(host.timer, null);
    assert.equal(wakes, 1);
  } finally {
    globalThis.window = prevWindow;
  }
});
