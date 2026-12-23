import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import {
  CARNIVAL_COLORS,
  carnivalColorForKey,
  carnivalColorForKeyName,
  keyboardStyleColors,
  normalizeKeyboardStyle,
} from '../src/local/keyboardStyle.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const vite = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());
const { getKeyboardLayout } = await vite.ssrLoadModule('/src/keyboardLayout.ts');
const { attachKeyboardStyleMenu } = await vite.ssrLoadModule('/src/local/keyboardStyleMenu.ts');

test('keyboard style: every distinct keycraft key name maps to its exact GMK Taro color', () => {
  const expected = new Map();
  for (const name of ['ESC', 'SPACE']) expected.set(name, CARNIVAL_COLORS.accent);
  expected.set('ENTER', CARNIVAL_COLORS.enter);
  for (const name of [
    'BACKSPACE', 'PGUP', 'TAB', 'PGDN', 'CAPSLOCK', 'DEL', 'LSHIFT', 'RSHIFT', 'UP',
    'LCTRL', 'LWIN', 'LALT', 'RCTRL', 'LEFT', 'DOWN', 'RIGHT',
  ]) expected.set(name, CARNIVAL_COLORS.modifier);
  for (const name of [
    ...'1234567890', ...'QWERTYUIOPASDFGHJKLZXCVBNM',
    'MINUS', 'EQUAL', 'LBRACKET', 'RBRACKET', 'BACKSLASH', 'SEMICOLON', 'QUOTE',
    'COMMA', 'PERIOD', 'SLASH',
  ]) expected.set(name, CARNIVAL_COLORS.alpha);
  assert.ok(expected.size >= 50, 'keycraft name coverage is vacuous');
  for (const [name, color] of expected) {
    assert.equal(carnivalColorForKeyName(name), color, `${name} 配色错误`);
  }
  assert.deepEqual(CARNIVAL_COLORS, {
    alpha: '#B6ACDF', modifier: '#242030', accent: '#12B8BB', enter: '#F0CB16', case: '#BFC3C9',
  });
  assert.equal(carnivalColorForKeyName('esc'), '#12B8BB', 'Esc 必须是青绿色');
  assert.equal(carnivalColorForKeyName('space'), '#12B8BB', '两条空格键必须是青绿色');
  assert.equal(carnivalColorForKeyName('enter'), '#F0CB16', '回车必须是黄色');
});

test('keyboard style: normalization trims values and unknown or missing values fall back to default', () => {
  assert.equal(normalizeKeyboardStyle('carnival'), 'carnival');
  assert.equal(normalizeKeyboardStyle('  CaRnIvAl  '), 'carnival');
  assert.equal(normalizeKeyboardStyle('default'), 'default');
  assert.equal(normalizeKeyboardStyle(' default '), 'default');
  assert.equal(normalizeKeyboardStyle('unknown'), 'default', '无法识别的值必须回退 default');
  assert.equal(normalizeKeyboardStyle(undefined), 'default', '缺少字段必须是 default');
  assert.equal(normalizeKeyboardStyle(null), 'default');
  assert.equal(normalizeKeyboardStyle(''), 'default');
});

test('keyboard style: 65/98/108/macbook all produce full palettes, while default is a strict no-op', () => {
  for (const layoutId of ['65', '98', '108', 'macbook']) {
    const layout = getKeyboardLayout(layoutId);
    const colors = keyboardStyleColors('carnival', layout.keys);
    assert.equal(colors.length, layout.keys.length, `${layoutId} 有按键没有配色`);
    assert.ok(colors.every((color) => [CARNIVAL_COLORS.alpha, CARNIVAL_COLORS.modifier, CARNIVAL_COLORS.accent, CARNIVAL_COLORS.enter].includes(color)));
    assert.equal(colors[layout.keys.findIndex((key) => key.id === 'esc')], CARNIVAL_COLORS.accent, `${layoutId} Esc 错误`);
    assert.equal(colors[layout.keys.findIndex((key) => key.id === 'space')], CARNIVAL_COLORS.accent, `${layoutId} Space 错误`);
    assert.equal(colors[layout.keys.findIndex((key) => key.id === 'enter')], CARNIVAL_COLORS.enter, `${layoutId} Enter 错误`);
    assert.equal(keyboardStyleColors('default', layout.keys), null, `${layoutId} 默认模式不应改色`);
    assert.equal(keyboardStyleColors(undefined, layout.keys), null);
  }
  assert.equal(carnivalColorForKey({ id: 'f1', label: 'F1' }), CARNIVAL_COLORS.modifier, '额外功能键应深藏青');
  assert.equal(carnivalColorForKey({ id: 'np_ent', label: '↵' }), CARNIVAL_COLORS.enter, '小键盘回车应黄色');
  assert.equal(carnivalColorForKey({ id: 'np_1', label: '1' }), CARNIVAL_COLORS.alpha, '额外数字键应淡紫');
});

class FakeClassList {
  constructor() { this.values = new Set(); }
  toggle(name, force) {
    if (force) this.values.add(name);
    else this.values.delete(name);
  }
  contains(name) { return this.values.has(name); }
}

function fakeElement(tag) {
  return {
    tag,
    children: [],
    dataset: {},
    classList: new FakeClassList(),
    listeners: {},
    attributes: {},
    className: '',
    textContent: '',
    appendChild(child) { this.children.push(child); },
    append(...children) { this.children.push(...children); },
    addEventListener(kind, callback) { this.listeners[kind] = callback; },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
}

test('keyboard style menu: dynamically inserts two options, syncs selection, and writes carnival on click', () => {
  const previousDocument = globalThis.document;
  const layoutButton = fakeElement('button');
  const layoutControl = fakeElement('div');
  const nextSibling = fakeElement('div');
  layoutButton.closest = () => layoutControl;
  layoutControl.nextSibling = nextSibling;
  let inserted = null;
  layoutControl.parentNode = {
    insertBefore(row, before) { inserted = { row, before }; },
  };
  globalThis.document = {
    querySelector: (selector) => selector === '[data-kblayout]' ? layoutButton : null,
    getElementById: () => null,
    createElement: fakeElement,
  };
  try {
    const settings = { keyboardStyle: 'default' };
    const patches = [];
    const handle = attachKeyboardStyleMenu({
      getSettings: () => settings,
      applySettingsPatch: (patch) => {
        patches.push(patch);
        settings.keyboardStyle = patch.keyboardStyle;
      },
    });
    assert.ok(inserted, '菜单控件没有动态插入');
    assert.equal(inserted.before, nextSibling, '配色控件没有放在布局控件之后');
    const group = inserted.row.children[1];
    assert.equal(group.children.length, 2, '菜单没有恰好两个配色选项');
    assert.deepEqual(group.children.map((button) => button.dataset.keyboardStyle), ['default', 'carnival']);
    assert.equal(group.children[0].classList.contains('active'), true, '默认没有选中 default');
    group.children[1].listeners.click();
    handle.sync();
    assert.deepEqual(patches, [{ keyboardStyle: 'carnival' }], '点击嘉年华没有写入设置');
    assert.equal(group.children[1].classList.contains('active'), true, '点击后选中状态没有同步');
    assert.equal(group.children[1].attributes['aria-pressed'], 'true');
    assert.equal(group.children[0].classList.contains('active'), false);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('keyboard style: persistence and engine wiring keep geometry and behavior code untouched', () => {
  const config = read('src-tauri/src/config.rs');
  assert.match(config, /fn keyboard_style_defaults_normalizes_and_round_trips/);
  assert.match(config, /#\[serde\(default = "default_keyboard_style"\)\]\s*pub keyboard_style: String/);
  assert.match(config, /parsed\.keyboard_style = normalize_keyboard_style\(&parsed\.keyboard_style\)/);
  const main = read('src/main.ts');
  const obs = read('src/obsMain.ts');
  assert.match(main, /applyKeyboardStyle\(engine3d, getKeyboardLayout\(kbLayout\), settings\.keyboardStyle\)/);
  assert.match(obs, /applyKeyboardStyle\(engine3d, getKeyboardLayout\(layout\), currentSettings\.keyboardStyle\)/);
  assert.doesNotMatch(read('src/keyboard3d.ts'), /keyboardStyle|carnival/i, '上游键盘几何/行为文件不应写入配色逻辑');
  assert.doesNotMatch(read('menu.html'), /keyboard-style-control/, '菜单控件必须动态插入');
});
