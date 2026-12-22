/**
 * Locks the wire contract between the Orca bridge plugin and KuroCat's adapter.
 *
 *   node scripts/test-orca-bridge-contract.mjs
 *
 * The two ends live in different languages and are tested by different runners: the plugin by
 * `orca plugin test` inside `orca-plugin/kurocat-bridge`, the adapter by `cargo test` inside
 * `src-tauri`. Each end's tests asserted only its own half, so a rename on one side was invisible:
 * the plugin sent a flat `mainAgentState` for a whole release while `orca.rs` only read the nested
 * `mainAgent` object, and "the main agent is waiting on its sub-agents" silently never arrived
 * (2026-12-10 audit, P1-1). The Rust test `the_bridges_own_flat_payload_keeps_the_main_agents_state`
 * feeds the plugin's real bytes in; this file is the text-level guard that turns a rename on either
 * side red, including the side that does not run in the same test command.
 *
 * Every assertion reads a file as text — no build, no network, no Orca. See also
 * `scripts/test-local-customizations.mjs`, which locks the merge-facing side of this fork.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'orca-plugin/kurocat-bridge';
const SENDER = `${PLUGIN}/src/kurocat.ts`;
const SENDER_TEST = `${PLUGIN}/src/kurocat.test.ts`;
const WORKER_TEST = `${PLUGIN}/src/worker.test.ts`;
const ADAPTER = 'src-tauri/src/orca.rs';
const MANIFEST = `${PLUGIN}/orca-plugin.json`;

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const lost = (what) => `Orca 桥契约漂移：${what}`;

/** The body of one Rust `fn name(...) { ... }` (first match, brace-counted so nested blocks hold). */
function rustFnBody(source, name) {
  const start = source.indexOf(`fn ${name}(`);
  assert.ok(start >= 0, lost(`${ADAPTER} 里找不到 ${name}`));
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  assert.fail(lost(`${ADAPTER} 里 ${name} 的花括号不平衡`));
}

/** The field name the plugin writes for the main agent's own state, read off the assignment. */
function sentFieldName() {
  const source = read(SENDER);
  const match = source.match(/event\.([A-Za-z][A-Za-z0-9_]*)\s*=\s*payload\.mainAgent\.state/);
  assert.ok(
    match,
    lost(`${SENDER} 里没有把 payload.mainAgent.state 写到 event 上的那一行（两端字段名的来源）`),
  );
  return match[1];
}

test('the plugin sends the main agent state under one flat name, on the wire', () => {
  const name = sentFieldName();
  // Flat, not nested: `buildStatusEvent` assigns a top-level key, and KuroCat reads that key.
  assert.equal(name, 'mainAgentState', lost(`插件写出的字段名变成了 ${name}`));

  // The name lives in the shared type too, or a `delete`/rename there would be silent.
  const types = read(SENDER);
  assert.match(
    types,
    /^\s*mainAgentState\??:/m,
    lost(`${SENDER} 的 KurocatEvent 类型里没有 mainAgentState 字段`),
  );

  const test = read(SENDER_TEST);
  assert.ok(
    test.includes(`wire.${name}`),
    lost(`${SENDER_TEST} 没有断言序列化后的 ${name}（值对了但线上名字可能已经变了）`),
  );

  const workerTest = read(WORKER_TEST);
  assert.ok(
    workerTest.includes(`body.${name}`),
    lost(`${WORKER_TEST} 没有断言实际 POST 出去的 ${name}`),
  );
});

test('the adapter reads that exact flat name, and still reads the nested object', () => {
  const name = sentFieldName();
  const body = rustFnBody(read(ADAPTER), 'orca_main_agent_state');

  assert.ok(
    body.includes(`payload.get("${name}")`),
    lost(`${ADAPTER}::orca_main_agent_state 不再读 payload.get("${name}")，插件那一半就白发了`),
  );
  assert.ok(
    body.includes('get("mainAgent")'),
    lost(`${ADAPTER}::orca_main_agent_state 不再读嵌套的 mainAgent.state（Orca 原生事件的形状）`),
  );

  // Nested first, flat as the fallback — the same order `outcome` uses, so the richer shape wins.
  const nested = body.indexOf('get("mainAgent")');
  const flat = body.indexOf(`get("${name}")`);
  assert.ok(
    nested >= 0 && flat > nested,
    lost(`${ADAPTER}::orca_main_agent_state 的兜底顺序变了：嵌套写法必须优先于扁平写法`),
  );
});

test('a Rust test feeds the plugin\'s own flat bytes through the adapter', () => {
  const name = sentFieldName();
  const source = read(ADAPTER);
  assert.match(
    source,
    new RegExp(`r#"\\{[^\\n]*"${name}":"[a-z]+"`),
    lost(`${ADAPTER} 里没有一条喂进扁平 ${name} 的原始字节常量（跨端用例被删了？）`),
  );
  assert.match(
    source,
    /parse_orca_agent_event\(&raw\)/,
    lost(`${ADAPTER} 里那条跨端用例不再把字节送进 parse_orca_agent_event`),
  );
});

test('the plugin manifest and the plugin source agree on one version', () => {
  assert.ok(existsSync(path.join(ROOT, MANIFEST)), lost(`${MANIFEST} 不见了`));

  const manifest = JSON.parse(read(MANIFEST));
  const source = read(SENDER);
  const match = source.match(/export const BRIDGE_VERSION = '([^']+)'/);
  assert.ok(match, lost(`${SENDER} 里没有 BRIDGE_VERSION（安装副本对不上源码时就无从判断）`));

  assert.equal(
    manifest.version,
    match[1],
    lost(`orca-plugin.json 的 version 是 ${manifest.version}，源码里是 ${match[1]}`),
  );
  assert.match(
    manifest.version,
    /^\d+\.\d+\.\d+$/,
    lost(`插件 version 不是三段式：${manifest.version}（Orca 与安装逻辑都按它比大小）`),
  );

  // The version is what a person reads back out of the running copy, so it has to be reachable.
  const worker = read(`${PLUGIN}/src/worker.ts`);
  assert.ok(
    worker.includes('BRIDGE_VERSION'),
    lost(`${PLUGIN}/src/worker.ts 没有把 BRIDGE_VERSION 暴露出去（插件日志 / setScope）`),
  );
});

test('the manifest exposes scope and refreshes newly created workspaces', () => {
  const manifest = JSON.parse(read(MANIFEST));
  assert.ok(
    manifest.capabilities.some((capability) => capability.kind === 'settings:own'),
    lost('settings:own 缺失，Orca Settings 不会开放 scope'),
  );
  const scope = manifest.contributes.settings.find((setting) => setting.key === 'scope');
  assert.ok(scope, lost('contributes.settings 里没有 scope'));
  assert.deepEqual(scope.enum, ['focused', 'all']);
  assert.equal(scope.default, 'focused');
  assert.ok(
    manifest.contributes.events.some((event) => event.on === 'workspace.created'),
    lost('没有订阅 workspace.created，新工作区名字只能等下一次事件碰运气'),
  );
});

/** The body of one TS `export function name(...) { ... }`, brace-counted like the Rust helper. */
function tsFnBody(source, name) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, lost(`${SENDER} 里找不到 ${name}`));
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  assert.fail(lost(`${SENDER} 里 ${name} 的花括号不平衡`));
}

test('only the fields the pet reads go on the wire', () => {
  const source = read(SENDER);
  const body = tsFnBody(source, 'wirePayloadOf');

  // The allow-list is the contract: a field the adapter does not read must not be named here, and a
  // new one must be added deliberately rather than riding along (2026-12-10 audit, P2-7).
  for (const leaked of ['title', 'agent', 'surface']) {
    assert.ok(
      !new RegExp(`\\b${leaked}\\b`).test(body),
      lost(`${SENDER} 的 wirePayloadOf 又把 ${leaked} 发出去了（orca.rs 不读它）`),
    );
  }
  for (const sent of ['adapter', 'state', 'paneKey', 'terminalId', 'workspace', 'workspaceId', 'outcome', 'mainAgentState', 'tool', 'phase', 'text', 'ts']) {
    assert.ok(body.includes(sent), lost(`${SENDER} 的 wirePayloadOf 漏了 ${sent}`));
  }

  // `send` must serialize that builder, not the event object: otherwise a local field leaks the
  // moment someone adds one.
  assert.match(
    source,
    /JSON\.stringify\(wirePayloadOf\(event\)\)/,
    lost(`${SENDER} 的 send 没有用 wirePayloadOf 序列化（本地字段会跟着上线）`),
  );

  // And both runners assert the absence, so the guard has evidence on both sides.
  const pluginTest = read(SENDER_TEST);
  assert.ok(
    pluginTest.includes('wirePayloadOf(event)'),
    lost(`${SENDER_TEST} 不再比对线上字节与 allow-list`),
  );
  const workerTest = read(WORKER_TEST);
  assert.ok(
    workerTest.includes("'title', 'agent', 'surface'"),
    lost(`${WORKER_TEST} 不再断言 title/agent/surface 不上线`),
  );
  const adapter = read(ADAPTER);
  assert.ok(
    adapter.includes('raw.get(absent).is_none()'),
    lost(`${ADAPTER} 的跨端用例不再断言桥上没有 title/agent/surface`),
  );
});
