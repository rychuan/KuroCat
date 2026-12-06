// Unit tests for the KuroCat side of the bridge: what goes on the wire, and how a stopped
// KuroCat is tolerated. Runs under `orca plugin test` (plain Node, fake fetch, no Orca app).
import { assert, test } from 'orca/testing'
import {
  DEFAULT_PORT,
  KurocatBridge,
  buildStatusEvent,
  buildToolEvent,
  resolveEndpoint,
  sessionKeyOf,
  surfaceOf,
  type KurocatEvent
} from './kurocat'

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
  assert.deepEqual(calls[0].body, event)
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
  assert.equal(await bridge.send(renamed), 'sent', 'a rename is visible on the bubble')
  assert.equal(calls.length, 2)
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
