// Unit tests for the KuroCat side of the bridge: what goes on the wire, and how a stopped
// KuroCat is tolerated. Runs under `orca plugin test` (plain Node, fake fetch, no Orca app).
import { readFileSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import {
  CHAT_TYPING_GRACE_MS,
  DEFAULT_PORT,
  DONE_TTL_MS,
  ERROR_TTL_MS,
  IDLE_TTL_MS,
  PINNED_SAFETY_TTL_MS,
  KurocatBridge,
  RENEW_INTERVAL_MS,
  TOOL_INFLIGHT_MAX_MS,
  WORKING_TTL_MS,
  buildClearEvent,
  buildStatusEvent,
  buildToolEvent,
  describeHostCapabilities,
  detectHostCapabilities,
  expiryTtlMs,
  normalizePaneTitle,
  resolveEndpoint,
  sessionKeyOf,
  summarizeToolInput,
  surfaceOf,
  toolCallIdOf,
  wirePayloadOf,
  type KurocatEvent
} from './kurocat'

const ENDPOINT = 'http://127.0.0.1:27420/agent/event'

const chatPayload = {
  workspaceId: '24ba5619::/Users/me/orca/workspaces/KuroCat/sockeye',
  workspaceListId: 'identity:wt2:local:66917128',
  paneKey: 'structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73',
  state: 'working' as const,
  receivedAt: 1796575658974,
  mainAgent: { state: 'working' as const, stateStartedAt: 1796575574231 }
}

const terminalPayload = {
  ...chatPayload,
  paneKey: 'structured-agent-session-unused:pane',
  terminalId: 'term_0b040c89-46c3-47c3-ae09-2934e2d43a7d',
  title: 'claude · sockeye',
  state: 'working' as const
}

function okFetch(calls: { url: string; body: KurocatEvent }[] = []) {
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) as KurocatEvent })
    return { ok: true, status: 200 } as Response
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

test('the endpoint is overridable instead of hard-coded to the default port', () => {
  assert.equal(resolveEndpoint({}), `http://127.0.0.1:${DEFAULT_PORT}/agent/event`)
  assert.equal(resolveEndpoint({ KUROCAT_PORT: '28000' }), 'http://127.0.0.1:28000/agent/event')
  assert.equal(resolveEndpoint({ KUROCAT_PORT: 'nonsense' }), `http://127.0.0.1:${DEFAULT_PORT}/agent/event`)
  assert.equal(resolveEndpoint({ KUROCAT_URL: 'http://127.0.0.1:9000' }), 'http://127.0.0.1:9000/agent/event')
  assert.equal(
    resolveEndpoint({ KUROCAT_URL: 'http://127.0.0.1:9000/agent/event' }),
    'http://127.0.0.1:9000/agent/event'
  )
})

test('a chat tab is keyed by its pane key, a terminal agent by its terminal id', () => {
  assert.equal(sessionKeyOf(chatPayload), chatPayload.paneKey)
  assert.equal(surfaceOf(chatPayload), 'chat')
  assert.equal(sessionKeyOf(terminalPayload), terminalPayload.terminalId)
  assert.equal(surfaceOf(terminalPayload), 'terminal')

  const chat = buildStatusEvent(chatPayload, { workspace: '小马哥' })
  assert.ok(chat)
  assert.equal(chat.adapter, 'orca')
  assert.equal(chat.surface, 'chat')
  assert.equal(chat.state, 'working')
  assert.equal(chat.workspace, '小马哥')
  assert.equal(chat.ts, 1796575658974)
  assert.equal(chat.terminalId, undefined)
})

test('workspaceId goes on the wire only when no display name resolved', () => {
  const unnamed = buildStatusEvent(chatPayload)
  assert.ok(unnamed)
  assert.equal(unnamed.workspace, undefined)
  assert.equal(unnamed.workspaceId, chatPayload.workspaceId)
  assert.equal(wirePayloadOf(unnamed).workspaceId, chatPayload.workspaceId)

  const named = buildStatusEvent(chatPayload, { workspace: 'KuroCat › sockeye' })
  assert.ok(named)
  assert.equal(named.workspace, 'KuroCat › sockeye')
  assert.equal(named.workspaceId, undefined, 'a resolved label does not duplicate the raw id')

  const clear = buildClearEvent({ paneKey: chatPayload.paneKey, workspaceId: chatPayload.workspaceId })
  assert.ok(clear)
  assert.equal(wirePayloadOf(clear).workspaceId, chatPayload.workspaceId)
  const namedClear = buildClearEvent({
    paneKey: chatPayload.paneKey,
    workspace: 'KuroCat › sockeye',
    workspaceId: chatPayload.workspaceId
  })
  assert.ok(namedClear)
  assert.equal(namedClear.workspaceId, undefined)

  const tool = buildToolEvent(
    { agent: 'claude', terminalId: terminalPayload.terminalId, tool: 'Edit', callId: 'workspace-fallback' },
    'before',
    { state: 'working', workspaceId: chatPayload.workspaceId }
  )
  assert.ok(tool)
  assert.equal(wirePayloadOf(tool).workspaceId, chatPayload.workspaceId)
  const namedTool = buildToolEvent(
    { agent: 'claude', terminalId: terminalPayload.terminalId, tool: 'Edit', callId: 'workspace-named' },
    'before',
    { state: 'working', workspace: 'KuroCat › sockeye', workspaceId: chatPayload.workspaceId }
  )
  assert.ok(namedTool)
  assert.equal(namedTool.workspaceId, undefined)
})

test("Orca's own vocabulary is forwarded, not pre-chewed", () => {
  const blocked = buildStatusEvent({ ...chatPayload, state: 'blocked' })
  assert.ok(blocked)
  assert.equal(blocked.state, 'blocked')

  const failed = buildStatusEvent({
    ...chatPayload,
    state: 'done',
    mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 }
  })
  assert.ok(failed)
  assert.equal(failed.state, 'done')
  assert.equal(failed.outcome, 'failure')
})

test('the main agent\'s own state travels beside the pane\'s', () => {
  // The pane says working while the main agent says waiting: that disagreement is the only signal
  // Orca gives for "a sub-agent has the floor", and the pet words the sentence itself.
  const split = buildStatusEvent({ ...chatPayload, mainAgent: { state: 'waiting', stateStartedAt: 1 } })
  assert.ok(split)
  assert.equal(split.state, 'working')
  assert.equal(split.mainAgentState, 'waiting')
  // The name matters as much as the value: this is the flat field KuroCat's adapter reads. Assert
  // it on the serialized form, which is what actually crosses the loopback, rather than on the
  // object property the type checker already knows.
  const wire = JSON.parse(JSON.stringify(split)) as Record<string, unknown>
  assert.equal(wire.mainAgentState, 'waiting', 'the wire name is exactly mainAgentState')

  const busy = buildStatusEvent({ ...chatPayload, mainAgent: { state: 'working', stateStartedAt: 1 } })
  assert.ok(busy)
  assert.equal(busy.mainAgentState, 'working')

  // A payload without `mainAgent` says nothing rather than inventing agreement.
  const bare = buildStatusEvent({ ...chatPayload, mainAgent: undefined })
  assert.ok(bare)
  assert.equal(bare.mainAgentState, undefined)
})

test('tool calls only add detail to an agent the bridge already knows is working', () => {
  const tool = { agent: 'claude', terminalId: terminalPayload.terminalId, tool: 'Edit', callId: 'c1' }
  assert.equal(buildToolEvent(tool, 'before', {}), null, 'no known state: stay quiet')
  assert.equal(buildToolEvent(tool, 'before', { state: 'done' }), null, 'finished: stay quiet')

  const event = buildToolEvent(tool, 'before', { state: 'working', title: 'claude · sockeye' })
  assert.ok(event)
  assert.equal(event.state, 'working')
  assert.equal(event.tool, 'Edit')
  assert.equal(event.title, 'claude · sockeye')
  assert.equal(event.text, 'Edit 中…')
})

test('an identical repeat is not posted twice, and the payload is what KuroCat expects', async () => {
  const { calls, fetchImpl } = okFetch()
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  const event = buildStatusEvent(terminalPayload, { workspace: 'sockeye' })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'sent')
  assert.equal(await bridge.send(event), 'duplicate')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:27420/agent/event')
  assert.deepEqual(calls[0].body, wirePayloadOf(event), 'the wire body is the allow-list, not the object')
})

test('a status transition is always forwarded', async () => {
  const { calls, fetchImpl } = okFetch()
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  for (const state of ['working', 'waiting', 'working', 'done'] as const) {
    const event = buildStatusEvent({ ...terminalPayload, state })
    assert.ok(event)
    assert.equal(await bridge.send(event), 'sent')
  }
  assert.equal(calls.length, 4)
  assert.deepEqual(
    calls.map((c) => c.body.state),
    ['working', 'waiting', 'working', 'done']
  )
  assert.equal(bridge.sentCount, 4)
})

test('a stopped KuroCat is not hammered and does not throw', async () => {
  let attempts = 0
  const logs: string[] = []
  const fetchImpl = (async () => {
    attempts += 1
    throw new Error('connect ECONNREFUSED 127.0.0.1:27420')
  }) as unknown as typeof fetch
  let now = 1_000
  const bridge = new KurocatBridge({
    endpoint: 'http://127.0.0.1:27420/agent/event',
    fetch: fetchImpl,
    log: (m) => logs.push(m),
    timers: { now: () => now }
  })

  const first = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(first)
  assert.equal(await bridge.send(first), 'failed')

  // Every following event within the backoff window is dropped without a request.
  for (const state of ['working', 'waiting', 'done'] as const) {
    const event = buildStatusEvent({ ...terminalPayload, state })
    assert.ok(event)
    assert.equal(await bridge.send(event), 'backoff')
  }
  assert.equal(attempts, 1, 'one attempt, then back off')
  assert.equal(logs.length, 1, 'and exactly one log line, not one per event')

  // Past the window it retries; the first failure logs, so a recovered pet logs once more.
  now += 1_000
  const retried = buildStatusEvent({ ...terminalPayload, state: 'done' })
  assert.ok(retried)
  assert.equal(await bridge.send(retried), 'failed')
  assert.equal(attempts, 2)
  assert.equal(logs.length, 1, 'the same failure stays quiet for 30 s')

  const { calls, fetchImpl: healthyFetch } = okFetch()
  const healthy = new KurocatBridge({
    endpoint: 'http://127.0.0.1:27420/agent/event',
    fetch: healthyFetch,
    log: (m) => logs.push(m),
    timers: { now: () => now }
  })
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(event)
  assert.equal(await healthy.send(event), 'sent')
  assert.equal(calls.length, 1)
})

test('the endpoint can also be moved at runtime, without restarting Orca', async () => {
  const { calls, fetchImpl } = okFetch()
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  bridge.retarget('http://127.0.0.1:27520/agent/event')
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'sent')
  assert.equal(calls[0].url, 'http://127.0.0.1:27520/agent/event')
  assert.equal(bridge.endpointUrl, 'http://127.0.0.1:27520/agent/event')
})

test('a refused HTTP status counts as unreachable', async () => {
  const fetchImpl = (async () => ({ ok: false, status: 500 }) as Response) as unknown as typeof fetch
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'failed')
})

test('a renamed pane is forwarded even though the state did not change', async () => {
  const { calls, fetchImpl } = okFetch()
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  const first = buildStatusEvent({ ...terminalPayload, title: 'claude · sockeye' })
  const renamed = buildStatusEvent({ ...terminalPayload, title: 'Reply with: pong' })
  assert.ok(first)
  assert.ok(renamed)
  assert.equal(await bridge.send(first), 'sent')
  assert.equal(await bridge.send(renamed), 'sent', 'a rename is forwarded even though the wire payload repeats itself')
  assert.equal(calls.length, 2)
})

test('braille spinner frames do not repost, while a real rename still does', async () => {
  const { calls, fetchImpl } = okFetch()
  const logs: string[] = []
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: fetchImpl,
    log: (message) => logs.push(message)
  })
  assert.equal(normalizePaneTitle('  ⠦ 分析项目 | dorado'), '分析项目 | dorado')
  assert.equal(normalizePaneTitle('⠸⠴  分析项目 | dorado'), '分析项目 | dorado')
  assert.equal(normalizePaneTitle('分析项目 | dorado'), '分析项目 | dorado')

  const frames = ['⠦ 分析项目 | dorado', '⠸ 分析项目 | dorado', '⠴ 分析项目 | dorado']
  assert.equal(await bridge.send(buildStatusEvent({ ...terminalPayload, title: frames[0] })!), 'sent')
  assert.equal(await bridge.send(buildStatusEvent({ ...terminalPayload, title: frames[1] })!), 'duplicate')
  assert.equal(await bridge.send(buildStatusEvent({ ...terminalPayload, title: frames[2] })!), 'duplicate')
  assert.equal(calls.length, 1, 'spinner animation alone produces no more POSTs')
  assert.equal(bridge.detailOf(terminalPayload.terminalId).title, frames[0], 'the original title is retained')

  const renamed = buildStatusEvent({ ...terminalPayload, title: '⠦ 修复测试 | dorado' })
  assert.ok(renamed)
  assert.equal(await bridge.send(renamed), 'sent', 'different title text is a real rename')
  assert.equal(calls.length, 2)
  assert.equal(bridge.detailOf(terminalPayload.terminalId).title, '⠦ 修复测试 | dorado')
  assert.ok(logs.some((line) => line.includes('⠦ 修复测试 | dorado')), 'the log keeps the raw title')
})

test('tracking is bounded so a long-running Orca does not leak sessions', async () => {
  const { fetchImpl } = okFetch()
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  for (let i = 0; i < 250; i++) {
    const event = buildStatusEvent({
      ...terminalPayload,
      terminalId: `term_${i}`,
      state: 'working'
    })
    assert.ok(event)
    await bridge.send(event)
  }
  assert.equal(bridge.sentCount, 250)
  // The oldest sessions fall out; the newest are still tracked.
  assert.equal(bridge.stateOf('term_249'), 'working')
  assert.equal(bridge.stateOf('term_0'), undefined)
})

test('two identical events arriving together post once', async () => {
  // Orca can emit the same state from more than one producer; the second must not slip through
  // the dedupe check while the first request is still in flight.
  let release: (() => void) | null = null
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let posts = 0
  const fetchImpl = (async () => {
    posts += 1
    await gate
    return { ok: true, status: 200 } as Response
  }) as unknown as typeof fetch
  const bridge = new KurocatBridge({ endpoint: 'http://127.0.0.1:27420/agent/event', fetch: fetchImpl })
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(event)

  const first = bridge.send(event)
  const second = bridge.send(event)
  release!()
  const [a, b] = await Promise.all([first, second])
  assert.equal(posts, 1, 'only one request went out')
  assert.deepEqual([a, b].sort(), ['duplicate', 'sent'])
})

test('a failed send puts the claim back so the next event still posts', async () => {
  const calls: KurocatEvent[] = []
  let failNext = true
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (failNext) {
      failNext = false
      throw new Error('connect ECONNREFUSED 127.0.0.1:27420')
    }
    calls.push(JSON.parse(String(init?.body)) as KurocatEvent)
    return { ok: true, status: 200 } as Response
  }) as unknown as typeof fetch
  let now = 1_000
  const bridge = new KurocatBridge({
    endpoint: 'http://127.0.0.1:27420/agent/event',
    fetch: fetchImpl,
    timers: { now: () => now }
  })
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'failed')
  now += 1_000
  assert.equal(await bridge.send(event), 'sent', 'the same state is retried after a failure')
  assert.equal(calls.length, 1)
})

// ---- phase: the half of `working` Orca itself does not report -------------------------------

/** A bridge on a fake clock, so the 3 s chat grace and the 10 min tool ceiling are testable. */
function clockedBridge(start: number) {
  const { calls, fetchImpl } = okFetch()
  const clock = { now: start }
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: fetchImpl,
    timers: { now: () => clock.now }
  })
  return { calls, bridge, clock }
}

test('a chat turn rests its chin first, then types, without a post per second', async () => {
  const { calls, bridge, clock } = clockedBridge(10_000)
  // Orca re-reports the same `working` state about once a second; chat tabs never get a tool hook,
  // so the bridge owns the thinking -> typing flip and must still post it exactly once.
  const repeat = async (at: number) => {
    clock.now = at
    const event = buildStatusEvent({ ...chatPayload, state: 'working', receivedAt: at })
    assert.ok(event)
    return bridge.send(event)
  }

  assert.equal(await repeat(10_000), 'sent')
  assert.equal(calls[0].body.phase, 'thinking', 'the first seconds of a chat turn are the model thinking')
  assert.equal(await repeat(11_000), 'duplicate')
  assert.equal(await repeat(12_000), 'duplicate')

  clock.now = 10_000 + CHAT_TYPING_GRACE_MS
  assert.equal(await repeat(clock.now), 'sent', 'the flip to typing is worth one event')
  assert.equal(calls[1].body.phase, 'working')
  assert.equal(await repeat(clock.now + 1_000), 'duplicate', 'and then it settles: no per-second jitter')
  assert.equal(calls.length, 2, `one post per phase, got ${JSON.stringify(calls.map((c) => c.body.phase))}`)
})

test('a chat that comes back from waiting waits again before it types', async () => {
  const { calls, bridge, clock } = clockedBridge(20_000)
  const send = async (state: 'working' | 'waiting' | 'done', at: number) => {
    clock.now = at
    const event = buildStatusEvent({ ...chatPayload, state, receivedAt: at })
    assert.ok(event)
    return bridge.send(event)
  }

  await send('working', 20_000)
  clock.now = 20_000 + CHAT_TYPING_GRACE_MS
  await send('working', clock.now)
  assert.deepEqual(calls.map((c) => c.body.phase), ['thinking', 'working'])

  // A person answered Orca's question; the next turn starts thinking again instead of typing.
  await send('waiting', clock.now + 1_000)
  assert.equal(calls[2].body.phase, undefined, 'waiting is neither thinking nor working')
  await send('working', clock.now + 2_000)
  assert.equal(calls[3].body.phase, 'thinking')

  await send('done', clock.now + 3_000)
  assert.equal(calls[4].body.phase, undefined, 'a finished turn carries no phase')
})

test('a terminal agent types while its tool runs and thinks between tools', async () => {
  const { calls, bridge, clock } = clockedBridge(30_000)
  const key = terminalPayload.terminalId
  const bareWorking = async (at: number) => {
    clock.now = at
    const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: at })
    assert.ok(event)
    return bridge.send(event)
  }
  const tool = (kind: 'before' | 'after', callId: string) => {
    const event = buildToolEvent(
      { agent: 'claude', terminalId: key, tool: 'Bash', callId },
      kind,
      { state: 'working', title: 'claude · sockeye' }
    )
    assert.ok(event)
    return event
  }

  // No tool in flight: Orca only fires tool hooks for terminals, so this really is the model
  // thinking its next step — no 3 s grace for a terminal, it knows.
  assert.equal(await bareWorking(30_000), 'sent')
  assert.equal(calls[0].body.phase, 'thinking')

  bridge.noteToolStart(key, toolCallIdOf({ callId: 'call-1', tool: 'Bash' }), 30_000)
  clock.now = 30_500
  assert.equal(await bridge.send(tool('before', 'call-1')), 'sent')
  assert.equal(calls[1].body.phase, 'working')

  // `sleep 20`: Orca keeps re-reporting `working` with no tool name, and the pet keeps typing.
  clock.now = 40_000
  assert.equal(await bareWorking(40_000), 'sent')
  assert.equal(calls[2].body.phase, 'working', 'a long command must not flicker back to thinking')
  clock.now = 41_000
  assert.equal(await bareWorking(41_000), 'duplicate', 'and the repeats stay quiet')

  // The tool finished: the model is between tool calls again.
  bridge.noteToolEnd(key, 'call-1')
  clock.now = 41_500
  assert.equal(await bridge.send(tool('after', 'call-1')), 'sent')
  assert.equal(calls[3].body.phase, 'thinking')
})

test('an `after` that never arrives stops holding the session in working', async () => {
  const { calls, bridge, clock } = clockedBridge(50_000)
  const key = terminalPayload.terminalId
  const bareWorking = async (at: number) => {
    clock.now = at
    const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: at })
    assert.ok(event)
    return bridge.send(event)
  }

  bridge.noteToolStart(key, 'ghost-call', 50_000)
  assert.equal(await bareWorking(50_000), 'sent')
  assert.equal(calls[0].body.phase, 'working')

  // Still inside the ceiling: a slow tool is still a tool.
  clock.now = 50_000 + TOOL_INFLIGHT_MAX_MS - 1
  assert.equal(await bareWorking(clock.now), 'duplicate')

  // Past it the call is forgotten, so the session falls back to thinking instead of typing forever.
  clock.now = 50_000 + TOOL_INFLIGHT_MAX_MS + 1
  assert.equal(await bareWorking(clock.now), 'sent')
  assert.equal(calls.at(-1)?.body.phase, 'thinking')
})

test('two overlapping tool calls keep the session working until both finish', async () => {
  const { bridge } = clockedBridge(60_000)
  const key = terminalPayload.terminalId
  bridge.noteToolStart(key, 'a', 60_000)
  bridge.noteToolStart(key, 'b', 60_000)
  bridge.noteToolEnd(key, 'a')
  const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: 60_500 })
  assert.ok(event)
  assert.equal(bridge.phaseOf(key, event, 60_500), 'working')
  bridge.noteToolEnd(key, 'b')
  assert.equal(bridge.phaseOf(key, event, 60_500), 'thinking')
})

test('expiry deadlines are the named constants, and an explicit one still wins', async () => {
  // Each of the three numbers the bridge uses has a name, because the pet's own TTL (`orca_ttl_ms`
  // plus `isPinnedStatus`), the bridge's deadline and the renewal interval only make sense read
  // together (see `PINNED_SAFETY_TTL_MS`).
  assert.equal(expiryTtlMs({ state: 'working' }), WORKING_TTL_MS)
  assert.equal(WORKING_TTL_MS, 60_000, 'the pet expires `working` after 60 s, so the bridge matches it')
  // A state a person has to act on is pinned in the pet, so this is only the safety net for an
  // agent that died without Orca ever saying so — deliberately not the pet's own 180 s.
  assert.equal(expiryTtlMs({ state: 'blocked' }), PINNED_SAFETY_TTL_MS)
  assert.equal(expiryTtlMs({ state: 'waiting' }), PINNED_SAFETY_TTL_MS)
  assert.equal(PINNED_SAFETY_TTL_MS, 1_800_000)
  assert.equal(expiryTtlMs({ state: 'done' }), DONE_TTL_MS)
  // `error`/`failed` are not states Orca dispatches: only a hand-written payload reaches this.
  assert.equal(expiryTtlMs({ state: 'error' }), ERROR_TTL_MS)
  assert.equal(expiryTtlMs({ state: 'idle' }), IDLE_TTL_MS)
  // A payload that names its own lifetime wins, clamped to something sane.
  assert.equal(expiryTtlMs({ state: 'working', ttlMs: 40 }), 40)
  assert.equal(expiryTtlMs({ state: 'working', ttlMs: 5 }), 20)
  assert.equal(expiryTtlMs({ state: 'working', ttlMs: 10_000_000 }), 300_000)
})

test('a quiet session retires its bubble on the bridge clock', async () => {
  // A fake clock, so the test does not wait a real minute and can watch the deadline move.
  let pending: { handler: () => void; ms: number } | null = null
  const fired: string[] = []
  const bridge = new KurocatBridge({
    endpoint: 'http://127.0.0.1:27420/agent/event',
    fetch: (async () => ({ ok: true, status: 200, text: async () => '{}' }) as Response) as typeof fetch,
    timers: {
      setTimeout: (handler, ms) => {
        pending = { handler, ms }
        return 1
      },
      clearTimeout: () => {
        pending = null
      }
    },
    onExpire: (key) => fired.push(key)
  })

  bridge.scheduleExpiry('term_a', 60_000)
  assert.equal((pending as { ms: number } | null)?.ms, 60_000, 'the deadline mirrors the state')
  ;(pending as unknown as { handler: () => void }).handler()
  assert.deepEqual(fired, ['term_a'], 'the bridge retires the session itself')

  // A live agent re-reports about once a second, which pushes the deadline out instead of
  // firing it, and a cancelled session never fires at all.
  fired.length = 0
  bridge.scheduleExpiry('term_b', 60_000)
  bridge.scheduleExpiry('term_b', 60_000)
  assert.ok(pending !== null, 'still waiting')
  bridge.cancelExpiry('term_b')
  assert.equal(fired.length, 0, 'a cancelled deadline never fires')
})

// ---- P1-3: which of the four host features this host actually has ----------------------------

test('each host API gate is decided by the host it is read from', () => {
  // The full set: `orca.api` 1.10 and a host that offers both methods.
  const current = detectHostCapabilities({ api: { major: 1, minor: 10 }, host: { has: () => true } })
  assert.deepEqual(current, {
    major: 1,
    minor: 10,
    versionKnown: true,
    workspaceList: true,
    workspaceListId: true,
    sessionId: true,
    agentsListWorkspaceScope: true
  })

  // 1.9 has the two optional payload fields but cannot scope `agents.list` to one workspace.
  const old = detectHostCapabilities({ api: { major: 1, minor: 9 }, host: { has: () => true } })
  assert.equal(old.workspaceList, true)
  assert.equal(old.workspaceListId, true)
  assert.equal(old.sessionId, true)
  assert.equal(old.agentsListWorkspaceScope, false, 'the destructive one needs 1.10, not 1.9')

  // 1.6 predates `workspaceListId`; 1.7 predates `sessionId`.
  const older = detectHostCapabilities({ api: { major: 1, minor: 6 }, host: { has: () => true } })
  assert.equal(older.workspaceListId, false)
  assert.equal(older.sessionId, false)
  assert.equal(older.workspaceList, true, 'workspace.list itself is host API 1.3')

  // A method the host does not offer is off however new the API is.
  const noMethods = detectHostCapabilities({
    api: { major: 1, minor: 10 },
    host: { has: (method) => method !== 'agents.list' }
  })
  assert.equal(noMethods.agentsListWorkspaceScope, false)
  assert.equal(noMethods.workspaceList, true)

  // A host that does not say which API it is: detail stays on (an absent field is handled as
  // "unknown"), the destructive verdict stays off.
  const unknown = detectHostCapabilities({ host: { has: () => true } })
  assert.equal(unknown.versionKnown, false)
  assert.equal(unknown.workspaceList, true)
  assert.equal(unknown.agentsListWorkspaceScope, false, 'never assumed: it clears bubbles')

  // A host whose `has` throws is not one to trust either.
  const hostile = detectHostCapabilities({
    api: { major: 1, minor: 10 },
    host: {
      has: () => {
        throw new Error('no')
      }
    }
  })
  assert.equal(hostile.workspaceList, false)
  assert.equal(hostile.agentsListWorkspaceScope, false)
})

test('the capability summary names every gate, on or off', () => {
  const summary = describeHostCapabilities(
    detectHostCapabilities({ api: { major: 1, minor: 10 }, host: { has: () => true } })
  )
  assert.match(summary, /host API 1\.10/)
  for (const gate of ['workspace.list', 'payload.workspaceListId', 'payload.sessionId', 'agents.list(workspaceId)']) {
    assert.ok(summary.includes(gate), `${gate} is in the line: ${summary}`)
  }
  assert.ok(!summary.includes('UNAVAILABLE'), summary)

  const degraded = describeHostCapabilities(
    detectHostCapabilities({ api: { major: 1, minor: 9 }, host: { has: () => true } })
  )
  assert.ok(degraded.includes('agents.list(workspaceId) UNAVAILABLE'), degraded)

  const unknown = describeHostCapabilities(detectHostCapabilities({}))
  assert.match(unknown, /host API unknown/)
})

// ---- P2-2: a long tool re-arms the pet's TTL instead of losing the bubble ---------------------

/** A bridge whose timers are handed to the test, so deadlines and renewals can be inspected. */
function timerControlledBridge(start: number) {
  const calls: { body: KurocatEvent }[] = []
  const timers: { handler: () => void; ms: number; cancelled: boolean }[] = []
  const clock = { now: start }
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: (async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)) as KurocatEvent })
      return { ok: true, status: 200, text: async () => '{"dispatched":true}' } as Response
    }) as unknown as typeof fetch,
    timers: {
      now: () => clock.now,
      setTimeout: (handler, ms) => {
        const timer = { handler, ms, cancelled: false }
        timers.push(timer)
        return timer
      },
      clearTimeout: (handle) => {
        ;(handle as { cancelled: boolean }).cancelled = true
      }
    },
    onExpire: () => {}
  })
  return { bridge, calls, timers, clock }
}

/** Lets a `void`-ed async send finish: every await inside it is a microtask. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Gives a terminal a tool-hook history without leaving a call in flight.
 *
 * `phaseOf` only treats a terminal's silence as "between tool calls" once it has produced a hook
 * (the SSH/WSL rule, P2-6). These renewal tests are about the renewal, so the phase has to be a
 * settled answer rather than the SSH grace flipping it mid-test.
 */
const seedToolHook = (bridge: KurocatBridge, key: string, at: number): void => {
  bridge.noteToolStart(key, 'seed', at)
  bridge.noteToolEnd(key, 'seed')
}

/** The renewal deadlines still armed: not cancelled, and not one the test already fired. */
const armed = (
  timers: { handler: () => void; ms: number; cancelled: boolean }[],
  fired: Set<unknown>,
  ms: number
) => timers.filter((timer) => timer.ms === ms && !timer.cancelled && !fired.has(timer))

test('a session cleared while KuroCat is down is not revived when the pet returns', async () => {
  let petUp = true
  const posts: string[] = []
  const timers: { handler: () => void; ms: number; cancelled: boolean }[] = []
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: (async (_url: string, init?: RequestInit) => {
      posts.push(String(JSON.parse(String(init?.body)).state))
      if (!petUp) throw new Error('ECONNREFUSED')
      return { ok: true, status: 200, text: async () => '{"dispatched":true}' } as Response
    }) as unknown as typeof fetch,
    timers: {
      now: () => 100_000,
      setTimeout: (handler, ms) => {
        const timer = { handler, ms, cancelled: false }
        timers.push(timer)
        return timer
      },
      clearTimeout: (handle) => {
        ;(handle as { cancelled: boolean }).cancelled = true
      }
    },
    onExpire: () => {}
  })
  const key = terminalPayload.terminalId
  await bridge.send(terminalPayload)
  assert.equal(armed(timers, new Set(), RENEW_INTERVAL_MS).length, 1, 'a working session renews')

  // The session goes away while the pet is down, so the clear post fails.
  petUp = false
  bridge.cancelSession(key)
  await bridge.send({ ...terminalPayload, state: 'idle' })
  assert.equal(
    armed(timers, new Set(), RENEW_INTERVAL_MS).length,
    0,
    'the failed clear must not leave the old state renewing'
  )

  // The pet comes back: nothing is left that could re-post the cleared session.
  petUp = true
  await flush()
  assert.deepEqual(posts, ['working', 'idle'])
})

test('the worker clears a session with cancelSession, not just its deadline', () => {
  // N1: the bridge-level test above calls `bridge.cancelSession(key)` itself, so it cannot notice the
  // worker regressing to `cancelExpiry(key)` — the session would then survive the clear and be revived
  // by its renewal. Pin the call site itself.
  const worker = readFileSync(new URL('./worker.ts', import.meta.url), 'utf8')
  const start = worker.indexOf('const clearSession =')
  assert.ok(start >= 0, 'worker.ts has no clearSession')
  const end = worker.indexOf('\n  }', start)
  assert.ok(end > start, 'clearSession has no closing brace')
  const body = worker.slice(start, end)
  // Comments must not be able to satisfy this: `// bridge.cancelSession(key)` is exactly the
  // regression (round 38). Strip them, then demand the call form at the start of a line.
  const code = body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  assert.match(code, /^\s*bridge\.cancelSession\s*\(/m, 'clearSession no longer calls cancelSession(key)')
  assert.doesNotMatch(code, /\bcancelExpiry\s*\(/, 'clearSession only cancels the deadline, so the session can be revived')
})

test('a working session renews its own TTL instead of vanishing during a long tool', async () => {
  const { bridge, calls, timers, clock } = timerControlledBridge(100_000)
  const fired = new Set<unknown>()
  seedToolHook(bridge, terminalPayload.terminalId, 100_000)
  const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: 100_000 })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'sent')
  assert.equal(calls.length, 1)

  // Half the pet's 60 s `working` TTL: early enough that the pill never expires between repeats.
  const renewal = timers.find((timer) => timer.ms === RENEW_INTERVAL_MS)
  assert.ok(renewal, `a renewal is armed: ${JSON.stringify(timers.map((t) => t.ms))}`)
  assert.equal(RENEW_INTERVAL_MS, WORKING_TTL_MS / 2)

  // Orca's own once-a-second repeat is still dropped: the renewal is the only extra traffic.
  const repeat = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: 101_000 })
  assert.ok(repeat)
  clock.now = 101_000
  assert.equal(await bridge.send(repeat), 'duplicate')
  assert.equal(calls.length, 1, 'a deduplicated repeat still posts nothing')
  assert.equal(armed(timers, fired, RENEW_INTERVAL_MS).length, 1, 'and does not stack a second renewal')

  // The renewal fires with the state unchanged: the same event goes out again, for the same
  // session — the pet re-arms its TTL on that session's pill, it does not get a second one.
  clock.now = 130_000
  fired.add(renewal)
  renewal.handler()
  await flush()
  assert.equal(calls.length, 2, 'the renewal is a real post')
  assert.equal(sessionKeyOf(calls[1].body), sessionKeyOf(calls[0].body), 'same session, so same pill')
  assert.equal(calls[1].body.state, 'working')
  assert.equal(calls[1].body.phase, calls[0].body.phase, 'the phase the bridge already decided stands')
  assert.deepEqual(
    { ...calls[1].body, ts: 0 },
    { ...calls[0].body, ts: 0 },
    'the renewal repeats the accepted event, it does not invent a new one'
  )
  // And it keeps going: the next renewal is armed by the renewal itself.
  assert.equal(
    armed(timers, fired, RENEW_INTERVAL_MS).length,
    1,
    'the chain carries on for as long as the state does'
  )
})

test('a renewal never extends the bridge\'s own deadline, and stops with the state', async () => {
  const { bridge, calls, timers, clock } = timerControlledBridge(200_000)
  const fired = new Set<unknown>()
  seedToolHook(bridge, terminalPayload.terminalId, 200_000)
  const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: 200_000 })
  assert.ok(event)
  await bridge.send(event)
  bridge.scheduleExpiry(terminalPayload.terminalId, WORKING_TTL_MS)

  const deadline = timers.find((timer) => timer.ms === WORKING_TTL_MS)
  const renewal = timers.find((timer) => timer.ms === RENEW_INTERVAL_MS)
  assert.ok(deadline)
  assert.ok(renewal)

  clock.now = 230_000
  fired.add(renewal)
  renewal.handler()
  await flush()
  assert.equal(calls.length, 2)
  // The bridge's deadline is the one thing a renewal must leave alone: a session that goes quiet
  // forever has to be retired by the bridge, so renewing it would hang the pill until the pet
  // restarts.
  assert.equal(deadline.cancelled, false)
  assert.equal(timers.filter((timer) => timer.ms === WORKING_TTL_MS).length, 1, 'no second deadline')
  const chained = armed(timers, fired, RENEW_INTERVAL_MS)
  assert.equal(chained.length, 1, 'the renewal re-armed the next one')

  // The turn ends: the pending renewal is retired with it, and no new one is armed.
  const done = buildStatusEvent({ ...terminalPayload, state: 'done', receivedAt: 231_000 })
  assert.ok(done)
  clock.now = 231_000
  assert.equal(await bridge.send(done), 'sent')
  assert.equal(chained[0].cancelled, true, 'a finished state is not renewed')
  assert.equal(armed(timers, fired, RENEW_INTERVAL_MS).length, 0, 'nothing is left armed')
})

// ---- item 46: a pinned state is renewed for as long as the producer keeps saying it ----------

/**
 * A bridge on a hand-driven clock: every timer carries a due time, and `advance(ms)` fires the ones
 * that come due inside the window, in order. These rules are all about *which* deadline survives
 * *which* repeat, so a test has to be able to move ninety minutes of them without waiting for them.
 */
function schedulerBridge(start: number) {
  const calls: { body: KurocatEvent }[] = []
  const clock = { now: start }
  let seq = 0
  type FakeTimer = { id: number; due: number; ms: number; handler: () => void; done: boolean }
  const timers: FakeTimer[] = []
  const expired: { key: string; at: number }[] = []
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: (async (_url: string, init?: RequestInit) => {
      calls.push({ body: JSON.parse(String(init?.body)) as KurocatEvent })
      return { ok: true, status: 200, text: async () => '{"dispatched":true}' } as Response
    }) as unknown as typeof fetch,
    timers: {
      now: () => clock.now,
      setTimeout: (handler, ms) => {
        seq += 1
        const timer: FakeTimer = { id: seq, due: clock.now + ms, ms, handler, done: false }
        timers.push(timer)
        return timer
      },
      clearTimeout: (handle) => {
        ;(handle as FakeTimer).done = true
      }
    },
    onExpire: (key) => expired.push({ key, at: clock.now })
  })
  /** Fires everything due inside the next `ms`, then leaves the clock at the end of the window. */
  const advance = async (ms: number): Promise<void> => {
    const target = clock.now + ms
    for (;;) {
      const next = timers
        .filter((timer) => !timer.done && timer.due <= target)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0]
      if (!next) break
      next.done = true
      clock.now = next.due
      next.handler()
      await flush()
    }
    clock.now = target
  }
  return { bridge, calls, timers, clock, advance, expired }
}

const PIN_KEY = terminalPayload.terminalId
const PIN_TTL = PINNED_SAFETY_TTL_MS

/** One forwarded status event, armed and posted in the order `worker.ts` uses: deadline, then post. */
async function reportStatus(
  bridge: KurocatBridge,
  state: 'waiting' | 'blocked' | 'done' | 'working',
  at: number,
): Promise<string> {
  bridge.scheduleExpiry(PIN_KEY, expiryTtlMs({ state }))
  const event = buildStatusEvent({ ...terminalPayload, state, receivedAt: at })
  assert.ok(event)
  return bridge.send(event)
}

test('a waiting the producer keeps reporting stays on screen past both caps (item 46)', async () => {
  const { bridge, calls, clock, advance, expired } = schedulerBridge(0)
  assert.equal(expiryTtlMs({ state: 'waiting' }), PIN_TTL, 'the pin and its safety net are one number')
  clock.now = 0
  assert.equal(await reportStatus(bridge, 'waiting', 0), 'sent')
  assert.equal(calls.length, 1)

  // Ninety minutes of a producer that re-reports the same `waiting` once per renewal interval.
  // Both caps in play — the bridge's 30 minute safety net (which used to clear the pin) and the
  // pet's 30 minute pin lifetime (which used to fall because the pet only ever heard it once) —
  // are crossed here, and the pill has to keep being re-armed through both.
  const horizon = 90 * 60_000
  for (let at = RENEW_INTERVAL_MS; at <= horizon; at += RENEW_INTERVAL_MS) {
    await advance(RENEW_INTERVAL_MS)
    assert.equal(clock.now, at)
    const outcome = await reportStatus(bridge, 'waiting', at)
    assert.equal(outcome, 'duplicate', 'the repeat adds no traffic; the renewal is the traffic')
    assert.deepEqual(expired, [], `no deadline may fire while the producer is still reporting (t=${at})`)
  }

  const renewals = calls.filter((call) => call.body.state === 'waiting')
  assert.equal(renewals.length, 1 + horizon / RENEW_INTERVAL_MS, 'one post per renewal interval')
  assert.equal(new Set(renewals.map((call) => sessionKeyOf(call.body))).size, 1, 'always the same pill')
  assert.ok(
    renewals.every((call) => call.body.ts === clock.now || call.body.ts > 0),
    'every repeat still carries a timestamp'
  )
})

test('a pinned state nobody re-reports comes down on the bridge deadline, and never later', async () => {
  const { bridge, calls, clock, advance, expired } = schedulerBridge(0)
  clock.now = 0
  assert.equal(await reportStatus(bridge, 'waiting', 0), 'sent')

  // The first repeat is inside the silence budget, so it goes out like any other renewal…
  await advance(RENEW_INTERVAL_MS)
  assert.equal(calls.length, 2, 'the first repeat is a real post')

  // …and then the producer says nothing at all for the rest of the half hour. The renewals keep
  // firing (they are already armed) but each one re-arms the *same* absolute deadline, and the last
  // one to fire refuses to extend it: an agent that is gone cannot be renewed by the bridge itself.
  await advance(PIN_TTL - RENEW_INTERVAL_MS)
  assert.deepEqual(
    expired,
    [{ key: PIN_KEY, at: PIN_TTL }],
    'the safety net fires exactly 30 minutes after the last real report, not later'
  )
  const postsAtExpiry = calls.length
  assert.ok(postsAtExpiry < 1 + PIN_TTL / RENEW_INTERVAL_MS, `silence stopped the chain (${postsAtExpiry} posts)`)

  await advance(60 * 60_000)
  assert.equal(calls.length, postsAtExpiry, 'nothing is renewed after the pin has been retired')
  assert.equal(expired.length, 1, 'and the deadline does not fire twice')
})

test('a pinned renewal stops the moment the state moves on, and the pill goes with it', async () => {
  const { bridge, calls, timers, clock, advance, expired } = schedulerBridge(0)
  clock.now = 0
  assert.equal(await reportStatus(bridge, 'waiting', 0), 'sent')
  await advance(RENEW_INTERVAL_MS)
  assert.equal(calls.length, 2, 'the pin is being renewed while it waits')

  // The question is answered: `done` arrives, and the worker's `clearSession` takes the pill down.
  clock.now = 60_000
  assert.equal(await reportStatus(bridge, 'done', 60_000), 'sent')
  const clear = buildClearEvent({ ...terminalPayload })
  assert.ok(clear)
  bridge.cancelExpiry(PIN_KEY)
  await bridge.send(clear)

  const pinnedRenewals = timers.filter((timer) => timer.ms === RENEW_INTERVAL_MS && !timer.done)
  assert.equal(pinnedRenewals.length, 0, 'a finished state renews nothing')

  const posts = calls.length
  await advance(2 * 60 * 60_000)
  assert.equal(calls.length, posts, 'and no repeat arrives two hours later')
  assert.deepEqual(expired, [], 'the deadline the clear cancelled never fires')
  assert.equal(bridge.stateOf(PIN_KEY), undefined, 'the session is no longer reported as live')
  assert.equal(calls[calls.length - 1].body.state, 'idle', 'the last thing posted is the clear')
})

test('only a pinned renewal re-arms the bridge deadline; a working one still does not (P2-2)', async () => {
  // The two halves of the renewal rule are deliberately different, so one test holds both: a
  // `working` bubble (60 s deadline) must be retired by silence, while a pinned one (30 min
  // deadline) is only retired when the producer itself has been quiet for that long.
  const workingRun = schedulerBridge(0)
  workingRun.clock.now = 0
  assert.equal(await reportStatus(workingRun.bridge, 'working', 0), 'sent')
  await workingRun.advance(RENEW_INTERVAL_MS)
  const workingDeadlines = workingRun.timers.filter((timer) => timer.ms === WORKING_TTL_MS)
  assert.equal(workingDeadlines.length, 1, 'the working deadline is armed once and left alone')
  assert.equal(workingDeadlines[0].due, WORKING_TTL_MS, 'a working renewal never pushes its deadline out')

  const pinnedRun = schedulerBridge(0)
  pinnedRun.clock.now = 0
  assert.equal(await reportStatus(pinnedRun.bridge, 'waiting', 0), 'sent')
  await pinnedRun.advance(RENEW_INTERVAL_MS)
  await pinnedRun.advance(RENEW_INTERVAL_MS)
  // Two renewals later: exactly one pin deadline is alive (the ones before it were cancelled), and
  // it still comes due at the *last real report* + 30 minutes — a renewal that moved it to "now +
  // 30 minutes" would walk the pin out forever and no agent's death would ever clear it.
  const liveDeadlines = pinnedRun.timers.filter((timer) => !timer.done && timer.ms !== RENEW_INTERVAL_MS)
  assert.equal(liveDeadlines.length, 1, 'the pin keeps exactly one deadline, re-armed in place')
  assert.equal(liveDeadlines[0].due, PIN_TTL, 'and it stays anchored to the last real report')
  assert.ok(
    pinnedRun.timers.some((timer) => timer.done && timer.ms !== RENEW_INTERVAL_MS),
    'the earlier deadline really was replaced rather than left ticking beside the new one'
  )
})

// ---- P2-5 / P2-6: tool-hook evidence, and what to do without it -------------------------------

test('a terminal Orca cannot hook types instead of resting its chin for the whole turn', async () => {
  // SSH or WSL: Orca does not hook those agents, so `agent.tool.*` never arrives. Reading that
  // silence as "between tool calls" kept the cat chin-resting for a whole turn (P2-6).
  const remote = clockedBridge(70_000)
  const remoteWorking = async (at: number) => {
    remote.clock.now = at
    const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: at })
    assert.ok(event)
    return remote.bridge.send(event)
  }
  assert.equal(await remoteWorking(70_000), 'sent')
  assert.equal(remote.calls[0].body.phase, 'thinking', 'the first seconds still read as thinking')
  assert.equal(await remoteWorking(70_000 + CHAT_TYPING_GRACE_MS), 'sent')
  assert.equal(
    remote.calls[1].body.phase,
    'working',
    'then it types: a terminal that never reported a tool is not evidence of one'
  )

  // One hook is enough evidence to trust the strict rule from then on.
  const hooked = clockedBridge(80_000)
  seedToolHook(hooked.bridge, terminalPayload.terminalId, 80_000)
  const at = 80_000 + CHAT_TYPING_GRACE_MS * 10
  hooked.clock.now = at
  const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: at })
  assert.ok(event)
  assert.equal(
    hooked.bridge.phaseOf(terminalPayload.terminalId, event, at),
    'thinking',
    'a hooked terminal between tools really is thinking'
  )
})

test('a session the bridge never showed leaves no tool residue behind', async () => {
  const { bridge, clock } = clockedBridge(90_000)
  const key = 'term_background_only'
  bridge.noteToolStart(key, 'call-1', 90_000)
  bridge.noteToolStart(key, 'call-2', 90_000)
  assert.equal(bridge.inflightToolCount(key), 2, 'Orca fired hooks for a session nobody asked about')

  bridge.forgetSession(key)
  assert.equal(bridge.inflightToolCount(key), 0, 'the skip path takes them back off the books')

  // And the evidence goes with it: the session is not treated as "between tool calls" on the
  // strength of a hook it no longer remembers.
  const first = buildStatusEvent({ ...terminalPayload, terminalId: key, state: 'working', receivedAt: 90_000 })
  assert.ok(first)
  await bridge.send(first)
  clock.now = 90_000 + CHAT_TYPING_GRACE_MS * 10
  const later = buildStatusEvent({
    ...terminalPayload,
    terminalId: key,
    state: 'working',
    receivedAt: clock.now
  })
  assert.ok(later)
  assert.equal(
    bridge.phaseOf(key, later, clock.now),
    'working',
    'with no hook history the wide rule applies and it types'
  )
})

// ---- P2-9: stop() ends the timers the bridge owns ---------------------------------------------

test('stop() ends both kinds of timer the bridge owns', async () => {
  const { bridge, timers, clock } = timerControlledBridge(300_000)
  seedToolHook(bridge, terminalPayload.terminalId, 300_000)
  const event = buildStatusEvent({ ...terminalPayload, state: 'working', receivedAt: 300_000 })
  assert.ok(event)
  await bridge.send(event)
  bridge.scheduleExpiry(terminalPayload.terminalId, WORKING_TTL_MS)
  clock.now = 300_001

  const live = () => timers.filter((timer) => !timer.cancelled)
  assert.equal(live().length, 2, `a deadline and a renewal are armed: ${JSON.stringify(timers)}`)

  bridge.stop()
  assert.equal(live().length, 0, 'nothing is left running after the worker is stopped')
})

test('the receipt says accepted rather than took', async () => {
  const calls: string[] = []
  const bridge = new KurocatBridge({
    endpoint: ENDPOINT,
    fetch: (async () => ({ ok: true, status: 200, text: async () => '{"dispatched":true}' }) as Response) as unknown as typeof fetch,
    log: (message) => calls.push(message)
  })
  const event = buildStatusEvent({ ...terminalPayload, state: 'working' }, { workspace: 'sockeye' })
  assert.ok(event)
  assert.equal(await bridge.send(event), 'sent')
  // `dispatched:true` only means KuroCat parsed the event: privacy mode, a hidden window or a full
  // set of slots all leave it undrawn, so the log must not promise a bubble (P2-10).
  assert.match(calls[0], /KuroCat accepted working\/thinking for claude · sockeye \(queued for the pet\)/)
})

test('summarizeToolInput extracts command/path previews and redacts secrets', () => {
  assert.equal(
    summarizeToolInput('Bash', { command: 'git push origin main' }),
    'Bash: git push origin main'
  )
  assert.equal(
    summarizeToolInput('Edit', { file_path: 'src/local/bubbleUi.ts' }),
    'Edit: src/local/bubbleUi.ts'
  )
  assert.equal(
    summarizeToolInput('Bash', { command: 'curl -H "Authorization: Bearer secret_token_123456" https://example.com' }),
    'Bash: curl -H "Authorization: Bearer ***" https://example.com'
  )
  assert.equal(
    summarizeToolInput('Bash', { command: 'FOO=1 token=supersecret123 npm test' }),
    'Bash: FOO=1 token=*** npm test'
  )
  assert.equal(summarizeToolInput('Bash', {}), undefined)
})

test('a blocked or waiting status attaches the pending in-flight tool input preview on the wire', async () => {
  const { bridge, calls, clock } = timerControlledBridge(400_000)
  const key = terminalPayload.terminalId
  bridge.noteToolStart(key, 'call-1', clock.now, 'Bash', { command: 'cargo test --lib' })

  const waiting = buildStatusEvent({ ...terminalPayload, state: 'blocked', receivedAt: clock.now }, { workspace: 'sockeye' })
  assert.ok(waiting)
  assert.equal(await bridge.send(waiting), 'sent')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.tool, 'Bash')
  assert.equal(calls[0].body.detail, 'Bash: cargo test --lib')

  // Finishing the tool clears the pending detail for subsequent waiting turns.
  bridge.noteToolEnd(key, 'call-1')
  clock.now += 1_000
  const next = buildStatusEvent({ ...terminalPayload, state: 'waiting', receivedAt: clock.now }, { workspace: 'sockeye' })
  assert.ok(next)
  assert.equal(await bridge.send(next), 'sent')
  assert.equal(calls[1].body.detail, undefined)
})
