/**
 * Round 67: the anger plate's position row is one line — `x: [ ] y: [ ] 重置` — inside the menu's
 * 298 px width.
 *
 *   node scripts/test-local-anger-plate-offset-row.mjs
 *
 * Two halves:
 *
 *   1. **structure**, from the real `menu.html`: one container holding both inputs and the reset
 *      button, inline `x:`/`y:` prefixes, no `% KW` text, and no second reset row;
 *   2. **layout**, in a real headless Chrome (the only engine that gives `scrollWidth`/`clientWidth`):
 *      the row must not overflow or wrap at a 298 px menu, in both the normal and the clamped state,
 *      and the clamped badge must not grow the row past 1.1× its natural height.
 *
 * The Chrome half skips with an explicit reason where no Chrome exists (the Ubuntu CI runner), which
 * is the repo's rule for environment-dependent gates: never a silent green.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const MENU = read('menu.html');
const CSS = read('src/local/menu-overrides.css');

/** The `<div id="anger-plate-offset-row">…</div>` block, found by balanced `<div>` counting. */
function offsetRowMarkup(html) {
  const start = html.indexOf('id="anger-plate-offset-row"');
  assert.ok(start >= 0, 'menu.html 里没有 #anger-plate-offset-row');
  const open = html.lastIndexOf('<div', start);
  assert.ok(open >= 0);
  let depth = 0;
  for (const m of html.slice(open).matchAll(/<div\b|<\/div>/g)) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(open, open + m.index + m[0].length);
  }
  assert.fail('位置行的 <div> 没有闭合');
}

const ROW = offsetRowMarkup(MENU);

/** Chrome candidates, in the order a developer's machine then CI would have them. */
function chromePath() {
  return [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ...['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map((bin) => {
      try {
        return execFileSync('which', [bin], { encoding: 'utf8' }).trim();
      } catch {
        return '';
      }
    }),
  ].find((p) => p && existsSync(p));
}

function measureInChrome(rowMarkup) {
  const chrome = chromePath();
  if (!chrome) return null;
  const dir = mkdtempSync(path.join(tmpdir(), 'kuro-offset-row-'));
  const page = path.join(dir, 'measure.html');
  try {
    writeFileSync(
      page,
      `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="file://${ROOT}/src/style.css">
<link rel="stylesheet" href="file://${ROOT}/src/local/menu-overrides.css">
<style>body{margin:0;background:#17171c}#context-menu{width:298px}</style>
</head><body class="menu-window-body">
<div id="context-menu" class="context-menu floating-side-menu tab-menu-layout scheme-a-menu">
  <section class="menu-card"><div class="anger-plate-block" id="anger-plate-block">
  ${rowMarkup}
  </div></section>
</div>
<pre id="out">pending</pre>
<script>
window.addEventListener('load', () => {
  const row = document.getElementById('anger-plate-offset-row');
  const badge = document.getElementById('anger-plate-offset-clamped');
  const rect = row.getBoundingClientRect();
  const inputs = Array.from(row.querySelectorAll('input')).map((i) => ({
    id: i.id,
    w: Math.round(i.getBoundingClientRect().width * 10) / 10,
  }));
  const button = row.querySelector('#anger-plate-offset-reset');
  const before = {
    scrollWidth: row.scrollWidth,
    clientWidth: row.clientWidth,
    height: rect.height,
    width: rect.width,
    inputs,
    buttonInRow: Boolean(button),
    buttonRight: button ? button.getBoundingClientRect().right : null,
    rowRight: rect.right,
  };
  badge.classList.remove('hidden');
  const after = {
    scrollWidth: row.scrollWidth,
    clientWidth: row.clientWidth,
    height: row.getBoundingClientRect().height,
  };
  document.getElementById('out').textContent = JSON.stringify({ before, after });
});
</script></body></html>`,
    );
    const dom = execFileSync(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--allow-file-access-from-files',
        `--user-data-dir=${path.join(dir, 'profile')}`,
        '--virtual-time-budget=6000',
        '--dump-dom',
        `file://${page}`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 },
    );
    const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(m && m[1] !== 'pending', 'Chrome 没有跑完位置行测量');
    return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('anger plate: the position row is one line — x / y inputs and the reset button together', () => {
  // The markup contract, straight from the real menu.html. "No second row" is asserted by the reset
  // button being *inside* this block and its id appearing once in the whole file.
  assert.equal(MENU.split('id="anger-plate-offset-row"').length - 1, 1, '位置行不是唯一容器');
  assert.equal(MENU.split('id="anger-plate-offset-reset"').length - 1, 1, '重置按钮出现在多个地方');
  assert.equal((ROW.match(/<input\b/g) ?? []).length, 2, '位置行里的 input 不是 2 个');
  assert.equal((ROW.match(/<button\b/g) ?? []).length, 1, '位置行里的 button 不是 1 个');
  assert.equal((ROW.match(/<div\b/g) ?? []).length, 1, '位置行里又套了容器（可能被拆成多行）');
  assert.ok(ROW.includes('>x:<'), '缺少行内前缀 x:');
  assert.ok(ROW.includes('>y:<'), '缺少行内前缀 y:');
  assert.ok(ROW.includes('id="anger-plate-offset-reset"'), '重置按钮不在位置行里（回到了独立一行）');
  assert.ok(!ROW.includes('% KW') && !ROW.includes('anger-plate-offset-unit'), '位置行还带着 % KW 后缀');
  assert.match(ROW, /data-anger-plate-title="offsetUnit"/, '单位提示没有放到行标题');
  // The CSS contract: one line by construction, and the text button is inline.
  const rowRule = /#anger-plate-block \.anger-plate-offset-row\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(rowRule, '位置行的 CSS 规则没了');
  assert.match(rowRule[1], /flex-wrap:\s*nowrap/, '位置行允许折行');
  assert.match(rowRule[1], /white-space:\s*(?:pre|nowrap)\b/, '位置行允许折行（white-space）');
});

test('anger plate: resetting writes both offsets to 0 and the inputs follow', () => {
  // The one-click reset is a normal settings patch (not the content editor's two-step restore), and
  // the row's visual writer copies both values back into the numbers — 0 included.
  const menu = read('src/menuMain.ts');
  assert.match(
    menu,
    /angerPlateOffsetResetEl\?\.addEventListener\('click', \(\) => \{\s*void applySettingsPatch\(\{ angerPlateOffsetX: 0, angerPlateOffsetY: 0 \}\);/,
  );
  assert.ok(!/angerPlateOffsetResetEl[\s\S]{0,300}restoreAngerPlateContent/.test(menu), '重置接上了内容还原');
  assert.match(menu, /angerPlateOffsetXEl\.value = String\(Math\.round\(x \* 100\)\)/, 'X 输入框不回显设置');
  assert.match(menu, /angerPlateOffsetYEl\.value = String\(Math\.round\(y \* 100\)\)/, 'Y 输入框不回显设置');
  const plate = read('src/local/angerPlate.ts');
  assert.match(plate, /offsetX: 0,\s*\n\s*offsetY: 0,/, '默认偏移不是 0');
});

test('anger plate: the position row fits 298 px without wrapping (normal and clamped)', (t) => {
  const measured = measureInChrome(ROW);
  if (!measured) {
    t.skip('本机没有 Chrome，跳过真实布局测量（结构与源码锁已在上面两条跑过）');
    return;
  }
  const { before, after } = measured;
  assert.equal(before.inputs.length, 2);
  for (const input of before.inputs) {
    assert.ok(input.w >= 44 && input.w <= 52, `${input.id} 宽度 ${input.w}px 不在 44–52px`);
  }
  assert.ok(before.buttonInRow, '重置按钮不在被测量的行里');
  assert.ok(before.buttonRight <= before.rowRight + 0.5, '重置按钮被挤出行外');
  assert.ok(before.scrollWidth <= before.clientWidth, `未 clamped 时溢出：${before.scrollWidth} > ${before.clientWidth}`);
  assert.ok(after.scrollWidth <= after.clientWidth, `clamped 时溢出：${after.scrollWidth} > ${after.clientWidth}`);
  assert.ok(
    after.height <= before.height * 1.1,
    `clamped 行高 ${after.height}px 超过未 clamped ${before.height}px 的 1.1 倍`,
  );
});
