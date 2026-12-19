import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const vite = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
const layout = await vite.ssrLoadModule('/src/local/bubbleLayout.ts');
const render = await vite.ssrLoadModule('/src/local/bubbleRender.ts');
const { ANGER_PLATE_MENU_MARKUP } = await vite.ssrLoadModule('/src/local/angerPlateMenu.ts');
await vite.close();

const anchor = (desiredBottomPx = 300, builtInHeadroomPx = 20) => ({ desiredBottomPx, builtInHeadroomPx });

test('bubble layout computes headroom and clamping from the whole stack', () => {
  assert.deepEqual(
    layout.computeAgentBubbleStackLayout({ anchor: anchor(), stackHeightPx: 100, visible: true, stageHeight: 440, windowHeight: 500, appliedHeadroomPx: 60 }),
    { bottomPx: 300, headroomPx: 80, clamped: false },
  );
  assert.deepEqual(
    layout.computeAgentBubbleStackLayout({ anchor: anchor(), stackHeightPx: 480, visible: true, stageHeight: 440, windowHeight: 500, appliedHeadroomPx: 60 }),
    { bottomPx: 14, headroomPx: 460, clamped: true },
  );
  assert.deepEqual(
    layout.computeAgentBubbleStackLayout({ anchor: anchor(250, -30), stackHeightPx: 90, visible: false, stageHeight: 440, windowHeight: 500 }),
    { bottomPx: 250, headroomPx: 0, clamped: false },
  );
});

const bubble = (key, tone, seq, extra = {}) => ({
  key,
  label: 'sockeye',
  text: key,
  meta: '',
  tone,
  status: tone,
  seq,
  ...extra,
});

test('eviction drops the least urgent then oldest session, never the protected key', () => {
  const entries = [bubble('work', 'working', 100), bubble('wait', 'waiting', 1), bubble('done', 'done', 200), bubble('error', 'error', 2)];
  assert.equal(render.selectBubbleEvictionKey(entries, 'new'), 'done');
  assert.equal(render.selectBubbleEvictionKey(entries, 'done'), 'work');
  assert.equal(render.selectBubbleEvictionKey([bubble('only', 'done', 1)], 'only'), null);
});

test('pill collection groups identical text, keeps urgency and reads the phase clock', () => {
  const entries = [
    bubble('a', 'working', 4, { text: 'same', meta: '$1' }),
    bubble('b', 'working', 8, { text: 'same', meta: '$1' }),
    bubble('c', 'waiting', 2, { text: 'confirm' }),
  ];
  const pills = render.collectBubblePills(entries, (key) => ({ a: 100, b: 200, c: 300 })[key]);
  assert.equal(pills.length, 2);
  assert.equal(pills[0].sessionKey, 'c');
  assert.equal(pills[0].priority, 0);
  assert.equal(pills[0].startedAt, 300);
  assert.equal(pills[1].count, 2);
  assert.equal(pills[1].seq, 8);
  assert.equal(pills[1].priority, 2);
  assert.equal(pills[1].startedAt, 100, '分组保留首个会话的时钟，与旧实现一致');
  assert.equal(pills[1].meta, '$1');
});

test('pill view formats age, tooltip and click target without touching the group key', () => {
  const now = 1_000_000_000;
  const [pill] = render.collectBubblePills([bubble('term_a', 'working', 1, { text: 'Bash 中…', meta: '$0.20' })], () => now - 125_000);
  pill.count = 2;
  const view = render.bubblePillView(pill, now);
  assert.equal(view.formatted, '💻 sockeye ×2 · Bash 中… · 2m');
  assert.ok(view.tooltip.includes('Bash 中… · 2m'));
  assert.ok(view.tooltip.includes('共 2 个会话'));
  assert.ok(view.tooltip.includes('$0.20'));
  assert.equal(view.jumpKey, 'term_a');
});

test('DOM order comparison preserves the old settled-array semantics', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const extra = { id: 'extra' };
  assert.equal(render.bubbleOrderChanged([a, b], [a, b]), false);
  assert.equal(render.bubbleOrderChanged([b, a], [a, b]), true);
  assert.equal(render.bubbleOrderChanged([a], [a, extra]), false, '旧实现忽略 settled 尾部多余节点');
  assert.equal(render.bubbleOrderChanged([a, b], [a]), true);
});

test('the runtime menu markup export contains every control after template unescaping', () => {
  for (const id of ['anger-plate-block', 'anger-plate-scale', 'anger-plate-hold', 'anger-plate-offset-x', 'anger-plate-offset-y', 'anger-plate-content-editor', 'anger-plate-line-template', 'anger-plate-preset-list-template']) {
    assert.ok(ANGER_PLATE_MENU_MARKUP.includes(`id="${id}"`), `运行时注入 HTML 缺少 #${id}`);
  }
  assert.ok(ANGER_PLATE_MENU_MARKUP.includes('`data-anger-plate-symbols`'), '模板注释的转义没有还原');
});

test('agentCompanion keeps only calls into the extracted local modules', () => {
  const hot = read('src/agentCompanion.ts');
  const barrel = read('src/local/index.ts');
  assert.match(hot, /computeAgentBubbleStackLayout, type AgentBubbleStackLayout, type AgentBubbleStackLayoutInput/);
  assert.match(hot, /selectBubbleEvictionKey\(this\.bubbles\.values\(\), keepKey\)/);
  assert.match(hot, /collectBubblePills\(this\.bubbles\.values\(\), \(key\) => this\.phaseClock\.startedAt\(key\)\)/);
  assert.match(hot, /bubblePillView\(g, Date\.now\(\)\)/);
  assert.match(hot, /bubbleOrderChanged\(orderedEls, settled\)/);
  assert.ok(!hot.includes('export function computeAgentBubbleStackLayout('), '堆叠布局又内联回热文件');
  assert.ok(!hot.includes('const rank = bubbleTonePriority(entry.tone)'), '淘汰规则又内联回热文件');
  assert.ok(!hot.includes('const groupKey = `${b.tone}'), 'pill 聚合又内联回热文件');
  assert.ok(!hot.includes('const shownText = bubbleText('), 'pill 文案映射又内联回热文件');
  for (const needle of ["from './bubbleLayout'", "from './bubbleRender'"]) assert.ok(barrel.includes(needle), `local barrel 少了 ${needle}`);
});
