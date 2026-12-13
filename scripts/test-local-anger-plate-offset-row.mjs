/**
 * Round 67: the anger plate's position row is one line — `x: [ ] y: [ ] 重置` — inside the menu's
 * 298 px width. Round 69 put the missing 「位置」 label back at its left end and turned the reset into
 * the content editor's ↺ icon button, so the row is now `位置 x: [ ] y: [ ] ↺`.
 *
 *   node scripts/test-local-anger-plate-offset-row.mjs
 *
 * Three halves:
 *
 *   1. **structure**, from the real `menu.html`: one container holding the label, both inputs and the
 *      reset button, inline `x:`/`y:` prefixes, no `% KW` text, no second reset row, and the reset is
 *      the shared icon button (glyph `↺`, word in `aria-label` / `title`) rather than a text button;
 *   2. **layout**, in a real headless Chrome (the only engine that gives `scrollWidth`/`clientWidth`):
 *      the row must not overflow or wrap at a 298 px menu, in both the normal and the clamped state,
 *      and the clamped badge must not grow the row past 1.1× its natural height;
 *   3. **alignment** (round 69), same Chrome: the whole `#anger-plate-block` is mounted at 298 px and
 *      the five label texts the owner named — 尺寸 / 强度 / 持续 / 电弧 / 位置 — plus the block title
 *      must share one left edge within 0.5 px.
 *
 * The Chrome halves skip with an explicit reason where no Chrome exists (the Ubuntu CI runner), which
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

/** The whole `<div class="anger-plate-block" id="anger-plate-block">…</div>` block, same counting. */
function angerPlateBlockMarkup(html) {
  const start = html.search(/<div\b[^>]*\bid="anger-plate-block"/);
  assert.ok(start >= 0, 'menu.html 里没有 #anger-plate-block');
  let depth = 0;
  for (const m of html.slice(start).matchAll(/<div\b|<\/div>/g)) {
    depth += m[0] === '</div>' ? -1 : 1;
    if (depth === 0) return html.slice(start, start + m.index + m[0].length);
  }
  assert.fail('#anger-plate-block 的 <div> 没有闭合');
}

const BLOCK = angerPlateBlockMarkup(MENU);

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

function runInChrome(innerHtml, bodyScript) {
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
  <section class="menu-card">
  ${innerHtml}
  </section>
</div>
<pre id="out">pending</pre>
<script>
window.addEventListener('load', () => {
${bodyScript}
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

function measureInChrome(blockMarkup) {
  return runInChrome(
    blockMarkup,
    `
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
  document.getElementById('out').textContent = JSON.stringify({ before, after });`,
  );
}

/** Round 69: every label text in the block, by its own left edge, at the menu's real width. */
function measureLabelAlignment(blockMarkup) {
  return runInChrome(
    blockMarkup,
    `
  const block = document.getElementById('anger-plate-block');
  const labels = Array.from(block.querySelectorAll('.setting-label, .toggle-label')).map((el) => ({
    text: el.textContent.trim(),
    left: Math.round(el.getBoundingClientRect().left * 100) / 100,
  }));
  const row = document.getElementById('anger-plate-offset-row');
  const menu = document.getElementById('context-menu');
  document.getElementById('out').textContent = JSON.stringify({
    labels,
    rowScrollWidth: row.scrollWidth,
    rowClientWidth: row.clientWidth,
    rowHeight: row.getBoundingClientRect().height,
    menuScrollWidth: menu.scrollWidth,
    menuClientWidth: menu.clientWidth,
  });`,
  );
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

  // Round 69 (1): the 「位置」 label is back, and it is the row's first child — not an `x:`-suffix
  // trick, so the label's left edge is the row's content edge, the same one 尺寸 / 强度 / 持续 use.
  assert.equal((ROW.match(/class="setting-label"/g) ?? []).length, 1, '位置行里的 setting-label 不是 1 个');
  assert.match(
    ROW,
    /<span class="setting-label" data-anger-plate-text="position">/,
    '「位置」标签没了（或没接上 data-anger-plate-text 填充链路）',
  );
  assert.ok(
    ROW.indexOf('data-anger-plate-text="position"') < ROW.indexOf('>x:<'),
    '「位置」标签不在行首（没有排在 x: 前面）',
  );

  // Round 69 (2): the reset is the content editor's ↺ icon button — the glyph is the markup, the
  // word rides `aria-label` / `title` from `src/local/strings.ts`'s `reset` key. It must NOT carry
  // `data-anger-plate-text`, or `fillAngerPlateLabels()` would write 「重置」 over the glyph.
  assert.match(
    ROW,
    /<button\b[^>]*class="inline-wardrobe-mini-btn anger-plate-icon-btn"[^>]*id="anger-plate-offset-reset"[^>]*type="button"/,
    '重置不再是共用的 ↺ 图标按钮（class/id/type 变了）',
  );
  assert.match(ROW, /id="anger-plate-offset-reset"[^>]*>↺<\/button>/, '重置按钮里不是 ↺ 字形');
  assert.match(ROW, /id="anger-plate-offset-reset"[^>]*data-anger-plate-title="reset"/, '↺ 没有 data-anger-plate-title="reset"（悬停没有字）');
  assert.ok(
    !/<button\b[^>]*id="anger-plate-offset-reset"[^>]*data-anger-plate-text=/.test(ROW),
    '重置按钮还挂着 data-anger-plate-text（填充会把 ↺ 写成「重置」）',
  );
  assert.match(
    read('src/menuMain.ts'),
    /angerPlateOffsetResetEl\?\.setAttribute\('aria-label', angerPlateLabel\('reset'\)\)/,
    'menuMain.ts 不再给 ↺ 补 aria-label（读屏只剩一个符号）',
  );
  // …and the old text-button rule is gone with the glyph (no orphan style left behind).
  assert.ok(
    !/#anger-plate-block\s+\.anger-plate-offset-reset\b/.test(CSS),
    'src/local/menu-overrides.css 里还留着 .anger-plate-offset-reset 的文字按钮样式',
  );

  // The CSS contract: one line by construction, and the reset button is inline.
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

test('anger plate: the five label texts share one left edge at 298 px', (t) => {
  // Round 69, owner report: 「电弧」 and the newly restored 「位置」 must line up with 尺寸 / 强度 / 持续.
  // Measured, not inspected: the whole `#anger-plate-block` in real Chrome at the menu's 298 px, with
  // both stylesheets loaded in the order the menu window loads them.
  const measured = measureLabelAlignment(BLOCK);
  if (!measured) {
    t.skip('本机没有 Chrome，跳过真实左对齐测量（结构锁已在上面跑过）');
    return;
  }
  const wanted = ['尺寸', '强度', '持续', '电弧', '位置'];
  for (const text of wanted) {
    assert.ok(
      measured.labels.some((l) => l.text === text),
      `量不到「${text}」标签（标签消失或被换成了别的元素）`,
    );
  }
  const five = wanted.map((text) => measured.labels.find((l) => l.text === text).left);
  const spread = Math.max(...five) - Math.min(...five);
  assert.ok(
    spread <= 0.5,
    `五个标签没左对齐：left = ${five.map((v, i) => `${wanted[i]}=${v}`).join(', ')}（差 ${spread.toFixed(2)}px）`,
  );
  // The block's title row shares the same edge, so nothing in the block sits 2 px out on its own.
  const title = measured.labels.find((l) => l.text === '愤怒字牌');
  assert.ok(title, '量不到块标题「愤怒字牌」');
  assert.ok(
    Math.abs(title.left - five[0]) <= 0.5,
    `块标题 left=${title.left} 与标签 left=${five[0]} 没对齐（差 ${(title.left - five[0]).toFixed(2)}px）`,
  );
  // Adding the label back must not push the round-67 one-liner over the menu's width.
  assert.ok(
    measured.rowScrollWidth <= measured.rowClientWidth,
    `位置行溢出：${measured.rowScrollWidth} > ${measured.rowClientWidth}`,
  );
  assert.ok(
    measured.menuScrollWidth <= measured.menuClientWidth,
    `菜单被撑宽：${measured.menuScrollWidth} > ${measured.menuClientWidth}`,
  );
});

test('anger plate: the position row fits 298 px without wrapping (normal and clamped)', (t) => {
  // The whole block, not just the row: every rule this file owns is scoped by `#anger-plate-block`,
  // so mounting the row on its own would measure a page that the menu never shows.
  const measured = measureInChrome(BLOCK);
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
