import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  AGENT_STATUS_TEXT_KEYS,
  formatAgentUsageMeta,
  isOpaqueSessionId,
  localizeAgentStatusText,
  resolveDisplayLabel,
} from '../src/agentCompanionLabel.ts';

// Same key derivation as AgentCompanionController.handleEvent().
const labelFor = (session, source) =>
  resolveDisplayLabel(session, source, (session || source || 'AI').trim() || 'AI');

test('agent companion label: hyphenated machine ids fall back to the client name', () => {
  // ZCode hooks (`KuroCat --hook --source ZCode`) forward `session_id` as "sess_<uuid>".
  assert.equal(isOpaqueSessionId('sess_814b715b-056c-4548-95b8-7a8442952a48'), true);
  assert.equal(labelFor('sess_814b715b-056c-4548-95b8-7a8442952a48', 'ZCode'), 'ZCode');
  assert.equal(labelFor('turn_33270549-0fbd-4bbb-8e68-aee790c4b03d', 'ZCode'), 'ZCode');
  assert.equal(labelFor('thread-1A2B3C4D-5E6F-7089-90AB-CDEF01234567', 'Claude'), 'Claude');
  assert.equal(labelFor('sess_1a2b3c4d_5e6f', 'Codex'), 'Codex');
});

test('agent companion label: Orca pane and terminal keys fall back to the workspace name', () => {
  const chatKey =
    'structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73';
  assert.equal(isOpaqueSessionId(chatKey), true);
  assert.equal(labelFor(chatKey, 'Orca · sockeye'), 'Orca · sockeye');
  assert.equal(isOpaqueSessionId('term_0b040c89-46c3-47c3-ae09-2934e2d43a7d'), true);
  assert.equal(labelFor('term_0b040c89-46c3-47c3-ae09-2934e2d43a7d', 'Orca · sockeye'), 'Orca · sockeye');
  assert.equal(isOpaqueSessionId('structworker_519df281-4dcb-49f3-b563-47ea625020dc'), true);
});

test('agent companion label: ids that were already opaque stay opaque', () => {
  for (const id of [
    '',
    'dsh:abc123',
    'opencode:ses_abc12345',
    'opencode:ses_814b715b-056c-4548-95b8-7a8442952a48',
    'opencode:default',
    '8f4c2d1e-7b3a-4c5d-9e6f-1a2b3c4d5e6f',
    'sess_abc123',
    'task-1234',
    't-1234',
    'thread123456',
    'conv-1a2b3c',
    'deadbeefcafef00d',
  ]) {
    assert.equal(isOpaqueSessionId(id), true, id);
    assert.equal(labelFor(id, 'Cursor'), 'Cursor', id);
  }
});

test('agent companion label: OpenCode bridge session keys fall back to OpenCode', () => {
  // The generated OpenCode bridge sends `opencode:<sessionID>` as the session key;
  // OpenCode v2 session IDs are opaque (e.g. `ses_abc12345`) and must not be printed verbatim.
  assert.equal(labelFor('opencode:ses_abc12345', 'OpenCode'), 'OpenCode');
  assert.equal(
    labelFor('opencode:ses_814b715b-056c-4548-95b8-7a8442952a48', 'OpenCode'),
    'OpenCode',
  );
  assert.equal(labelFor('opencode:default', 'OpenCode'), 'OpenCode');
  assert.equal(labelFor('dsh:opencode:ses_abc12345', 'OpenCode'), 'OpenCode');
  // Real OpenCode session titles pass through verbatim.
  assert.equal(labelFor('Fix auth bug', 'OpenCode'), 'Fix auth bug');
  assert.equal(labelFor('修复登录 Bug', 'OpenCode'), '修复登录 Bug');
});

test('agent companion label: custom session names are still shown verbatim', () => {
  for (const name of [
    'frontend',
    'worker-1',
    'task-worker-1',
    'turn-table',
    'thread-pool',
    't-1',
    'task-1',
    'sess',
  ]) {
    assert.equal(isOpaqueSessionId(name), false, name);
    assert.equal(labelFor(name, 'ZCode'), name, name);
  }
  assert.equal(labelFor(undefined, 'ZCode'), 'ZCode');
  assert.equal(labelFor('', 'ZCode'), 'ZCode');
  assert.equal(labelFor('frontend', ''), 'frontend');
  assert.equal(labelFor('', ''), 'AI');
});

test('agent usage meta: formats currency, cost precision, cache hit %, and token counts', () => {
  // Full 3-segment example (default CNY -> ¥)
  assert.equal(
    formatAgentUsageMeta({
      cost: 0.0012,
      inputTokens: 10_000,
      outputTokens: 800,
      cacheReadTokens: 50_000,
      cacheWriteTokens: 10_000,
    }),
    '¥0.0012 · cache 83% · 70.8k tok',
  );

  // Custom localized cache label & USD currency
  assert.equal(
    formatAgentUsageMeta(
      {
        cost: 0.045,
        currency: 'USD',
        inputTokens: 200,
        outputTokens: 642,
      },
      'cache',
    ),
    '$0.045 · 842 tok',
  );

  // Cost precision tiers: 0, <0.01 (4dp), <10 (2..3dp trimming 3rd trailing zero), >=10 (2dp)
  assert.equal(formatAgentUsageMeta({ cost: 0 }), '¥0');
  assert.equal(formatAgentUsageMeta({ cost: 0, currency: 'USD' }), '$0');
  assert.equal(formatAgentUsageMeta({ cost: 0.0005, currency: 'EUR' }), '€0.0005');
  assert.equal(formatAgentUsageMeta({ cost: 0.04, currency: 'GBP' }), '£0.04');
  assert.equal(formatAgentUsageMeta({ cost: 1.25, currency: 'RMB' }), '¥1.25');
  assert.equal(formatAgentUsageMeta({ cost: 1.254, currency: 'JPY' }), '¥1.254');
  assert.equal(formatAgentUsageMeta({ cost: 12.5, currency: 'CNY' }), '¥12.50');
  assert.equal(formatAgentUsageMeta({ cost: 12.5, currency: 'HKD' }), 'HKD 12.50');

  // Token scaling tiers: raw / k / M
  assert.equal(formatAgentUsageMeta({ inputTokens: 842 }), '842 tok');
  assert.equal(formatAgentUsageMeta({ inputTokens: 70_800 }), '70.8k tok');
  assert.equal(formatAgentUsageMeta({ inputTokens: 1_000_000, outputTokens: 200_000 }), '1.2M tok');
  assert.equal(formatAgentUsageMeta({ inputTokens: 999_999 }), '1M tok');

  // Cache hit rate requires cacheReadTokens > 0; 100% when inputTokens omitted
  assert.equal(
    formatAgentUsageMeta({ cacheReadTokens: 5_000, outputTokens: 500 }, '缓存'),
    '缓存 100% · 5.5k tok',
  );
  assert.equal(
    formatAgentUsageMeta({ inputTokens: 5_000, cacheReadTokens: 0, outputTokens: 500 }),
    '5.5k tok',
  );

  // Empty / invalid inputs return ''
  assert.equal(formatAgentUsageMeta(null), '');
  assert.equal(formatAgentUsageMeta(undefined), '');
  assert.equal(formatAgentUsageMeta({}), '');
  assert.equal(formatAgentUsageMeta({ currency: 'USD' }), '');
  assert.equal(formatAgentUsageMeta({ cost: -1, inputTokens: 0, outputTokens: 0 }), '');
  assert.equal(formatAgentUsageMeta({ cost: Number.NaN }), '');
  assert.equal(formatAgentUsageMeta({ cost: Number.POSITIVE_INFINITY }), '');
});

const loadAgentStatus = (locale) =>
  JSON.parse(readFileSync(new URL(`../locales/${locale}.json`, import.meta.url), 'utf8')).agent.status;

const translatorFor = (locale) => {
  const catalog = loadAgentStatus(locale);
  return (key, vars) => {
    const leaf = key.startsWith('agent.status.') ? catalog[key.slice('agent.status.'.length)] : undefined;
    if (leaf === undefined) return key;
    return Object.entries(vars || {}).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), leaf);
  };
};

test('agent status text: every built-in text has a translation in every locale', () => {
  const keys = new Set(Object.values(AGENT_STATUS_TEXT_KEYS).map((k) => k.slice('agent.status.'.length)));
  keys.add('calling_tool');
  for (const locale of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'es-ES', 'pt-BR', 'ru-RU', 'de-DE', 'fr-FR', 'it-IT', 'ar-EG']) {
    const catalog = loadAgentStatus(locale);
    for (const key of keys) {
      assert.ok(typeof catalog[key] === 'string' && catalog[key].trim(), `${locale} missing agent.status.${key}`);
    }
    assert.ok(catalog.calling_tool.includes('{tool}'), `${locale} calling_tool keeps {tool}`);
  }
});

test('agent status text: zh-CN catalog reproduces the wire strings', () => {
  const zh = translatorFor('zh-CN');
  for (const wire of Object.keys(AGENT_STATUS_TEXT_KEYS)) {
    if (wire === '等待你确认操作' || wire === '查资料中…') continue; // aliases
    assert.equal(localizeAgentStatusText(wire, zh), wire);
  }
});

test('agent status text: built-in Chinese texts are translated, custom texts pass through', () => {
  const en = translatorFor('en-US');
  assert.equal(localizeAgentStatusText('写代码中…', en), 'Writing code…');
  assert.equal(localizeAgentStatusText('任务完成！', en), 'Task complete!');
  assert.equal(localizeAgentStatusText('等待你确认操作', en), 'Waiting for your confirmation');
  assert.equal(localizeAgentStatusText('调用 mcp__github__search…', en), 'Calling mcp__github__search…');
  assert.equal(localizeAgentStatusText('2/5 · 写代码中…', en), '2/5 · Writing code…');
  assert.equal(localizeAgentStatusText('3/4 · Fix login bug', en), '3/4 · Fix login bug');
  assert.equal(localizeAgentStatusText('正在修复登录 Bug…', en), '正在修复登录 Bug…');
  assert.equal(localizeAgentStatusText('', en), '');
  // Missing catalog entry keeps the original text instead of showing the key.
  assert.equal(localizeAgentStatusText('写代码中…', (k) => k), '写代码中…');
});

const HAN = /\p{Script=Han}/u;

test('agent status text: every wire string translates away from Chinese in en-US', () => {
  const en = translatorFor('en-US');
  for (const wire of Object.keys(AGENT_STATUS_TEXT_KEYS)) {
    const out = localizeAgentStatusText(wire, en);
    assert.notEqual(out, wire, `${wire} was not translated`);
    assert.ok(!HAN.test(out), `${wire} -> ${out} still contains Chinese`);
  }
});

test('agent status text: aliases share their primary translation', () => {
  const en = translatorFor('en-US');
  assert.equal(localizeAgentStatusText('等待你确认操作', en), localizeAgentStatusText('等你确认操作', en));
  assert.equal(localizeAgentStatusText('查资料中…', en), localizeAgentStatusText('查阅资料中…', en));
});

test('agent status text: other locales, including the tool template', () => {
  assert.equal(localizeAgentStatusText('任务完成！', translatorFor('ja-JP')), 'タスク完了！');
  assert.equal(localizeAgentStatusText('写代码中…', translatorFor('zh-TW')), '寫程式中…');
  assert.equal(localizeAgentStatusText('调用 Bash…', translatorFor('zh-TW')), '呼叫 Bash…');
  assert.equal(localizeAgentStatusText('调用 Bash…', translatorFor('de-DE')), 'Rufe Bash auf…');
  assert.equal(localizeAgentStatusText('1/3 · 思考中…', translatorFor('ko-KR')), '1/3 · 생각 중…');
});

test('agent status text: tool template edge cases', () => {
  const en = translatorFor('en-US');
  // Tool names are inserted verbatim, even when they contain Chinese.
  assert.equal(localizeAgentStatusText('调用 搜索工具…', en), 'Calling 搜索工具…');
  // Near misses are not the template: no tool name, no space, no trailing ellipsis.
  assert.equal(localizeAgentStatusText('调用 …', en), '调用 …');
  assert.equal(localizeAgentStatusText('调用Bash…', en), '调用Bash…');
  assert.equal(localizeAgentStatusText('调用 Bash', en), '调用 Bash');
  // Missing calling_tool translation keeps the original text.
  assert.equal(localizeAgentStatusText('调用 Bash…', (k) => k), '调用 Bash…');
});

test('agent status text: translator returning an empty string keeps the original', () => {
  assert.equal(localizeAgentStatusText('写代码中…', () => ''), '写代码中…');
  assert.equal(localizeAgentStatusText('调用 Bash…', () => ''), '调用 Bash…');
});

test('agent status text: segment splitting', () => {
  const en = translatorFor('en-US');
  // Every known piece is translated, unknown pieces are kept in place.
  assert.equal(localizeAgentStatusText('写代码中… · 2/5 · 任务完成！', en), 'Writing code… · 2/5 · Task complete!');
  // Pieces are matched after trimming, so stray whitespace around a known piece is dropped.
  assert.equal(localizeAgentStatusText(' 写代码中… ', en), 'Writing code…');
  // Only " · " (with spaces) separates pieces; anything else is one unknown piece.
  assert.equal(localizeAgentStatusText('2/5·写代码中…', en), '2/5·写代码中…');
  assert.equal(localizeAgentStatusText('2/5 - 写代码中…', en), '2/5 - 写代码中…');
  // A known text inside a longer sentence is not translated.
  assert.equal(localizeAgentStatusText('还在写代码中…吗', en), '还在写代码中…吗');
});

async function loadGeneratedOpenCodePlugin() {
  const mcpRs = readFileSync(new URL('../src-tauri/src/mcp.rs', import.meta.url), 'utf8');
  const marker = 'pub fn ensure_opencode_bridge_plugin';
  const fnIdx = mcpRs.indexOf(marker);
  assert.notEqual(fnIdx, -1, 'ensure_opencode_bridge_plugin missing in mcp.rs');
  const rawStart = mcpRs.indexOf('format!(\n        r#"', fnIdx);
  const altStart = rawStart !== -1 ? rawStart : mcpRs.indexOf('format!(\r\n        r#"', fnIdx);
  assert.notEqual(altStart, -1, 'format! raw string start missing in ensure_opencode_bridge_plugin');
  const bodyStart = mcpRs.indexOf('r#"', altStart) + 3;
  const bodyEnd = mcpRs.indexOf('"#,\n        ver =', bodyStart);
  const altEnd = bodyEnd !== -1 ? bodyEnd : mcpRs.indexOf('"#,\r\n        ver =', bodyStart);
  assert.notEqual(altEnd, -1, 'format! raw string end missing in ensure_opencode_bridge_plugin');

  const js = mcpRs
    .slice(bodyStart, altEnd)
    .replaceAll('{ver}', '5.2.7')
    .replaceAll('{port}', '27420')
    .replaceAll('{{', '{')
    .replaceAll('}}', '}');
  const url = `data:text/javascript;base64,${Buffer.from(js, 'utf8').toString('base64')}`;
  return (await import(url)).default;
}

test('opencode bridge plugin: retires previous session key when title hydrates or renames (1.x & 2.x)', async () => {
  const plugin = await loadGeneratedOpenCodePlugin();
  const sent = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true };
  };

  try {
    // 1. OpenCode 2.x setup(ctx): async ctx.session.get hydration + session.renamed + session.deleted
    let resolveTitle;
    const hooks = {};
    const eventQueue = [];
    let notifyEvent;
    let streamDone = false;
    const ctx2 = {
      session: {
        get: () => new Promise((r) => { resolveTitle = r; }),
      },
      tool: {
        hook: (name, fn) => {
          hooks[name] = fn;
          return { dispose() {} };
        },
      },
      event: {
        subscribe: () => ({
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (eventQueue.length > 0) {
                  return Promise.resolve({ value: eventQueue.shift(), done: false });
                }
                if (streamDone) {
                  return Promise.resolve({ value: undefined, done: true });
                }
                return new Promise((r) => { notifyEvent = r; });
              },
            };
          },
        }),
      },
    };
    const pushEvent = (ev) => {
      if (notifyEvent) {
        const fn = notifyEvent;
        notifyEvent = null;
        fn({ value: ev, done: false });
      } else {
        eventQueue.push(ev);
      }
    };

    const cleanup = await plugin.setup(ctx2);

    // Before title hydrates, opaque session key uses `dsh:opencode:<id>` -> displays as "OpenCode"
    hooks['execute.before']({ sessionID: 'ses_abc123', tool: 'bash' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session, 'dsh:opencode:ses_abc123');
    assert.equal(labelFor(sent[0].session, sent[0].source), 'OpenCode');
    assert.equal(sent[0].status, 'working');
    assert.equal(sent[0].autoType, true);

    // Async title hydration resolves (sessionApi.get is scheduled on a microtask)
    await Promise.resolve();
    resolveTitle({ title: 'Fix auth bug' });
    await new Promise((r) => setTimeout(r, 10));

    // Next toolAfter must FIRST retire the old opaque key with quiet idle, THEN emit under title
    hooks['execute.after']({ sessionID: 'ses_abc123', tool: 'bash' });
    assert.equal(sent.length, 3);
    assert.equal(sent[1].session, 'dsh:opencode:ses_abc123');
    assert.equal(sent[1].status, 'idle');
    assert.equal(sent[1].text, '');
    assert.equal(sent[1].autoType, false);
    assert.equal(sent[2].session, 'Fix auth bug');
    assert.equal(labelFor(sent[2].session, sent[2].source), 'Fix auth bug');
    assert.equal(sent[2].status, 'thinking');

    // session.renamed followed by session.idle must retire "Fix auth bug" and emit done under new title
    pushEvent({ type: 'session.renamed', data: { sessionID: 'ses_abc123', title: 'Polish OAuth' } });
    pushEvent({ type: 'session.idle', data: { sessionID: 'ses_abc123' } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sent.length, 5);
    assert.equal(sent[3].session, 'Fix auth bug');
    assert.equal(sent[3].status, 'idle');
    assert.equal(sent[3].autoType, false);
    assert.equal(sent[4].session, 'Polish OAuth');
    assert.equal(sent[4].status, 'done');

    // session.deleted retires the last emitted key cleanly
    pushEvent({ type: 'session.deleted', data: { sessionID: 'ses_abc123' } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sent.length, 6);
    assert.equal(sent[5].session, 'Polish OAuth');
    assert.equal(sent[5].status, 'idle');

    streamDone = true;
    if (notifyEvent) notifyEvent({ value: undefined, done: true });
    await cleanup();

    // 2. OpenCode 1.x server(input): supports input.client.session.get returning { data: { title } }
    sent.length = 0;
    let resolveV1;
    const srv = await plugin.server({
      client: {
        session: {
          get: () => new Promise((r) => { resolveV1 = r; }),
        },
      },
    });
    await srv['tool.execute.before']({ sessionID: 'ses_v1_99', tool: 'edit' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session, 'dsh:opencode:ses_v1_99');

    await Promise.resolve();
    resolveV1({ data: { title: 'V1 Refactor' } });
    await new Promise((r) => setTimeout(r, 10));

    await srv.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_v1_99' } } });
    assert.equal(sent.length, 3);
    assert.equal(sent[1].session, 'dsh:opencode:ses_v1_99');
    assert.equal(sent[1].status, 'idle');
    assert.equal(sent[2].session, 'V1 Refactor');
    assert.equal(sent[2].status, 'done');
  } finally {
    globalThis.fetch = origFetch;
  }
});
