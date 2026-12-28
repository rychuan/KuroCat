import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, ws: false },
});
after(() => vite.close());

const layoutModule = await vite.ssrLoadModule('/src/keyboardLayout.ts');
const {
  ALICE_KEY_BY_ID,
  ALICE_KEY_DEFS,
  ALICE_LAYOUT,
  ALICE_MODEL_IDS,
} = await vite.ssrLoadModule('/src/local/aliceLayoutData.ts');
// The original keycap manifest is not part of the repo (a scratch folder).
const manifestPath = '/tmp/kurocat-plan/orca-tighten-00/keycraft-keycap-models.json';
const manifestMissing = !existsSync(manifestPath);
const sourceModels = manifestMissing ? null : JSON.parse(readFileSync(manifestPath, 'utf8'));
const { ensureAliceLayoutButtons } = await vite.ssrLoadModule('/src/local/aliceLayoutMenu.ts');

test('Alice layout: registered as the fifth layout without changing the fallback or old layouts', () => {
  assert.equal(layoutModule.isKeyboardLayoutId('alice'), true);
  assert.equal(layoutModule.normalizeKeyboardLayout('alice'), 'alice');
  assert.equal(layoutModule.normalizeKeyboardLayout('invalid'), '65');
  assert.equal(layoutModule.normalizeKeyboardLayout(undefined), '65');
  assert.equal(layoutModule.getKeyboardLayout('alice'), ALICE_LAYOUT);
  assert.equal(layoutModule.getKeyboardLayout('65').totalUnits, 15);
  assert.equal(layoutModule.getKeyboardLayout('65').totalRows, 5);
  assert.equal(layoutModule.getKeyboardLayout('98').keys.length, 98);
  assert.equal(layoutModule.getKeyboardLayout('108').keys.length, 108);
  assert.equal(layoutModule.getKeyboardLayout('macbook'), layoutModule.KEYBOARD_LAYOUTS.macbook);
});

test('Alice layout: 68 unique physical ids, each with a well-formed placement', () => {
  assert.equal(ALICE_KEY_DEFS.length, 68);
  assert.equal(new Set(ALICE_KEY_DEFS.map((key) => key.spec.id)).size, 68);
  assert.equal(new Set(ALICE_KEY_DEFS.map((key) => key.modelId)).size, 14);
  assert.equal(new Set(ALICE_MODEL_IDS).size, 14);
  for (const key of ALICE_KEY_DEFS) {
    assert.equal(key.placement.local_mm.length, 3);
    assert.equal(key.placement.rotY_deg, Number(key.placement.rotY_deg));
    assert.equal(key.spec.row, Number(key.rawId.split(',')[0]));
    assert.ok(key.spec.vkCodes.length > 0, key.rawId);
  }
  for (const id of ['f', 'j', 'space', 'space_right', 'enter', 'y', 'y_right', 'b', 'b_right']) {
    assert.ok(ALICE_KEY_BY_ID.has(id), id);
  }
});

// The comparison against the original manifest skips, saying why, when the manifest is not there.
test(
  'Alice layout: model ids and per-key model assignments are the ones in the original manifest',
  { skip: manifestMissing && `the original keycap manifest is absent: ${manifestPath}` },
  () => {
    assert.deepEqual(new Set(ALICE_MODEL_IDS), new Set(Object.keys(sourceModels.models)));
    const sourceById = new Map(sourceModels.keys.map((key) => [key.id, key]));
    for (const key of ALICE_KEY_DEFS) {
      assert.equal(key.modelId, sourceById.get(key.rawId).modelId, key.rawId);
    }
  },
);

test('Alice layout: hardware VK resolves left duplicates while both physical duplicates keep their own VK', () => {
  for (const [vk, leftId, rightId] of [[0x59, 'y', 'y_right'], [0x42, 'b', 'b_right'], [0x20, 'space', 'space_right']]) {
    assert.equal(layoutModule.resolveKeyByVk(vk, 'alice').id, leftId);
    assert.ok(ALICE_KEY_BY_ID.get(leftId).spec.vkCodes.includes(vk));
    assert.ok(ALICE_KEY_BY_ID.get(rightId).spec.vkCodes.includes(vk));
    assert.notEqual(ALICE_KEY_BY_ID.get(leftId).spec, ALICE_KEY_BY_ID.get(rightId).spec);
  }
  assert.equal(layoutModule.resolveKeyByVk(0x0d, 'alice').id, 'enter');
  assert.equal(layoutModule.resolveKeyByVk(0x10d, 'alice').id, 'enter');
});

test('Alice menu: both layout containers gain one fifth button and unrelated four-way controls stay unchanged', () => {
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ dataset: {}, className: '', type: '', textContent: '' }),
  };
  const makeContainer = (inline, hasLayout = true) => {
    const existing = { dataset: { kblayout: '65' } };
    return {
      inline,
      existing,
      alice: null,
      children: [],
      style: {},
      classList: { contains: (name) => inline && name === 'kb-pills' },
      querySelector(selector) {
        if (selector === '[data-kblayout="65"]') return hasLayout ? existing : null;
        if (selector === '[data-kblayout="alice"]') return this.alice;
        return null;
      },
      appendChild(button) {
        this.alice = button;
        this.children.push(button);
      },
    };
  };
  const full = makeContainer(false);
  const inline = makeContainer(true);
  const unrelated = makeContainer(false, false);
  try {
    const root = { querySelectorAll: () => [full, inline, unrelated] };
    ensureAliceLayoutButtons(root);
    ensureAliceLayoutButtons(root);
    for (const container of [full, inline]) {
      assert.equal(container.children.length, 1);
      assert.equal(container.alice.dataset.kblayout, 'alice');
      assert.equal(container.alice.textContent, 'Alice');
      assert.equal(container.alice.type, 'button');
      assert.equal(container.alice.className, container.inline ? 'kb-pill' : 'seg-btn');
      assert.equal(container.style.gridTemplateColumns, 'repeat(5, minmax(0, 1fr))');
    }
    assert.equal(unrelated.children.length, 0);
    assert.equal(unrelated.alice, null);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('Alice layout: absent function and numpad keys return null while real-input bubbles survive', () => {
  for (let vk = 0x70; vk <= 0x7b; vk += 1) {
    assert.equal(layoutModule.resolveKeyByVk(vk, 'alice'), null, `F${vk - 0x6f}`);
    assert.equal(layoutModule.formatBubbleForVk(vk, null, 'alice'), `F${vk - 0x6f}`);
  }
  for (let vk = 0x60; vk <= 0x6f; vk += 1) {
    if (vk === 0x6d) continue;
    assert.equal(layoutModule.resolveKeyByVk(vk, 'alice'), null, `numpad ${vk.toString(16)}`);
  }
  assert.equal(layoutModule.resolveKeyByVk(0x6d, 'alice'), null);
  assert.equal(layoutModule.resolveKeyByVk(0x90, 'alice'), null);
  assert.equal(layoutModule.resolveKeyByVk(0x10d, 'alice').id, 'enter');
});
