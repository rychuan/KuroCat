/**
 * Locks the MCP sign plate (`show_plate`), interactive decision (`ask_user`) plate sync,
 * and approval content preview popover across Orca, Claude Code, pi, and Antigravity.
 *
 *   node --test scripts/test-local-decision-mcp-and-approval.mjs
 */

import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import * as THREE from 'three';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.style = {};
    this.hidden = false;
    this.textContent = '';
    this.id = '';
    this.title = '';
    this.listeners = new Map();
    this._classes = new Set();
    this.classList = {
      add: (...names) => names.forEach((name) => this._classes.add(name)),
      remove: (...names) => names.forEach((name) => this._classes.delete(name)),
      contains: (name) => this._classes.has(name),
      toggle: (name, force) => {
        if (force) this._classes.add(name);
        else this._classes.delete(name);
      },
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  appendChild(child) {
    child.remove();
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...children) { children.forEach((child) => this.appendChild(child)); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    this.parentNode = null;
  }
  setAttribute(name, value) { this[name] = String(value); }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  contains(node) {
    if (node === this) return true;
    return this.walk().includes(node);
  }
  getBoundingClientRect() { return this.rect ?? { left: 10, top: 10, width: 120, height: 28, right: 130, bottom: 38 }; }
  walk(out = []) {
    for (const child of this.children) {
      out.push(child);
      child.walk(out);
    }
    return out;
  }
  querySelectorAll(selector) {
    const cls = selector.replace(/^\./, '');
    return this.walk().filter((element) => element._classes.has(cls));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

class FakeContext {
  constructor() { this.ops = []; }
  scale(...args) { this.ops.push(['scale', ...args]); }
  setTransform(...args) { this.ops.push(['setTransform', ...args]); }
  clearRect(...args) { this.ops.push(['clearRect', ...args]); }
  translate(...args) { this.ops.push(['translate', ...args]); }
  rotate(...args) { this.ops.push(['rotate', ...args]); }
  drawImage(...args) { this.ops.push(['drawImage', ...args]); }
  strokeText(...args) { this.ops.push(['strokeText', this.strokeStyle, this.lineWidth, ...args]); }
  fillText(...args) { this.ops.push(['fillText', this.fillStyle, ...args]); }
  beginPath() { this.ops.push(['beginPath']); }
  moveTo(...args) { this.ops.push(['moveTo', ...args]); }
  lineTo(...args) { this.ops.push(['lineTo', ...args]); }
  quadraticCurveTo(...args) { this.ops.push(['quadraticCurveTo', ...args]); }
  closePath() { this.ops.push(['closePath']); }
  fill() { this.ops.push(['fill', this.fillStyle]); }
  stroke() { this.ops.push(['stroke', this.strokeStyle, this.lineWidth]); }
}

class FakeCanvas extends FakeEl {
  constructor() {
    super('canvas');
    this.width = 0;
    this.height = 0;
    this.ctx = new FakeContext();
  }
  getContext(kind) { return kind === '2d' ? this.ctx : null; }
}

const body = new FakeEl('body');
const createdCanvases = [];
globalThis.HTMLElement = FakeEl;
globalThis.document = {
  body,
  documentElement: new FakeEl('html'),
  hidden: false,
  addEventListener() {},
  createElement: (tag) => {
    if (tag === 'canvas') {
      const canvas = new FakeCanvas();
      createdCanvases.push(canvas);
      return canvas;
    }
    return new FakeEl(tag);
  },
  getElementById: (id) => [body, ...body.walk()].find((element) => element.id === id) ?? null,
};

const nativeSetTimeout = globalThis.setTimeout;
globalThis.window = {
  document: globalThis.document,
  innerWidth: 420,
  innerHeight: 440,
  devicePixelRatio: 1,
  setTimeout: (fn, ms) => {
    const handle = nativeSetTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

const vite = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());

const {
  decisionFeedback,
  deriveAskPlateText,
  ASK_PLATE_KEY,
} = await vite.ssrLoadModule('/src/local/decisionFeedback.ts');
const {
  stepQuestionPlate,
  CUSTOM_PLATE_PALETTES,
} = await vite.ssrLoadModule('/src/local/questionPlate.ts');
const {
  showApprovalPopover,
  reportBubbleHitRect,
  hideApprovalPopover,
  unionNormalizedRects,
} = await vite.ssrLoadModule('/src/local/bubbleUi.ts');
const { AgentCompanionController } = await vite.ssrLoadModule('/src/agentCompanion.ts');

let now = 2_000_000;
const realDateNow = Date.now;
Date.now = () => now;
after(() => { Date.now = realDateNow; });

function makeController() {
  const host = new FakeEl('div');
  host.classList.add('agent-bubble-host');
  const controller = new AgentCompanionController({
    bubbleEl: host,
    getTarget: () => null,
    is3DTarget: () => true,
    allowSound: () => false,
    isTypingBlocked: () => false,
    onLayoutChange: () => {},
  });
  return { host, controller };
}

function makeStage() {
  body.children = [];
  createdCanvases.length = 0;
  const host = new FakeCanvas();
  host.id = 'pet-canvas-3d';
  host.rect = { left: 0, top: 0, width: 420, height: 440 };
  body.appendChild(host);
  const camera = new THREE.PerspectiveCamera(45, 420 / 440, 0.1, 100);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);
  const board = new THREE.Group();
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(2, 0.1, 1),
    new THREE.MeshBasicMaterial(),
    1,
  );
  mesh.position.set(0, 0, -3);
  board.add(mesh);
  board.updateMatrixWorld(true);
  return { camera, board };
}

test('MCP kind=plate raises and clears custom 3D plates without spawning a stray status bubble', () => {
  decisionFeedback.clear();
  const { host, controller } = makeController();
  const { camera, board } = makeStage();

  controller.handleEvent({
    kind: 'plate',
    status: 'waiting',
    source: 'Antigravity',
    session: 'agy-1',
    plateText: '要删吗?',
    plateTone: 'warn',
    ttlMs: 12_000,
    ts: now,
  });
  controller.flushBubbleRender();

  assert.equal(host.children.length, 0, 'plate event must not create a stray status pill');
  assert.deepEqual(decisionFeedback.activePlate(now), {
    key: 'agy-1',
    text: '要删吗?',
    tone: 'warn',
  });

  assert.equal(stepQuestionPlate(THREE, camera, board, now), true);
  const bake = createdCanvases[0];
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'fillText' && op[2] === '要删吗?'));
  assert.ok(bake.ctx.ops.some((op) => op[0] === 'stroke' && op[1] === CUSTOM_PLATE_PALETTES.warn.glow));

  // Clearing removes the plate cleanly.
  controller.handleEvent({
    kind: 'plate',
    status: 'idle',
    source: 'Antigravity',
    session: 'agy-1',
    ts: now + 100,
  });
  assert.equal(decisionFeedback.activePlate(now + 100), null);
});

test('deriveAskPlateText extracts tool names and /ask plate takes priority over custom plates', () => {
  decisionFeedback.clear();
  assert.equal(deriveAskPlateText({ plateText: '选方案', source: 'pi' }), '选方案');
  assert.equal(deriveAskPlateText({ source: 'Claude Code · Bash' }), 'Bash?');
  assert.equal(deriveAskPlateText({ source: 'Claude Code · Edit' }), 'Edit?');
  assert.equal(deriveAskPlateText({ source: 'Antigravity' }), '?');

  decisionFeedback.setCustomPlate('pi-1', 'PASS!', 'success', 20_000, now);
  const label = decisionFeedback.setAskPlate({ source: 'Claude Code · Bash', timeoutMs: 30_000 }, now);
  assert.equal(label, 'Bash?');
  assert.deepEqual(decisionFeedback.activePlate(now), {
    key: ASK_PLATE_KEY,
    text: 'Bash?',
    tone: 'decision',
  });

  decisionFeedback.clearAskPlate();
  assert.deepEqual(decisionFeedback.activePlate(now), {
    key: 'pi-1',
    text: 'PASS!',
    tone: 'success',
  });
});

test('waiting status with detail feeds tooltip and hover approval popover on document.body', () => {
  decisionFeedback.clear();
  hideApprovalPopover();
  body.children = [];

  const { host, controller } = makeController();
  controller.handleEvent({
    kind: 'status',
    status: 'waiting',
    source: 'sockeye',
    session: 'term_abc123',
    tool: 'Bash',
    text: 'Bash · 等你确认操作',
    detail: 'Bash: cargo test --lib',
    ttlMs: 180_000,
    ts: now,
  });
  controller.flushBubbleRender();

  const pill = host.children[0];
  assert.ok(pill, 'waiting pill rendered');
  assert.ok(
    pill.title.includes('Bash: cargo test --lib'),
    `pill tooltip should include approval detail, got: ${pill.title}`,
  );

  const detail = decisionFeedback.detailOf('term_abc123', now);
  assert.ok(detail);
  assert.equal(detail.detail, 'Bash: cargo test --lib');

  const popover = showApprovalPopover(host, pill, detail);
  assert.ok(popover, 'approval popover created');
  assert.equal(popover.parentNode, body, 'popover must be mounted on document.body');
  assert.equal(popover.querySelector('.local-approval-detail')?.textContent, 'Bash: cargo test --lib');
  const btns = popover.querySelectorAll('.local-approval-btn').map((b) => b.textContent);
  assert.deepEqual(btns, ['↗ 跳转终端', '📋 复制']);

  // Non-Orca session omits the Orca terminal jump button while keeping copy.
  hideApprovalPopover();
  const nonOrca = showApprovalPopover(host, pill, {
    sessionKey: 'claude-standalone-1',
    detail: 'Edit: src/local/bubbleUi.ts',
    source: 'Claude Code',
    tool: 'Edit',
    updatedAt: now,
  });
  assert.deepEqual(
    nonOrca.querySelectorAll('.local-approval-btn').map((b) => b.textContent),
    ['📋 复制'],
  );
  hideApprovalPopover();

  // Transitioning to done clears the stored approval detail.
  controller.handleEvent({
    kind: 'status',
    status: 'done',
    source: 'sockeye',
    session: 'term_abc123',
    text: '任务完成！',
    ttlMs: 6_500,
    ts: now + 500,
  });
  assert.equal(decisionFeedback.detailOf('term_abc123', now + 500), null);
});

test('an approval popover ends on its own once the pill it belongs to is gone', () => {
  // Found in the audit of local/5.3.1-2: the popover only closed on mouse-out, Escape, another pill
  // or its own buttons. When the pill disappeared under a pointer that did not move (the turn
  // finished), it stayed on screen and kept its rectangle in the click-through mask.
  decisionFeedback.clear();
  hideApprovalPopover();
  body.children = [];
  const { host, controller } = makeController();
  controller.handleEvent({
    kind: 'status',
    status: 'waiting',
    source: 'sockeye',
    session: 'term_gone456',
    tool: 'Bash',
    text: 'Bash · 等你确认操作',
    detail: 'Bash: rm -rf build',
    ttlMs: 180_000,
    ts: now,
  });
  controller.flushBubbleRender();
  const pill = host.children[0];
  const detail = decisionFeedback.detailOf('term_gone456', now);
  const popover = showApprovalPopover(host, pill, detail);
  assert.equal(popover.parentNode, body, 'popover is up');

  // The pill is still on screen: a report changes nothing.
  reportBubbleHitRect(host);
  assert.equal(popover.parentNode, body, 'closed while its pill was still there');

  // The stack re-renders with a new element for the same session: still that session's pill.
  host.children = [host.children[0]];
  reportBubbleHitRect(host);
  assert.equal(popover.parentNode, body, 'closed although the session still has a pill');

  // The stack re-renders without any pill for that session; the pointer never leaves.
  host.children = [];
  reportBubbleHitRect(host);
  assert.equal(popover.parentNode, null, 'the popover outlived the pill it belongs to');
  reportBubbleHitRect(host);
});

test('unionNormalizedRects merges pill stack and open popover hit boxes cleanly', () => {
  assert.deepEqual(
    unionNormalizedRects([0.2, 0.05, 0.4, 0.1], [0.15, 0.18, 0.5, 0.25]),
    [0.15, 0.05, 0.5, 0.38],
  );
  assert.deepEqual(unionNormalizedRects([0.2, 0.1, 0.3, 0.1], null), [0.2, 0.1, 0.3, 0.1]);
  assert.equal(unionNormalizedRects(null, null), null);
});

test('Rust decision_mcp, orca adapter, and Orca bridge stay wired without growing LOCAL-FORK markers', () => {
  const decisionMcp = read('src-tauri/src/local/decision_mcp.rs');
  assert.ok(decisionMcp.includes('"name": "show_plate"'));
  assert.ok(decisionMcp.includes('"name": "ask_user"'));

  const mcp = read('src-tauri/src/mcp.rs');
  assert.ok(mcp.includes('crate::local::decision_mcp::extra_tool_definitions()'));
  assert.ok(mcp.includes('crate::local::decision_mcp::try_execute_tool('));

  const orca = read('src-tauri/src/orca.rs');
  assert.ok(orca.includes('fn orca_detail('));

  const bridge = read('orca-plugin/kurocat-bridge/src/kurocat.ts');
  assert.ok(bridge.includes('export function summarizeToolInput('));
  assert.ok(bridge.includes('...(event.detail ? { detail: event.detail } : {})'));
});

test('a detail line that arrives through the command-line hook is redacted like the bridge one', () => {
  // Found in the audit of local/5.3.1-2: the bridge blanks credentials before it sends a detail
  // line, but the hook path copied the command through verbatim, and the detail is both shown on
  // hover and copied to the clipboard when the terminal jump is unavailable.
  const mcp = read('src-tauri/src/mcp.rs');
  const summary = mcp.slice(
    mcp.indexOf('fn summarize_hook_tool_detail('),
    mcp.indexOf('fn build_hook_ask_request('),
  );
  assert.equal(
    summary.split('crate::local::redact::clean_detail(s, 220)').length - 1,
    2,
    'the hook detail summary no longer redacts both of the places it builds a line',
  );
  assert.ok(!/clean_ask_text\(s, 220\)/.test(summary), 'a hook detail line skips the redactor');
  const redact = read('src-tauri/src/local/redact.rs');
  assert.match(redact, /pub fn redact_secrets\(/);
  assert.match(read('src-tauri/src/local/mod.rs'), /^pub mod redact;$/m, 'the redactor is not compiled in');
});
