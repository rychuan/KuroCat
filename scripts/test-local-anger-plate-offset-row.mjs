/**
 * Round 67: the anger plate's position row is one line — `x: [ ] y: [ ] 重置` — inside the menu's
 * 298 px width. Round 69 put the missing 「位置」 label back at its left end and turned the reset into
 * the content editor's ↺ icon button. Round 71 gave the owner the spacing he drew himself, and round
 * 72 removed the `|` between the two fields (owner: 「把 | 去掉吧，留两个空格的位置就可以」):
 *
 *     位置                    x: [  ] y: [  ] ↺
 *
 *   node scripts/test-local-anger-plate-offset-row.mjs
 *
 * Four halves:
 *
 *   1. **structure**, from the real `menu.html`: one container holding the label, both inputs and the
 *      reset button, inline `x:`/`y:` prefixes, no `% KW` text, no second reset row, and the reset is
 *      the shared icon button (glyph `↺`, word in `aria-label` / `title`) rather than a text button.
 *      Round 71 adds the two structural pieces of the owner's drawing: the `位置` label stays OUTSIDE
 *      the cluster (`.anger-plate-offset-controls`, a `<span>` so the row is still one `<div>`) while
 *      `x: / [ ] y: [ ] / ↺` live inside it; round 72 requires that NO separator element sits between
 *      the two fields — the gap is two spaces of CSS, not a `|` span;
 *   2. **layout**, in a real headless Chrome (the only engine that gives `scrollWidth`/`clientWidth`):
 *      the row must not overflow or wrap at a 298 px menu, in both the normal and the clamped state,
 *      and the clamped badge must not grow the row past 1.1× its natural height;
 *   3. **spacing** (round 71, extended in 72), same Chrome: the axis→field gap IS two spaces of the
 *      axis font (measured against a real `'  '` span, not a guess), the field→field gap is that same
 *      two spaces (it replaced the `|`), no other gap in the row beats it, and the ↺ shares the row's
 *      right edge (so the cluster is really flush right);
 *   4. **alignment** (round 69), same Chrome: the whole `#anger-plate-block` is mounted at 298 px and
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
const MENU = read('src/local/angerPlateMenu.ts');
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
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--allow-file-access-from-files',
      `--user-data-dir=${path.join(dir, 'profile')}`,
      '--virtual-time-budget=6000',
      '--dump-dom',
      `file://${page}`,
    ];
    // Launching Chrome now and then fails outright when many test files start one at the same
    // time — the run flakes before it measures anything. Only a failed launch is retried; what the
    // page measures is never retried, and a second failure is reported with Chrome's own words.
    const dom = launchChrome(chrome, args);
    const m = /<pre id="out">([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(m && m[1] !== 'pending', 'Chrome 没有跑完位置行测量');
    return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function launchChrome(chrome, args) {
  const options = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 };
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return execFileSync(chrome, args, options);
    } catch (error) {
      lastError = error;
    }
  }
  const why = String(lastError?.stderr ?? '').trim().split('\n').slice(-3).join(' | ');
  const message = `Chrome 启动失败（已重试一次）：${lastError?.message ?? lastError}${why ? ` — ${why}` : ''}`;
  const wrapped = new Error(message);
  wrapped.cause = lastError;
  throw wrapped;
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
  const label = row.querySelector('.setting-label');
  const controls = row.querySelector('.anger-plate-offset-controls');
  const axes = Array.from(row.querySelectorAll('.anger-plate-offset-axis'));
  const x = document.getElementById('anger-plate-offset-x');
  const y = document.getElementById('anger-plate-offset-y');
  const box = (el) => el.getBoundingClientRect();
  const px = (v) => Math.round(v * 100) / 100;
  // The owner's unit for this row is 「约 2 个空格」 at the axis font size, so the reference is a real
  // two-space span in that font, not a number copied into the test.
  const probe = document.createElement('span');
  probe.style.whiteSpace = 'pre';
  probe.style.font = getComputedStyle(axes[0]).font;
  probe.textContent = '  ';
  axes[0].after(probe);
  const twoSpaces = px(box(probe).width);
  probe.remove();
  const before = {
    scrollWidth: row.scrollWidth,
    clientWidth: row.clientWidth,
    height: rect.height,
    width: rect.width,
    inputs,
    buttonInRow: Boolean(button),
    buttonRight: button ? button.getBoundingClientRect().right : null,
    rowRight: rect.right,
    controlsInRow: Boolean(controls),
    twoSpaces,
    // Every horizontal gap the owner can see, edge to edge — no flex gap property involved, so a
    // stray gap anywhere in the cluster shows up here as one more number to beat the axis gap.
    gaps: {
      axisToInputX: px(box(x).left - box(axes[0]).right),
      axisToInputY: px(box(y).left - box(axes[1]).right),
      // Round 72: no separator between the fields any more — the gap runs from the X field straight
      // to the y: axis label that follows it, and it must be the same two-space unit as elsewhere.
      inputXToAxisY: px(box(axes[1]).left - box(x).right),
      inputYToButton: px(box(button).left - box(y).right),
    },
    // The label is on the left, the cluster on the right: the free space between them is the only
    // gap allowed to be wide, and 「位置」must still be the leftmost thing in the row.
    labelToControls: px(box(controls).left - box(label).right),
    labelLeft: px(box(label).left),
    controlsRight: px(box(controls).right),
    labelIsFirst: row.firstElementChild === label,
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

test('anger plate: menu.html keeps one mount and attach injects before querying controls', () => {
  const html = read('menu.html');
  const source = read('src/local/angerPlateMenu.ts');
  assert.equal((html.match(/LOCAL-FORK:/g) ?? []).length, 1);
  assert.match(html, /<div id="anger-plate-mount" data-anger-plate-mount><\/div>/);
  assert.ok(!html.includes('id="anger-plate-block"'), '字牌块仍内联在 menu.html');
  assert.ok(html.indexOf('id="anger-plate-mount"') < html.indexOf('id="sw-emotion-hotkeys"'), '锚点离开表情快捷键之前的位置');
  for (const id of ['anger-plate-block', 'anger-plate-scale', 'anger-plate-offset-row', 'anger-plate-content-editor', 'anger-plate-line-template', 'anger-plate-preset-list-template']) {
    assert.ok(source.includes(`id="${id}"`), `注入片段缺少 #${id}`);
  }
  const attach = source.slice(source.indexOf('export function attachAngerPlateMenu'));
  const injectAt = attach.indexOf('mount.innerHTML = ANGER_PLATE_MENU_MARKUP');
  const queryAt = attach.indexOf("document.getElementById('anger-plate-scale')");
  assert.ok(injectAt >= 0 && queryAt > injectAt, 'attach 没有先注入再查询控件');
});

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
  // Round 66–72 shape, kept here so the plate suite does not need a second copy of this test:
  assert.match(ROW, /id="anger-plate-offset-x"[\s\S]{0,240}min="-50"[\s\S]{0,80}max="50"/);
  assert.match(ROW, /id="anger-plate-offset-y"[\s\S]{0,240}min="-50"[\s\S]{0,80}max="50"/);
  assert.match(ROW, /class="setting-label" data-anger-plate-text="position"/, '「位置」标识没了');
  assert.ok(
    ROW.indexOf('data-anger-plate-text="position"') < ROW.indexOf('class="anger-plate-offset-controls"'),
    '「位置」标签被包进了控件容器（会跟着控件一起靠右）',
  );
  assert.ok(!ROW.includes('anger-plate-offset-sep'), '位置行里还有分隔符元素');
  assert.match(ROW, /id="anger-plate-offset-reset"[\s\S]{0,240}>↺<\/button>/, '重置不是 ↺ 图标');
  assert.ok(!/<button\b[^>]*id="anger-plate-offset-reset"[^>]*is-armed/.test(ROW), '重置带着 is-armed');
  const strings = read('src/local/strings.ts');
  for (const key of ['position', 'reset', 'clamped', 'offsetUnit']) {
    assert.ok(strings.includes(key + ':'), `strings 缺少 ${key}`);
  }
  // Round 73 (cleanup lock): the keys must still be REFERENCED, not just present — each rides a
  // markup hook that fillAngerPlateLabels() fills. A key orphaned in strings.ts (hook renamed or
  // deleted) would silently leave the row unfilled, and the presence check above cannot see it.
  assert.ok(ROW.includes('data-anger-plate-text="position"'), 'position 键失去 markup 引用（位置标签不再被填充）');
  assert.ok(ROW.includes('data-anger-plate-title="reset"'), 'reset 键失去 markup 引用（↺ 悬停没有字）');
  assert.ok(ROW.includes('data-anger-plate-title="offsetUnit"'), 'offsetUnit 键失去 markup 引用（行标题没有单位说明）');
  assert.ok(MENU.includes('data-anger-plate-text="clamped"'), 'clamped 键失去 markup 引用（徽标不再被填充）');
  // Round 73: no literal `|` between the fields either — the element-name check above cannot see a
  // separator smuggled back under a different class (owner round 72: two spaces, not a bar).
  assert.ok(!ROW.includes('>|<'), '位置行里塞回了字面量 | 分隔符');
  assert.ok(!/>\s*\|\s*</.test(ROW), '位置行里塞回了带空白的 | 分隔符');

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

  // Round 71 (owner's drawing `位置 …… x: [ ] | y: [ ] ↺`): the controls are their own cluster — axis
  // labels, both fields, the `|` and the ↺ — pushed against the right edge by
  // `.anger-plate-offset-controls { margin-left: auto }`. The label must stay OUTSIDE that container,
  // or it would be dragged right with the cluster.
  assert.equal(
    (ROW.match(/class="anger-plate-offset-controls"/g) ?? []).length,
    1,
    '位置行没有唯一的 .anger-plate-offset-controls 容器（控件没法整簇靠右）',
  );
  const labelClose = ROW.indexOf('</span>', ROW.indexOf('data-anger-plate-text="position"'));
  const controlsOpen = ROW.indexOf('class="anger-plate-offset-controls"');
  assert.ok(labelClose >= 0 && labelClose < controlsOpen, '「位置」标签被包进了控件容器（会跟着一起靠右）');
  assert.ok(
    controlsOpen < ROW.indexOf('>x:<') &&
      ROW.indexOf('>x:<') < ROW.indexOf('id="anger-plate-offset-x"') &&
      ROW.indexOf('id="anger-plate-offset-x"') < ROW.indexOf('id="anger-plate-offset-y"') &&
      ROW.indexOf('id="anger-plate-offset-y"') < ROW.indexOf('id="anger-plate-offset-reset"'),
    '控件容器里的顺序不是 x: → X 框 → Y 框 → ↺',
  );
  // Round 72: the `|` between the two fields is gone — there must be NO separator element left in
  // the row (the gap is CSS now), and the two fields must still be in order with the `y:` axis
  // strictly between them (a stray axis anywhere else reads as a typo).
  assert.ok(
    !ROW.includes('anger-plate-offset-sep'),
    '位置行里还有分隔符元素（`|` 已经换成两个空格的空隙）',
  );
  assert.ok(
    ROW.indexOf('id="anger-plate-offset-x"') < ROW.indexOf('>y:<') &&
      ROW.indexOf('>y:<') < ROW.indexOf('id="anger-plate-offset-y"'),
    '`y:` 轴标不在 X 框与 Y 框之间（分隔符被删过头了）',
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
    read('src/local/angerPlateMenu.ts'),
    /offsetResetEl\?\.setAttribute\('aria-label', angerPlateLabel\('reset'\)\)/,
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

  // Round 71: the cluster is the thing that is right-aligned, and its internal spacing is explicit
  // (not the row's `gap`), so the axis→field gap can be the widest gap in the row by construction.
  const controlsRule = /#anger-plate-block \.anger-plate-offset-controls\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(controlsRule, '控件容器的 CSS 规则没了（整簇靠右失效）');
  assert.match(controlsRule[1], /margin-left:\s*auto/, '控件容器没有 margin-left:auto（不会靠右）');
  assert.match(controlsRule[1], /display:\s*flex/, '控件容器不是 flex');
  assert.match(controlsRule[1], /align-items:\s*center/, '控件容器没有居中对齐（轴标会错位）');
  // Round 72: the gap the `|` used to occupy belongs to the X field now, and it is the SAME 6.75 px
  // two-space unit the axis uses on its own right side. Declared on `input + .anger-plate-offset-axis`
  // — i.e. on the X field's next sibling, so the Y field→↺ gap (owned by the icon-button rule) is not
  // touched by it. The pixel truth is measured in Chrome below; this locks the declaration in the
  // stylesheet so a missing or doubled margin shows up even where no Chrome exists.
  const fieldGapRule =
    /#anger-plate-block \.anger-plate-offset-input \+ \.anger-plate-offset-axis\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(fieldGapRule, '两框之间（X 框 → `y:` 轴标）的空隙规则没了');
  assert.match(
    fieldGapRule[1],
    /margin-left:\s*6\.75px/,
    '两框之间的空隙不是轴标那个 6.75px 标尺（两个空格）',
  );
  assert.ok(
    !/anger-plate-offset-sep/.test(CSS),
    'src/local/menu-overrides.css 里还有分隔符的样式（元素已经删了）',
  );
  // Round 71: the row keeps no flex gap of its own — every visible gap is owned by the item that
  // makes it, so the 2-space axis gap cannot be inflated by a stray `gap: 4px`.
  assert.match(rowRule[1], /gap:\s*0\b/, '位置行还留着 flex gap（会把轴标空隙撑大）');
});

test('anger plate: resetting writes both offsets to 0 and the inputs follow', () => {
  // The one-click reset is a normal settings patch (not the content editor's two-step restore), and
  // the row's visual writer copies both values back into the numbers — 0 included.
  const menu = read('src/local/angerPlateMenu.ts');
  assert.match(
    menu,
    /offsetResetEl\?\.addEventListener\('click', \(\) => \{\s*host\.applySettingsPatch\(\{ angerPlateOffsetX: 0, angerPlateOffsetY: 0 \}\);/,
  );
  assert.ok(!/angerPlateOffsetResetEl[\s\S]{0,300}restoreAngerPlateContent/.test(menu), '重置接上了内容还原');
  assert.match(menu, /offsetXEl\.value = String\(Math\.round\(x \* 100\)\)/, 'X 输入框不回显设置');
  assert.match(menu, /offsetYEl\.value = String\(Math\.round\(y \* 100\)\)/, 'Y 输入框不回显设置');
  assert.match(menu, /angerPlateOffsetX: clampAngerPlateOffset\(Number\(offsetXEl\.value\) \/ 100\)/);
  assert.match(menu, /angerPlateOffsetY: clampAngerPlateOffset\(Number\(offsetYEl\.value\) \/ 100\)/);
  // Round 73 (cleanup lock): the save rides the CHANGE event explicitly — the payload regexes above
  // would also match an `input`-event handler, which would save on every keystroke instead of once.
  assert.match(
    menu,
    /offsetXEl[\s\S]{0,400}offsetXEl\.addEventListener\('change', \(\) => \{\s*host\.applySettingsPatch\(\{ angerPlateOffsetX: clampAngerPlateOffset/,
    'X 框的 change 接线没了（保存不再由 change 触发）',
  );
  assert.match(
    menu,
    /offsetYEl[\s\S]{0,400}offsetYEl\.addEventListener\('change', \(\) => \{\s*host\.applySettingsPatch\(\{ angerPlateOffsetY: clampAngerPlateOffset/,
    'Y 框的 change 接线没了（保存不再由 change 触发）',
  );
  assert.ok(!/angerPlateOffsetResetEl[\s\S]{0,300}is-armed/.test(menu), '重置变成了两步确认');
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
  const wanted = ['尺寸', '蓄力时长', '电弧', '位置'];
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

test('anger plate: the position row is packed — 2-space gaps everywhere, no `|`, ↺ on the right edge', (t) => {
  // Round 71, owner's drawing; round 72 removed the `|` and kept two spaces in its place. Every
  // number here is measured edge-to-edge in real Chrome at the menu's 298 px; the reference for
  // 「2 个空格」 is a real `'  '` span in the axis font, so the test cannot drift from the font the
  // owner sees.
  const measured = measureInChrome(BLOCK);
  if (!measured) {
    t.skip('本机没有 Chrome，跳过真实间距测量（结构锁已在上面跑过）');
    return;
  }
  const b = measured.before;
  const g = b.gaps;
  assert.ok(b.controlsInRow, '整行里找不到 .anger-plate-offset-controls 容器');
  assert.ok(b.labelIsFirst, '「位置」标签不是行的第一个元素（被挪到控件后面了）');

  // 1) axis → field IS two spaces (5–7 px at this `0.75rem` size). ±0.75 px covers subpixel layout.
  assert.ok(
    Math.abs(g.axisToInputX - b.twoSpaces) <= 0.75,
    `轴标→X 框空隙 ${g.axisToInputX}px 不是 2 个空格（${b.twoSpaces}px）`,
  );
  assert.ok(
    Math.abs(g.axisToInputY - b.twoSpaces) <= 0.75,
    `轴标→Y 框空隙 ${g.axisToInputY}px 不是 2 个空格（${b.twoSpaces}px）`,
  );
  assert.ok(b.twoSpaces >= 5 && b.twoSpaces <= 7, `2 个空格在这套字体下是 ${b.twoSpaces}px，不在 5–7px（字号变了？）`);

  // 2) Round 72: the gap between the two fields (X field → `y:` axis) is that SAME two spaces — it
  //    is literally where the `|` used to be, so if it shrank to nothing the row would read as one
  //    joined cluster, and if it grew it would beat the axis gap.
  assert.ok(
    Math.abs(g.inputXToAxisY - b.twoSpaces) <= 0.75,
    `两框之间的空隙 ${g.inputXToAxisY}px 不是两个空格（${b.twoSpaces}px）`,
  );

  // 3) No gap in the row may be wider than the 2-space unit — including the ↺'s, which shares it.
  for (const [name, value] of Object.entries(g)) {
    assert.ok(
      value <= g.axisToInputX + 0.01,
      `行里出现了比基准空隙更大的空隙：${name} = ${value}px > ${g.axisToInputX}px`,
    );
  }

  // 4) The cluster is flush right: ↺ and the container both end on the row's right edge, and the
  //    only wide space in the row is the one between 「位置」 and the cluster.
  assert.ok(
    Math.abs(b.rowRight - b.buttonRight) <= 0.5,
    `↺ 没贴右边缘：差 ${(b.rowRight - b.buttonRight).toFixed(2)}px`,
  );
  assert.ok(
    Math.abs(b.rowRight - b.controlsRight) <= 0.5,
    `控件容器没贴右边缘：差 ${(b.rowRight - b.controlsRight).toFixed(2)}px`,
  );
  assert.ok(
    b.labelToControls > g.axisToInputX,
    `「位置」与控件之间没有多余空白（${b.labelToControls}px）——控件没靠右`,
  );
  assert.ok(b.labelLeft > 0, '「位置」标签被挤到行外');
  // …and it is still a single line (the same guarantee as the layout test, restated where the
  // spacing is asserted, because a too-wide cluster would wrap before it overflowed).
  assert.ok(b.scrollWidth <= b.clientWidth, `位置行溢出：${b.scrollWidth} > ${b.clientWidth}`);
  assert.ok(b.height <= 26, `位置行高 ${b.height}px（换行了）`);
});

test('anger plate: the `|` separator cannot come back (round 72 owner decision, guarded)', () => {
  // Round 72 removed the `x | y` bar for good (owner: 「把 | 去掉吧，留两个空格的位置就可以」).
  // This guard is the dedicated "防止 | 回来" lock: markup carries no separator under ANY name,
  // the stylesheet carries no separator rule, and the field-to-field gap is still the two-space
  // unit — declared as the same 6.75 px ruler the axis gap uses, and measured against a real
  // two-space span in Chrome where one exists (the spacing test above owns the pixel truth).
  assert.ok(!ROW.includes('anger-plate-offset-sep'), '位置行里回来了分隔符元素（.anger-plate-offset-sep）');
  assert.ok(!ROW.includes('>|<'), '位置行里塞回了字面量 | 分隔符');
  assert.ok(!/>\s*\|\s*</.test(ROW), '位置行里塞回了带空白的 | 分隔符');
  assert.ok(!/class="[^"]*\bsep\b[^"]*"/.test(ROW), '位置行里出现了任何 sep 类的元素');
  assert.ok(!/anger-plate-offset-sep/.test(CSS), 'menu-overrides.css 里回来了 .anger-plate-offset-sep 规则');
  assert.ok(!/\.anger-plate-offset-sep\b/.test(CSS), 'menu-overrides.css 里回来了分隔符选择器');
  // The gap that replaced the bar is still the axis ruler: 6.75px on the X field's next sibling.
  const fieldGapRule =
    /#anger-plate-block \.anger-plate-offset-input \+ \.anger-plate-offset-axis\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(fieldGapRule, '两框之间的空隙规则没了（| 的位置变成零空隙或别的值）');
  assert.match(
    fieldGapRule[1],
    /margin-left:\s*6\.75px/,
    '两框之间的空隙不再是 6.75px 两个空格标尺（语义：与轴标→框的空隙同一个单位）',
  );
  // The row itself must not reintroduce a flex gap that would inflate every space past the ruler.
  const rowRule = /#anger-plate-block \.anger-plate-offset-row\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(rowRule, '位置行的 CSS 规则没了');
  assert.match(rowRule[1], /gap:\s*0\b/, '位置行回来了 flex gap（会把两个空格撑大）');
});
