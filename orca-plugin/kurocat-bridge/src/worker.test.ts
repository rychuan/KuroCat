// Mounts the worker the way Orca does: real event and hook plumbing, a mock host, fake fetch.
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import * as main from './worker'
import type { KurocatEvent } from './kurocat'

const PANE_KEY =
  'structured-agent-session-d01966c0-fec6-4b9f-9656-dd08d4724f24:d47a2499-54a3-4027-abb5-5f2e0b1cbf73'
const WORKSPACE_ID = '24ba5619::/Users/me/orca/workspaces/KuroCat/sockeye'

type Call = { url: string; body: KurocatEvent }

/** Installs a fake loopback endpoint for the duration of one test. */
function fakeKurocat(behaviour: 'up' | 'down' = 'up'): Call[] {
  const original = globalThis.fetch
  const calls: (Call[] & { restore?: () => void }) = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (behaviour === 'down') throw new Error('connect ECONNREFUSED 127.0.0.1:27420')
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) as KurocatEvent })
    return { ok: true, status: 200 } as Response
  }) as typeof fetch
  calls.restore = () => {
    globalThis.fetch = original
  }
  return calls
}

function restore(calls: Call[]): void {
  ;(calls as Call[] & { restore?: () => void }).restore?.()
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Only the calls that put something on the pet.
 *
 * A skipped event also clears — an `idle` with no text is the pet dropping that session's pill, not
 * news — so a test about "what the person sees" counts bubbles, and a test about traffic counts
 * every call. Keeping the two vocabularies apart is what stops either kind of assertion from having
 * to lie.
 */
function bubbles(calls: Call[]): Call[] {
  return calls.filter((call) => call.body.state !== 'idle')
}

const statusPayload = (
  state: 'working' | 'blocked' | 'waiting' | 'done',
  extra: Record<string, unknown> = {}
) => ({
  workspaceId: WORKSPACE_ID,
  workspaceListId: 'identity:wt2:local:66917128',
  paneKey: PANE_KEY,
  state,
  receivedAt: 1_796_575_658_974,
  mainAgent: { state, stateStartedAt: 1_796_575_574_231 },
  ...extra
})

const workspaces = {
  workspaces: [
    {
      id: 'identity:wt2:local:66917128',
      kind: 'worktree' as const,
      name: 'KuroCat › sockeye',
      path: '/Users/me/orca/workspaces/KuroCat/sockeye',
      branch: 'main',
      project: 'KuroCat',
      projectId: null,
      hostId: 'local'
    }
  ],
  truncated: false
}

test('a chat agent in an Orca tab reaches the pet', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  await worker.emit('agent.status.changed', statusPayload('working') as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:27420/agent/event')
  assert.equal(calls[0].body.adapter, 'orca')
  assert.equal(calls[0].body.paneKey, PANE_KEY)
  assert.equal(calls[0].body.state, 'working')
  assert.equal(calls[0].body.workspace, 'KuroCat › sockeye')
  // Fields KuroCat's adapter never reads stay inside the plugin (audit P2-7).
  const wire = calls[0].body as unknown as Record<string, unknown>
  for (const local of ['title', 'agent', 'surface']) {
    assert.equal(local in wire, false, `${local} is not sent to the pet`)
  }
  // The main agent's own state rides along on the real event, not just on the builder's output:
  // this is the flat field KuroCat's Rust adapter has to read (see the contract script).
  assert.equal(calls[0].body.mainAgentState, 'working')

  // Orca re-reports the same state about once a second; the pet must not see a flood.
  await worker.emit('agent.status.changed', statusPayload('working', { receivedAt: 1_796_575_659_974 }) as never)
  assert.equal(calls.length, 1, 'same state is not re-posted')

  // A blocked agent is a state change the owner must see.
  await worker.emit('agent.status.changed', statusPayload('blocked') as never)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.state, 'blocked')

  await worker.deactivate()
  restore(calls)
})

test('a terminal agent and its tool calls reach the pet as one session', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  const terminalId = 'term_0b040c89-46c3-47c3-ae09-2934e2d43a7d'

  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId,
    title: 'claude · sockeye'
  }) as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.terminalId, terminalId)
  // The pane title is still here — for the log line and the dedupe signature — but not on the wire.
  assert.equal('title' in calls[0].body, false, 'the pane title is not sent to the pet')
  assert.ok(
    worker.logs.some((line) => line.includes('claude · sockeye')),
    `the title still names the pane in the log: ${JSON.stringify(worker.logs)}`
  )

  const decision = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: WORKSPACE_ID,
    terminalId,
    tool: 'Edit',
    input: { file: 'src/main.ts' },
    callId: 'call-1'
  } as never)
  // The hook must never block the agent, even though it feeds a desktop pet.
  assert.equal(decision.kind, 'continue')
  const toolCall = calls.find((c) => c.body.tool === 'Edit')
  assert.ok(toolCall, 'the tool call was forwarded')
  assert.equal(toolCall.body.state, 'working')
  assert.equal(toolCall.body.text, 'Edit 中…', 'the tool name is what the pet shows')
  assert.equal('title' in toolCall.body, false, 'tool detail keeps the title local too')

  // After the turn ends, a straggling tool hook must not resurrect the bubble.
  await worker.emit('agent.status.changed', statusPayload('done', {
    terminalId,
    title: 'claude · sockeye',
    mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: 1 }
  }) as never)
  const before = calls.length
  await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: null,
    terminalId,
    tool: 'Bash',
    input: {},
    callId: 'call-2'
  } as never)
  assert.equal(calls.length, before, 'no working event after done')
  assert.equal(calls.at(-1)?.body.outcome, 'failure', 'the failure outcome is forwarded')

  await worker.deactivate()
  restore(calls)
})

test('an agent in a workspace Orca cannot name still reaches the pet', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  // No workspaceListId (Orca could not tie the pane to a workspace): send anyway, unnamed.
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'structured-agent-session-abc:def',
    state: 'working',
    receivedAt: 1
  } as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.paneKey, 'structured-agent-session-abc:def')
  assert.equal(calls[0].body.workspace, undefined)
  assert.equal(
    worker.host.callsOf('workspace.list').length,
    1,
    'resolved once on activate, not per unnamed event'
  )
  await worker.deactivate()
  restore(calls)
})

test('an unknown workspace id bypasses the warm name cache', async () => {
  const calls = fakeKurocat()
  let listed = workspaces
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': () => listed } })
  })
  await settle()
  assert.equal(worker.host.callsOf('workspace.list').length, 1)

  const createdId = 'identity:wt2:local:new-workspace'
  listed = {
    workspaces: [
      ...workspaces.workspaces,
      {
        id: createdId,
        kind: 'worktree' as const,
        name: 'KuroCat › new-workspace',
        path: '/Users/me/orca/workspaces/KuroCat/new-workspace',
        branch: 'main',
        project: 'KuroCat',
        projectId: null,
        hostId: 'local'
      }
    ],
    truncated: false
  }
  await worker.emit('agent.status.changed', statusPayload('working', {
    workspaceListId: createdId,
    paneKey: 'structured-agent-session-new:workspace'
  }) as never)

  assert.equal(calls[0].body.workspace, 'KuroCat › new-workspace')
  assert.equal(calls[0].body.workspaceId, undefined, 'a resolved display name needs no raw id')
  assert.equal(worker.host.callsOf('workspace.list').length, 2, 'the unknown id forced a refresh')
  await worker.deactivate()
  restore(calls)
})

test('repeated unknown workspace ids share the short refresh cooldown', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await settle()
  const missing = statusPayload('working', {
    workspaceListId: 'identity:wt2:local:still-unknown',
    paneKey: 'structured-agent-session-unknown:workspace'
  })
  await worker.emit('agent.status.changed', missing as never)
  assert.equal(worker.host.callsOf('workspace.list').length, 2, 'the first miss refreshes now')
  assert.equal(calls[0].body.workspace, undefined)
  assert.equal(calls[0].body.workspaceId, WORKSPACE_ID, 'the raw id replaces the missing label')

  await worker.emit('agent.status.changed', statusPayload('working', {
    workspaceListId: 'identity:wt2:local:still-unknown',
    paneKey: 'structured-agent-session-unknown:workspace',
    receivedAt: 1_796_575_659_974
  }) as never)
  assert.equal(worker.host.callsOf('workspace.list').length, 2, 'the cooldown prevents a second list call')
  await worker.deactivate()
  restore(calls)
})

test('workspace.created refreshes names before the next agent event', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await settle()
  const createdId = 'identity:wt2:local:created-event'
  worker.host.respond('workspace.list', {
    workspaces: [
      ...workspaces.workspaces,
      {
        id: createdId,
        kind: 'worktree' as const,
        name: 'KuroCat › created-event',
        path: '/Users/me/orca/workspaces/KuroCat/created-event',
        branch: 'main',
        project: 'KuroCat',
        projectId: null,
        hostId: 'local'
      }
    ],
    truncated: false
  })
  await worker.emit('workspace.created', {
    workspaceId: '24ba5619::/Users/me/orca/workspaces/KuroCat/created-event',
    workspaceListId: createdId,
    kind: 'worktree',
    path: '/Users/me/orca/workspaces/KuroCat/created-event',
    branch: 'main'
  } as never)
  assert.equal(worker.host.callsOf('workspace.list').length, 2, 'creation itself refreshes the list')

  await worker.emit('agent.status.changed', statusPayload('working', {
    workspaceListId: createdId,
    paneKey: 'structured-agent-session-created:event'
  }) as never)
  assert.equal(calls[0].body.workspace, 'KuroCat › created-event')
  assert.equal(worker.host.callsOf('workspace.list').length, 2, 'the resolved name is already cached')
  await worker.deactivate()
  restore(calls)
})

test('KuroCat not running: no throw, no request storm, one log line', async () => {
  const calls = fakeKurocat('down')
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  for (const state of ['working', 'waiting', 'done'] as const) {
    await worker.emit('agent.status.changed', statusPayload(state) as never)
  }
  const reachabilityLogs = worker.logs.filter((line) => line.includes('KuroCat unreachable'))
  assert.equal(reachabilityLogs.length, 1, `logged once: ${JSON.stringify(worker.logs)}`)
  await worker.deactivate()
  restore(calls)
})

test('a refused workspace.list only costs the label, not the event', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({
      capabilities: ['agent:read'],
      results: { 'workspace.list': hostError('capability_denied', 'workspace:read is not granted') }
    })
  })
  await worker.emit('agent.status.changed', statusPayload('working') as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.workspace, undefined, 'KuroCat names the repo from the path instead')
  assert.equal(calls[0].body.workspaceId, WORKSPACE_ID, 'the raw id gives the pet a repo-name fallback')
  assert.ok(
    worker.logs.some((line) => line.includes('workspace.list unavailable')),
    `the refusal is explained once: ${JSON.stringify(worker.logs)}`
  )
  await worker.deactivate()
  restore(calls)
})

test('setEndpoint retargets the bridge and validates its input', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  const bad = (await worker.request('setEndpoint' as never, null as never)) as { ok: boolean }
  assert.equal(bad.ok, false, 'null input is refused, not crashed on')

  const moved = (await worker.request('setEndpoint' as never, {
    url: 'http://127.0.0.1:27520'
  } as never)) as { ok: boolean; endpoint: string }
  assert.equal(moved.ok, true)
  assert.equal(moved.endpoint, 'http://127.0.0.1:27520/agent/event')

  await worker.emit('agent.status.changed', statusPayload('working') as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:27520/agent/event')

  await worker.deactivate()
  restore(calls)
})

test('a closed terminal pane is cleared instead of lingering until its bubble expires', async () => {
  const calls = fakeKurocat()
  const terminalId = 'term_0b040c89-46c3-47c3-ae09-2934e2d43a7d'
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': workspaces,
        // Orca no longer knows that terminal: the pane was closed.
        'agents.list': { agents: [] }
      }
    })
  })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId, title: 'claude · sockeye' }) as never)
  assert.equal(calls.length, 1)

  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'identity:wt2:local:66917128',
      branch: 'main',
      displayName: 'KuroCat › sockeye',
      terminals: []
    }
  } as never)

  assert.equal(calls.length, 2, 'the gone agent is reported once')
  assert.equal(calls[1].body.state, 'idle')
  assert.equal(calls[1].body.terminalId, terminalId)
  assert.equal(calls[1].body.text, undefined, 'no text: the pet drops that bubble')
  assert.equal(calls[1].body.workspace, 'KuroCat › sockeye', 'the clear event keeps the label')

  // Reported gone once, not on every later focus change.
  await worker.emit('workspace.changed', {
    context: { workspaceId: 'identity:wt2:local:66917128', branch: 'main', displayName: 'KuroCat › sockeye', terminals: [] }
  } as never)
  assert.equal(calls.length, 2)

  await worker.deactivate()
  restore(calls)
})

test('a live agent and an agent from another workspace keep their bubbles', async () => {
  const calls = fakeKurocat()
  const live = 'term_live-0000'
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': workspaces,
        'agents.list': { agents: [{ terminalId: live, title: 'claude', agent: 'claude', state: 'working', stateStartedAt: 1 }] }
      }
    })
  })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: live }) as never)
  // A second agent that belongs to a different workspace must never be judged by this one's list.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_other',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(calls.length, 2)

  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'identity:wt2:local:66917128',
      branch: 'main',
      displayName: 'KuroCat › sockeye',
      terminals: [{ id: live, title: 'claude' }]
    }
  } as never)
  assert.equal(calls.length, 2, 'the live agent and the other workspace are left alone')

  await worker.deactivate()
  restore(calls)
})

test('a removed workspace takes its agents down with it', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  await worker.emit('agent.status.changed', statusPayload('working') as never)
  assert.equal(calls.length, 1)

  await worker.emit('workspace.removed', {
    workspaceId: WORKSPACE_ID,
    workspaceListId: 'identity:wt2:local:66917128',
    kind: 'worktree',
    path: '/Users/me/orca/workspaces/KuroCat/sockeye'
  } as never)

  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.state, 'idle')
  assert.equal(calls[1].body.paneKey, PANE_KEY)

  await worker.deactivate()
  restore(calls)
})

test('a terminal agent stays in its working phase for the whole of a long tool call', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  const terminalId = 'term_0b040c89-46c3-47c3-ae09-2934e2d43a7d'
  const title = 'claude · sockeye'

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId, title }) as never)
  assert.equal(calls.at(-1)?.body.phase, 'thinking', 'between tool calls the model is thinking')

  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: WORKSPACE_ID,
    terminalId,
    tool: 'Bash',
    input: { command: 'sleep 20' },
    callId: 'call-sleep'
  } as never)
  assert.equal(calls.at(-1)?.body.phase, 'working', 'a tool in flight is real execution')

  // Orca re-reports `working` every second with no tool name; the bridge must not demote it.
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId, title }) as never)
  assert.equal(calls.at(-1)?.body.phase, 'working', 'a long command keeps the typing pose')

  await worker.hooks.fire('agent.tool.after', {
    agent: 'claude',
    workspaceId: WORKSPACE_ID,
    terminalId,
    tool: 'Bash',
    input: { command: 'sleep 20' },
    callId: 'call-sleep'
  } as never)
  // Tool chatter is capped at one update per 400 ms, so the pet hears the flip on Orca's next
  // one-second report rather than on the `after` hook itself.
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId, title }) as never)
  assert.equal(calls.at(-1)?.body.phase, 'thinking', 'the tool finished: back to thinking')

  await worker.deactivate()
  restore(calls)
})

test('the scope setting opens all workspaces at startup and follows changes', async () => {
  const calls = fakeKurocat()
  let settings: OrcaWorkerApi['settings'] | undefined
  const worker = await mountWorker({
    default: (orca: OrcaWorkerApi) => {
      settings = orca.settings
      main.default(orca)
    }
  }, {
    host: mockHost({ results: { 'workspace.list': workspaces }, settings: { scope: 'all' } })
  })
  await settle()
  const currentScope = async () => {
    const reply = (await worker.request('setScope' as never, null as never)) as { scope: string }
    return reply.scope
  }
  assert.equal(await currentScope(), 'all', 'the persisted setting is read on activate')
  assert.ok(worker.logs.some((line) => line.includes('KuroCat Bridge scope is now all')))
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'identity:wt2:local:66917128',
      branch: 'main',
      displayName: 'KuroCat › sockeye',
      terminals: []
    }
  } as never)
  const background = (receivedAt: number) => statusPayload('working', {
    terminalId: 'term_settings_scope',
    workspaceListId: 'identity:wt2:local:elsewhere',
    receivedAt
  })
  await worker.emit('agent.status.changed', background(1_796_575_700_000) as never)
  assert.equal(bubbles(calls).length, 1, 'startup scope all really forwards background work')

  await settings!.set('scope', 'focused')
  await settle()
  assert.equal(await currentScope(), 'focused', 'the Settings change reaches the worker')
  await worker.emit('agent.status.changed', background(1_796_575_701_000) as never)
  assert.equal(bubbles(calls).length, 1, 'switching to focused suppresses background work')
  await settings!.set('scope', 'all')
  await settle()
  assert.equal(await currentScope(), 'all')
  await worker.emit('agent.status.changed', background(1_796_575_702_000) as never)
  assert.equal(bubbles(calls).length, 2, 'switching back to all reopens background work')
  await worker.deactivate()
  restore(calls)
})

test('missing and invalid scope settings both fall back to focused', async () => {
  for (const configured of [undefined, 'sometimes']) {
    const calls = fakeKurocat()
    const worker = await mountWorker(main, {
      host: mockHost({
        results: { 'workspace.list': workspaces },
        ...(configured === undefined ? {} : { settings: { scope: configured } })
      })
    })
    await settle()
    const reply = (await worker.request('setScope' as never, null as never)) as { scope: string }
    assert.equal(reply.scope, 'focused', `scope ${String(configured)} is not all`)
    await worker.deactivate()
    restore(calls)
  }
})

test('status is read-only and setScope persists the selected scope', async () => {
  const calls = fakeKurocat()
  let settings: OrcaWorkerApi['settings'] | undefined
  const worker = await mountWorker({
    default: (orca: OrcaWorkerApi) => {
      settings = orca.settings
      main.default(orca)
    }
  }, {
    host: mockHost({ results: { 'workspace.list': workspaces } })
  })
  await settle()
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  const storedBefore = { ...worker.host.data().settings }
  const before = (await worker.request('status' as never)) as {
    ok: boolean
    scope: string
    version: string
    focusedWorkspace: string | null
    focusedWorkspaceId: string | null
  }
  assert.deepEqual(before, {
    ok: true,
    scope: 'focused',
    version: '0.2.9',
    focusedWorkspace: 'KuroCat › sockeye',
    focusedWorkspaceId: FOCUSED_LIST_ID
  })
  assert.deepEqual(worker.host.data().settings, storedBefore, 'reading status does not write a setting')

  const changed = (await worker.request('setScope' as never, { mode: 'all' } as never)) as {
    ok: boolean
    scope: string
  }
  assert.equal(changed.ok, true)
  assert.equal(changed.scope, 'all')
  assert.equal(await settings!.get('scope'), 'all', 'setScope survives through plugin settings')
  const after = (await worker.request('status' as never)) as { scope: string }
  assert.equal(after.scope, 'all', 'status reports the current scope without changing it')
  assert.equal(await settings!.get('scope'), 'all')

  await worker.deactivate()
  restore(calls)
})

test('only the focused workspace earns an ordinary bubble', async () => {
  const calls = fakeKurocat()
  const twoWorkspaces = {
    workspaces: [
      { ...workspaces.workspaces[0] },
      {
        id: 'identity:wt2:local:elsewhere',
        kind: 'worktree' as const,
        name: 'KuroCat › main',
        path: '/Users/me/orca/workspaces/KuroCat/main',
        branch: 'main',
        project: 'KuroCat',
        projectId: null,
        hostId: 'local'
      }
    ],
    truncated: false
  }
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': twoWorkspaces } }) })

  // Orca says which workspace the person is looking at.
  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'identity:wt2:local:66917128',
      branch: 'main',
      displayName: 'KuroCat › sockeye',
      terminals: []
    }
  } as never)

  // A coordinator waking an agent in another workspace must not put a pill on the pet. It may cost
  // one `idle` clear: a reload wipes what the bridge tracked, so a pin an earlier worker left has no
  // other way down (item 44), and a clear for a session the pet is not showing removes nothing.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 0, 'background work stays off the pet')
  assert.equal(calls.length, 1, 'one idempotent clear, and nothing per re-report')
  assert.equal(calls[0].body.state, 'idle')
  assert.equal(calls[0].body.terminalId, 'term_background', 'the clear names the session')

  // The focused workspace's own work does bubble.
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_focused' }) as never)
  assert.equal(bubbles(calls).length, 1)
  assert.equal(bubbles(calls)[0].body.terminalId, 'term_focused')

  // A blocked agent needs a person, so it bubbles from any workspace.
  await worker.emit('agent.status.changed', statusPayload('blocked', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 2)
  assert.equal(bubbles(calls)[1].body.state, 'blocked')

  // `setScope all` widens it back to every workspace.
  const widened = (await worker.request('setScope' as never, { mode: 'all' } as never)) as { ok: boolean }
  assert.equal(widened.ok, true)
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 3, 'scope all forwards background work')

  await worker.deactivate()
  restore(calls)
})

test('a turn that ends in another workspace still reports', async () => {
  const calls = fakeKurocat()
  const twoWorkspaces = {
    workspaces: [
      { ...workspaces.workspaces[0] },
      {
        id: 'identity:wt2:local:elsewhere',
        kind: 'worktree' as const,
        name: 'KuroCat \u203a main',
        path: '/Users/me/orca/workspaces/KuroCat/main',
        branch: 'main',
        project: 'KuroCat',
        projectId: null,
        hostId: 'local'
      }
    ],
    truncated: false
  }
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': twoWorkspaces } }) })

  await worker.emit('workspace.changed', {
    context: {
      workspaceId: 'identity:wt2:local:66917128',
      branch: 'main',
      displayName: 'KuroCat \u203a sockeye',
      terminals: []
    }
  } as never)

  // Ordinary activity elsewhere stays quiet.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_bg_done',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 0, 'background work stays quiet')

  // The turn ending there is news the person would otherwise miss, and it is transient.
  await worker.emit('agent.status.changed', statusPayload('done', {
    terminalId: 'term_bg_done',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 1, 'a finish elsewhere still reports')
  assert.equal(bubbles(calls)[0].body.state, 'done')

  await worker.deactivate()
  restore(calls)
})

test('before Orca names a focused workspace nothing is dropped', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  // Silence before `workspace.changed` would hide real work, so everything goes through.
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_early' }) as never)
  assert.equal(calls.length, 1)

  await worker.deactivate()
  restore(calls)
})

// --- P1-2: the scope filter compares workspace ids, and a missing criterion is not a "no" -------

const FOCUSED_LIST_ID = 'identity:wt2:local:66917128'

/** Orca names which workspace the person is looking at; `workspaceId` may be withheld. */
const focusedOn = (displayName: string, extra: Record<string, unknown> = {}) => ({
  context: { workspaceId: FOCUSED_LIST_ID, branch: 'main', displayName, terminals: [], ...extra }
})

test('a refused workspace.list no longer hides the focused workspace', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({
      capabilities: ['agent:read'],
      results: { 'workspace.list': hostError('capability_denied', 'workspace:read is not granted') }
    })
  })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  // The label is gone, but the id says this is the focused workspace: the pet must still hear it.
  // (It used to be dropped, which is the "cat plays dead" failure the audit found.)
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_focused' }) as never)
  assert.equal(calls.length, 1, 'the focused workspace still bubbles without a name')
  assert.equal(calls[0].body.workspace, undefined, 'the label is what is missing, not the event')

  // Degrading the filter is worth saying, once — not once per event.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_focused_2',
    receivedAt: 1_796_575_660_000
  }) as never)
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_focused_3',
    receivedAt: 1_796_575_661_000
  }) as never)
  const degraded = worker.logs.filter((line) => line.includes('scope filtering degraded'))
  assert.equal(degraded.length, 1, `degradation is logged once: ${JSON.stringify(worker.logs)}`)

  await worker.deactivate()
  restore(calls)
})

test('an empty workspace.list does not hide the focused workspace either', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': { workspaces: [], truncated: false } } })
  })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_focused' }) as never)
  assert.equal(calls.length, 1, 'an unnamed list must not silence the pet')
  assert.ok(
    worker.logs.some((line) => line.includes('scope filtering falls back to workspace ids')),
    `the empty list is explained: ${JSON.stringify(worker.logs)}`
  )
  await worker.deactivate()
  restore(calls)
})

test('a workspace whose display name differs is matched by id', async () => {
  const calls = fakeKurocat()
  // Orca's two naming paths disagree here: the list says `KuroCat › sockeye`, the focused context
  // says `KuroCat 改造人`. Ids still agree, so this is the focused workspace.
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await worker.emit('workspace.changed', focusedOn('KuroCat 改造人') as never)
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_focused' }) as never)
  assert.equal(bubbles(calls).length, 1, 'the id decides, not the spelling of the name')
  assert.equal(bubbles(calls)[0].body.workspace, 'KuroCat › sockeye', 'the bubble keeps the resolved label')

  // A different workspace with ids on both sides is still background work, name or no name.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 1, 'another workspace stays quiet')
  assert.equal(calls.length, 2, 'and costs at most one clear')

  await worker.deactivate()
  restore(calls)
})

test('an event that neither names nor identifies its workspace bubbles instead of vanishing', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  // An older host: no `workspaceListId`, and `workspaceId` null because Orca cannot tie the pane to
  // a workspace. There is no way to tell which workspace this is, so hiding it would be a guess.
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'structured-agent-session-abc:def',
    state: 'working',
    receivedAt: 1
  } as never)
  assert.equal(calls.length, 1, 'an unattributable event is forwarded, not dropped')
  assert.ok(
    worker.logs.some((line) => line.includes('scope filter cannot attribute an event')),
    `the guess is explained: ${JSON.stringify(worker.logs)}`
  )
  await worker.deactivate()
  restore(calls)
})

// --- P1-4: a missing criterion is not a false one ----------------------------------------------

/** One chat tab, tracked, ready to be judged by a `workspace.changed`. */
async function trackedChat(agentsList: unknown) {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': workspaces, 'agents.list': agentsList } })
  })
  await worker.emit('agent.status.changed', statusPayload('working') as never)
  assert.equal(calls.length, 1, 'the chat bubble is up to begin with')
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  return { calls, worker }
}

test('a refused agents.list never clears a chat', async () => {
  const { calls, worker } = await trackedChat(hostError('capability_denied', 'agent:read is not granted'))
  assert.equal(calls.length, 1, 'no list, no verdict: the chat stays')
  await worker.deactivate()
  restore(calls)
})

test('an empty agents.list never clears a chat', async () => {
  const { calls, worker } = await trackedChat({ agents: [] })
  assert.equal(calls.length, 1, 'a chat has no terminal or session id to be found by, so leave it')
  await worker.deactivate()
  restore(calls)
})

test('a chat agent listed without a session id keeps its bubble', async () => {
  const { calls, worker } = await trackedChat({
    agents: [{ terminalId: null, title: 'pi', agent: 'pi', state: 'working', stateStartedAt: 1 }]
  })
  assert.equal(calls.length, 1, 'an unverifiable chat is not cleared on a guess')
  await worker.deactivate()
  restore(calls)
})

test('a chat with a session id is still cleared when Orca no longer lists it', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': workspaces, 'agents.list': { agents: [] } } })
  })
  await worker.emit('agent.status.changed', statusPayload('working', { sessionId: 'session_gone' }) as never)
  assert.equal(calls.length, 1)
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  // The other half of the rule: with an identity Orca can confirm, a missing entry is real news.
  assert.equal(calls.length, 2, 'a chat Orca can name is cleared when it is gone')
  assert.equal(calls[1].body.state, 'idle')
  await worker.deactivate()
  restore(calls)
})

test('workspace.changed without a workspaceId still moves the focus and clears nothing', async () => {
  const calls = fakeKurocat()
  const terminalId = 'term_live-0000'
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': workspaces,
        'agents.list': { agents: [{ terminalId: null, title: null, agent: null, state: 'working', stateStartedAt: 1 }] }
      }
    })
  })
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId }) as never)
  assert.equal(calls.length, 1)

  // The host type makes `workspaceId` optional; without it the focus must still move (the old
  // early return dropped the name too) and no session may be reconciled.
  await worker.emit('workspace.changed', {
    context: { branch: 'main', displayName: 'KuroCat 改造人', terminals: [] }
  } as never)

  const scope = (await worker.request('setScope' as never, { mode: 'focused' } as never)) as {
    ok: boolean
    focusedWorkspace: string | null
  }
  assert.equal(scope.focusedWorkspace, 'KuroCat 改造人', 'the focus follows the name alone')
  assert.equal(calls.length, 1, 'nothing is cleared without an id to reconcile against')
  assert.ok(
    worker.logs.some((line) => line.includes('carried no workspaceId')),
    `the skipped reconciliation is explained: ${JSON.stringify(worker.logs)}`
  )

  await worker.deactivate()
  restore(calls)
})

test('a removed workspace clears a session tracked without a workspaceListId', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  // An older host, or a pane Orca could not tie to a list entry: only the raw `workspaceId` is known.
  await worker.emit('agent.status.changed', statusPayload('working', {
    workspaceListId: undefined,
    terminalId: 'term_legacy'
  }) as never)
  assert.equal(calls.length, 1)

  await worker.emit('workspace.removed', {
    workspaceId: WORKSPACE_ID,
    kind: 'worktree',
    path: '/Users/me/orca/workspaces/KuroCat/sockeye'
  } as never)

  assert.equal(calls.length, 2, 'a session with only a raw id is still attributed to the removal')
  assert.equal(calls[1].body.state, 'idle')
  assert.equal(calls[1].body.terminalId, 'term_legacy')

  await worker.deactivate()
  restore(calls)
})

// --- P1-3: the host's own capabilities decide what the bridge is allowed to do -----------------

/**
 * The same worker, run against an older host than this Orca is.
 *
 * `mountWorker` builds the `orca` object itself and hands it to the default export, so wrapping the
 * module is the honest way to test a version gate: identical worker code and identical mock host,
 * one downgraded `api`. Without this the mock host always looks like host API 1.10 and the "old
 * host" branch could never run (2026-12-10 audit, P1-3).
 */
const onHostApi = (major: number, minor: number) => ({
  default: (orca: Parameters<typeof main.default>[0]) =>
    main.default({ ...orca, api: { major, minor } })
})

test('a host too old to scope agents.list never reconciles across workspaces', async () => {
  const calls = fakeKurocat()
  // Host API 1.9: `workspaceListId` and `sessionId` are there, `agents.list` still answers for the
  // focused workspace whatever it is asked for. A list like the one configured below (another
  // workspace's agents) is exactly what such a host would hand back, and judging this workspace by
  // it would clear a live bubble — the one outcome the bridge promises never happens.
  const worker = await mountWorker(onHostApi(1, 9), {
    host: mockHost({
      results: {
        'workspace.list': workspaces,
        'agents.list': {
          agents: [
            { terminalId: 'term_somewhere_else', title: null, agent: null, state: 'working', stateStartedAt: 1 }
          ]
        }
      }
    })
  })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_here' }) as never)
  assert.equal(calls.length, 1, 'the bubble is up to begin with')

  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  assert.equal(calls.length, 1, 'nothing is cleared when the host cannot scope the list')
  assert.equal(
    worker.host.callsOf('agents.list').length,
    0,
    'the call is not even made: an answer about the focused workspace is not an answer about this one'
  )
  const degraded = worker.logs.filter((line) => line.includes('reconciliation degraded'))
  assert.equal(degraded.length, 1, `the degradation is logged once: ${JSON.stringify(worker.logs)}`)
  assert.match(degraded[0], /cannot list agents for one workspace/)

  // The capability summary says up front which of the four gates are off.
  const summary = worker.logs.filter((line) => line.includes('KuroCat host capabilities'))
  assert.equal(summary.length, 1)
  assert.ok(summary[0].includes('host API 1.9'), summary[0])
  assert.ok(summary[0].includes('agents.list(workspaceId) UNAVAILABLE'), summary[0])
  assert.ok(summary[0].includes('workspace.list available'), summary[0])

  await worker.deactivate()
  restore(calls)
})

test('a refused agents.list degrades once and clears nothing', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({
      results: {
        'workspace.list': workspaces,
        'agents.list': hostError('capability_denied', 'agent:read is not granted')
      }
    })
  })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_here' }) as never)
  assert.equal(calls.length, 1)

  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  assert.equal(calls.length, 1, 'a refusal is not a verdict: the agent stays')
  assert.equal(worker.host.callsOf('agents.list').length, 2, 'the call is retried on the next focus change')

  const degraded = worker.logs.filter((line) => line.includes('reconciliation degraded'))
  assert.equal(degraded.length, 1, `one line for two refusals: ${JSON.stringify(worker.logs)}`)
  assert.match(degraded[0], /agents\.list is unavailable/)

  await worker.deactivate()
  restore(calls)
})

test('an empty agents.list clears only the workspace it was asked about', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': workspaces, 'agents.list': { agents: [] } } })
  })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_here' }) as never)
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_elsewhere',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(calls.length, 2)

  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  // An empty list for the focused workspace is real news about the agents in it …
  const clears = calls.filter((call) => call.body.state === 'idle')
  assert.equal(clears.length, 1, 'exactly one session is cleared')
  assert.equal(clears[0].body.terminalId, 'term_here', 'the focused workspace\'s agent, not the other one')
  // … and says nothing at all about another workspace's agent.
  assert.ok(
    !calls.some((call) => call.body.terminalId === 'term_elsewhere' && call.body.state === 'idle'),
    'another workspace\'s list can never clear a session it was not asked about'
  )

  await worker.deactivate()
  restore(calls)
})

// --- P2-3 / P2-4 / P2-5: what a skipped event still has to do ---------------------------------

test('a background agent that resumes working takes its pinned question down', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  // The person is looking at this workspace; the agent that needs them is in another one.
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  await worker.emit('agent.status.changed', statusPayload('blocked', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(calls.length, 1, 'a question bubbles from any workspace')
  assert.equal(calls[0].body.state, 'blocked')

  // They answered it. The agent is working again — still in the other workspace, so by scope this
  // produces no pill of its own, but the pinned "等你确认操作" must not stay on screen.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(calls.length, 2, 'one downgrade event, not silence')
  assert.equal(calls[1].body.state, 'idle', 'the stale question is taken down')
  assert.equal(calls[1].body.terminalId, 'term_background', 'the same session, so the same pill')
  assert.equal(calls[1].body.text, undefined, 'no text: the pet drops that bubble')

  // A background agent that was never pinned costs one idempotent clear and then nothing: the
  // clear is what takes a pin down when the worker that made it is gone, so it is spent once per
  // session, not once per re-report.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_quiet_background',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 1, 'ordinary background work still stays off the pet')
  assert.equal(calls.length, 3, 'its pin, if any, comes down and then it is quiet')
  assert.equal(calls[2].body.state, 'idle')
  assert.equal(calls[2].body.terminalId, 'term_quiet_background')

  await worker.deactivate()
  restore(calls)
})

test('a pin left by a worker that is gone is taken down by the next skip', async () => {
  // The incident (item 44): the pill said "sockeye 等你确认操作" for hours while Orca had nothing to
  // confirm, and the log for that stretch held only `KuroCat skipped working for sockeye`. A reload
  // a pin had no owner at all. A reload wipes `tracked`/`lastState`, so the downgrade could only
  // ever fire inside the one process that raised the pin — and that process was gone before the
  // agent resumed.
  const calls = fakeKurocat()
  const before = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await before.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)
  // `blocked`/`waiting` bubble from any workspace, so the pin goes up while the person is elsewhere.
  await before.emit('agent.status.changed', statusPayload('blocked', {
    terminalId: 'term_left_behind',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].body.state, 'blocked')
  // The worker is replaced without a teardown (a crash, a kill, a dev reload), which is the case
  // `deactivate()` cannot cover: no clear was ever sent for that pill.
  restore(calls)

  const after = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  // The agent resumed, still in the other workspace: by scope this is not news, but the pinned
  // question the previous worker left on screen has to come down, tracked or not.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_left_behind',
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(after.length, 1, 'one clear for a session this process never tracked')
  assert.equal(after[0].body.state, 'idle', 'the orphaned pin is taken down')
  assert.equal(after[0].body.terminalId, 'term_left_behind', 'it names the same session, so the same pill')
  assert.equal(after[0].body.text, undefined, 'no text: the pet drops that bubble')

  // And it does not repeat once per re-report.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_left_behind',
    workspaceListId: 'identity:wt2:local:elsewhere',
    receivedAt: 1_796_575_659_974
  }) as never)
  assert.equal(after.length, 1, 'the repair is spent once, not once a second')

  await worker.deactivate()
  restore(after)
})

/** Two named workspaces, so a skipped message can name the one it is about. */
const twoNamedWorkspaces = {
  workspaces: [
    { ...workspaces.workspaces[0] },
    {
      id: 'identity:wt2:local:elsewhere_named',
      kind: 'worktree' as const,
      name: 'KuroCat \u203a elsewhere',
      path: '/Users/me/orca/workspaces/KuroCat/elsewhere',
      branch: 'main',
      project: 'KuroCat',
      projectId: null,
      hostId: 'local'
    }
  ],
  truncated: false
}

test('skipped events do not flood the log', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, {
    host: mockHost({ results: { 'workspace.list': twoNamedWorkspaces } })
  })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  // Orca re-reports a background agent about once a second; ten of them used to be ten log lines a
  // second (the audit measured 40+ lines in two minutes with one agent).
  for (let i = 0; i < 10; i += 1) {
    await worker.emit('agent.status.changed', statusPayload('working', {
      terminalId: 'term_background',
      workspaceListId: 'identity:wt2:local:elsewhere',
      receivedAt: 1_796_575_658_974 + i * 1_000
    }) as never)
  }
  const skipped = worker.logs.filter((line) => line.includes('KuroCat skipped'))
  assert.equal(skipped.length, 1, `ten identical skips, one line: ${JSON.stringify(worker.logs)}`)
  // Ten reports in the same instant cost one clear, not ten: the throttle is per session, and it is
  // the same reason the log line is throttled — a background agent re-reports about once a second.
  assert.equal(calls.length, 1, 'ten skips, one clear')
  assert.equal(calls[0].body.state, 'idle')

  // A different workspace is its own message, so the log still explains a mixed picture.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId: 'term_background_2',
    workspaceListId: 'identity:wt2:local:elsewhere_named'
  }) as never)
  const distinct = worker.logs.filter((line) => line.includes('KuroCat skipped'))
  assert.equal(distinct.length, 2, `another workspace is named too: ${JSON.stringify(worker.logs)}`)
  assert.equal(calls.length, 2, 'a second session is its own clear, and still nothing more')

  await worker.deactivate()
  restore(calls)
})

test('a skipped session leaves no tool state behind', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await worker.emit('workspace.changed', focusedOn('KuroCat › sockeye') as never)

  const terminalId = 'term_background_tools'
  // Orca fires tool hooks for the background agent; nothing is on screen for it, so none of it may
  // be kept (audit P2-5: `inflightTools` was only ever added to for untracked sessions).
  for (const callId of ['call-1', 'call-2', 'call-3']) {
    await worker.hooks.fire('agent.tool.before', {
      agent: 'claude',
      workspaceId: WORKSPACE_ID,
      terminalId,
      tool: 'Bash',
      input: {},
      callId
    } as never)
  }
  // The next status event for it is skipped, which is where the residue is dropped.
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId,
    workspaceListId: 'identity:wt2:local:elsewhere'
  }) as never)
  assert.equal(bubbles(calls).length, 0, 'nothing was shown')
  assert.equal(calls.length, 1, 'only the idempotent clear went out')

  // Proof the residue is gone: widen the scope so the session bubbles, and its phase must be the
  // wide one (no tool in flight) rather than "still executing" from a hook nobody cleaned up.
  await worker.request('setScope' as never, { mode: 'all' } as never)
  await worker.emit('agent.status.changed', statusPayload('working', {
    terminalId,
    workspaceListId: 'identity:wt2:local:elsewhere',
    receivedAt: 1_796_575_700_000
  }) as never)
  assert.equal(bubbles(calls).length, 1)
  assert.equal(bubbles(calls)[0].body.phase, 'thinking', 'no residue: the tool calls were forgotten')

  await worker.deactivate()
  restore(calls)
})

// --- P2-9 / P2-10: what the worker says on the way out, and what a receipt means ---------------

test('deactivate takes every bubble down once, and says nothing the second time', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_a' }) as never)
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_b' }) as never)
  assert.equal(calls.length, 2)

  // Orca awaits `deactivate()` for at most 2 s, so this has to be short and complete.
  await worker.deactivate()
  const clears = calls.filter((call) => call.body.state === 'idle')
  assert.equal(clears.length, 2, 'each live session is taken down once')
  assert.deepEqual(clears.map((call) => call.body.terminalId).sort(), ['term_a', 'term_b'])
  assert.ok(clears.every((call) => call.body.text === undefined), 'no text: the pet drops the bubble')

  // Idempotent: a second teardown has nothing left to report.
  const afterFirst = calls.length
  await main.deactivate()
  assert.equal(calls.length, afterFirst, 'the teardown only ever runs once')
})

test('the receipt line says accepted, not drawn', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  await worker.emit('agent.status.changed', statusPayload('working', { terminalId: 'term_receipt' }) as never)

  const receipt = worker.logs.find((line) => line.includes('KuroCat accepted'))
  assert.ok(receipt, `the receipt is logged: ${JSON.stringify(worker.logs)}`)
  assert.match(receipt, /\(queued for the pet\)$/, 'accepted == parsed, not "the pet drew it"')
  assert.ok(!worker.logs.some((line) => line.includes('KuroCat took')), 'the old wording is gone')

  await worker.deactivate()
  restore(calls)
})

test('a terminal approval carries the pending agent.tool.before command preview to KuroCat', async () => {
  const calls = fakeKurocat()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.list': workspaces } }) })
  const terminalId = 'term_approve_detail'

  await worker.emit('agent.status.changed', statusPayload('working', { terminalId }) as never)
  await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    terminalId,
    workspaceId: WORKSPACE_ID,
    tool: 'Bash',
    input: { command: 'rm -rf dist && npm run build' },
    callId: 'call_approval_1'
  } as never)
  await worker.emit('agent.status.changed', statusPayload('blocked', { terminalId }) as never)

  const blocked = calls.find((call) => call.body.state === 'blocked')
  assert.ok(blocked, `blocked event posted: ${JSON.stringify(calls)}`)
  assert.equal(blocked.body.tool, 'Bash')
  assert.equal(blocked.body.detail, 'Bash: rm -rf dist && npm run build')

  await worker.deactivate()
  restore(calls)
})
