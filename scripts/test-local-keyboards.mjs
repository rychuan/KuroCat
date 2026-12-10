/**
 * Locks the local `alice` keyboard layout (Alice / split ergo, upstream has no such thing).
 *
 *   node scripts/test-local-keyboards.mjs
 *
 * Two things are being defended here:
 *
 * 1. **Geometry**: the layout is derived from upstream's `KEYBOARD_KEYS_65` and then re-shaped, so
 *    a future upstream change to the 65 keys flows in automatically — but a bad re-shape (overlap,
 *    out of bounds) would draw keys on top of each other. The rect checks below are the guard.
 * 2. **Resolution parity**: every vk the 65 layout answers must answer the *same key id* under
 *    alice, otherwise key lighting, the tail key picker and the bubbles silently drift apart.
 *
 * Everything loads through Vite's SSR loader, the same way the other `test-*.mjs` files load TS.
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());

const { LOCAL_KEYBOARD_IDS, LOCAL_KEYBOARD_LAYOUTS, localKeyByVk, localKeyboardLayout, isLocalKeyboardId } =
  await vite.ssrLoadModule('/src/local/keyboards.ts');
const {
  KEYBOARD_KEYS_65,
  getKeyboardLayout,
  isKeyboardLayoutId,
  normalizeKeyboardLayout,
  resolveKeyByVk,
} = await vite.ssrLoadModule('/src/keyboardLayout.ts');
const { localKeyboardLabel } = await vite.ssrLoadModule('/src/local/strings.ts');

const failed = (what) => `本地配列坏了：${what}`;

const rect = (key) => ({
  id: key.id,
  left: key.uStart,
  right: key.uStart + key.uWidth,
  top: key.rowY ?? key.row,
  bottom: (key.rowY ?? key.row) + (key.rowSpan ?? 1),
});

const alice = LOCAL_KEYBOARD_LAYOUTS.alice;

test('the local layout table only holds ids we know, and alice is one of them', () => {
  assert.deepEqual([...LOCAL_KEYBOARD_IDS], ['alice'], failed('LOCAL_KEYBOARD_IDS 变了'));
  assert.equal(alice.id, 'alice', failed('alice 布局的 id 不是 alice'));
  assert.ok(isLocalKeyboardId('alice'), failed('isLocalKeyboardId 不认 alice'));
  assert.ok(!isLocalKeyboardId('65'), failed('isLocalKeyboardId 把内置 id 也认成本地 id 了'));
  assert.ok(!isLocalKeyboardId('nope'), failed('isLocalKeyboardId 认了不存在的 id'));
  assert.equal(localKeyboardLayout('65'), null, failed('localKeyboardLayout 不该给内置 id 返回布局'));
  assert.equal(localKeyboardLayout('alice'), alice, failed('localKeyboardLayout 取不到 alice'));
});

test('alice reuses the 65 key table: same order, same ids, labels, bubbles, accents and vks', () => {
  assert.equal(alice.keys.length, KEYBOARD_KEYS_65.length, failed('键数不再是 65 的键数'));
  alice.keys.forEach((key, index) => {
    const base = KEYBOARD_KEYS_65[index];
    assert.equal(key.id, base.id, failed(`第 ${index} 个键的 id 从 ${base.id} 变成 ${key.id}`));
    assert.equal(key.label, base.label, failed(`${key.id} 的 label 被改了`));
    assert.equal(key.bubble, base.bubble, failed(`${key.id} 的 bubble 被改了`));
    assert.equal(key.accent, base.accent, failed(`${key.id} 的 accent 被改了`));
    assert.deepEqual(key.vkCodes, base.vkCodes, failed(`${key.id} 的 vkCodes 被改了`));
    assert.equal(key.row, base.row, failed(`${key.id} 换行了`));
    assert.equal(key.uWidth, base.uWidth, failed(`${key.id} 的键宽被改了`));
  });
});

test('alice key ids are unique', () => {
  const ids = alice.keys.map((key) => key.id);
  assert.equal(new Set(ids).size, ids.length, failed('有重复的键 id'));
});

test('no two alice keys overlap', () => {
  const rects = alice.keys.map(rect);
  const clashes = [];
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
        clashes.push(`${a.id}/${b.id}`);
      }
    }
  }
  assert.deepEqual(clashes, [], failed(`这些键矩形互叠：${clashes.join(', ')}`));
});

test('every alice key stays inside totalUnits x totalRows', () => {
  const outside = alice.keys
    .map(rect)
    .filter(
      (r) =>
        r.left < 0 ||
        r.top < 0 ||
        r.right > alice.totalUnits + 1e-9 ||
        r.bottom > alice.totalRows + 1e-9,
    )
    .map((r) => r.id);
  assert.deepEqual(outside, [], failed(`这些键超出画布：${outside.join(', ')}`));
  assert.ok(alice.totalUnits > 15, failed('中缝没有把键盘拉宽'));
  assert.ok(alice.totalRows >= 5, failed('总行数比 65 还少'));
});

test('the two halves are separated by a visible gap on every row', () => {
  // 每一行在接缝处都要留出空隙，否则「分体」看起来就是一把普通键盘。
  const rows = new Map();
  for (const key of alice.keys) {
    const row = key.row;
    const bucket = rows.get(row) ?? [];
    bucket.push(rect(key));
    rows.set(row, bucket);
  }
  for (const [row, keys] of rows) {
    keys.sort((a, b) => a.left - b.left);
    // 找出跨过中缝的最大空隙
    let widest = 0;
    for (let i = 1; i < keys.length; i += 1) {
      widest = Math.max(widest, keys[i].left - keys[i - 1].right);
    }
    assert.ok(widest >= 0.49, failed(`第 ${row} 行的中缝只剩 ${widest.toFixed(2)}U`));
  }
});

test('the curve lifts the middle columns above the outer ones', () => {
  const row0 = alice.keys.filter((key) => key.row === 0).map(rect);
  row0.sort((a, b) => a.left - b.left);
  const middle = row0[Math.floor(row0.length / 2)];
  const edges = [row0[0], row0[row0.length - 1]];
  for (const edge of edges) {
    assert.ok(
      edge.top - middle.top > 0.4,
      failed(`第 0 行 ${edge.id} 只比中间高 ${(middle.top - edge.top).toFixed(2)}U，看不出弧度`),
    );
  }
});

test('every vk the 65 layout answers resolves to the same key id under alice', () => {
  const drift = [];
  const vks = new Set();
  for (const key of KEYBOARD_KEYS_65) for (const vk of key.vkCodes) vks.add(vk);
  // F1..F12 及上游放宽到 0x87 的那一段走「复用数字排」的兜底，同样要比。
  for (let vk = 0x70; vk <= 0x87; vk += 1) vks.add(vk);
  for (const vk of vks) {
    const base = resolveKeyByVk(vk, '65');
    const local = localKeyByVk(vk, 'alice');
    if (!base) continue;
    if (!local || local.id !== base.id) drift.push(`0x${vk.toString(16)}→${local?.id ?? 'null'}`);
  }
  assert.deepEqual(drift, [], failed(`这些 vk 在 alice 下解析变了：${drift.join(', ')}`));
});

test('localKeyByVk refuses built-in layout ids', () => {
  for (const id of ['65', '98', '108', 'macbook']) {
    assert.equal(localKeyByVk(0x41, id), null, failed(`localKeyByVk 对内置 id ${id} 也答了`));
  }
  assert.equal(localKeyByVk(0x41, 'alice').id, resolveKeyByVk(0x41, '65').id, failed('A 键解析不一致'));
});

test('the local id is accepted by the upstream entry points', () => {
  assert.ok(isKeyboardLayoutId('alice'), failed('isKeyboardLayoutId 不认 alice'));
  assert.equal(normalizeKeyboardLayout('alice'), 'alice', failed('normalizeKeyboardLayout 把 alice 打回了'));
  assert.equal(getKeyboardLayout('alice'), alice, failed('getKeyboardLayout 没返回我们的布局'));
  assert.equal(getKeyboardLayout('65').id, '65', failed('内置布局被本地配列影响了'));
  assert.equal(resolveKeyByVk(0x20, 'alice').id, 'space', failed('alice 下的空格键解析失败'));
  assert.equal(resolveKeyByVk(0x20, '65').id, 'space', failed('内置 65 的空格键解析失败'));
});

test('both menus carry the alice pill', () => {
  for (const rel of ['menu.html', 'index.html']) {
    assert.match(
      read(rel),
      /data-kblayout="alice"/,
      failed(`${rel} 里没有 data-kblayout="alice" 的按钮`),
    );
  }
});

test('the pill label comes from src/local/strings.ts, not from locales/', () => {
  assert.equal(localKeyboardLabel('zh-CN'), 'Alice 分体', failed('中文标签变了'));
  assert.equal(localKeyboardLabel('en-US'), 'Alice split', failed('英文标签变了'));
  assert.equal(localKeyboardLabel('xx-YY'), 'Alice split', failed('未知语言没有英文兜底'));
  const list = read('src/local/keyboards.ts');
  assert.match(list, /LOCAL_FORK\.md/, failed('src/local/keyboards.ts 没有指向 LOCAL_FORK.md'));
  assert.ok(!/LOCAL-FORK:/.test(list), failed('我们自己的文件里出现了 LOCAL-FORK: 标记'));
});
