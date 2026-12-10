/**
 * KuroCat Bridge — Orca side.
 *
 * Orca dispatches `agent.status.changed` for both kinds of agent it runs: an agent in a
 * terminal pane (claude, codex, …) and a chat tab (pi, hermes). `agent.tool.before/after`
 * only fire for terminal agents, so they are used to add the tool name, never as the source
 * of truth for status.
 *
 * Every event is forwarded to KuroCat's loopback `/agent/event`. KuroCat maps Orca's
 * vocabulary onto the pet's own statuses, so nothing here guesses what `blocked` means.
 */
import type { OrcaWorkerApi } from 'orca/worker'
import {
  KurocatBridge,
  buildClearEvent,
  expiryTtlMs,
  buildStatusEvent,
  buildToolEvent,
  resolveEndpoint,
  sessionKeyOf,
  toolCallIdOf,
  type OrcaAgentState,
  type OrcaStatusPayload,
  type OrcaToolPayload
} from './kurocat'

/** Orca's workspace list changes rarely; a minute keeps labels fresh without polling hard. */
const WORKSPACE_CACHE_MS = 60_000

export default function activate(orca: OrcaWorkerApi): void {
  // A trusted-worker runs in Node, but Orca's plugin typings carry no Node globals, so read the
  // environment without depending on `@types/node`.
  const env =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
  const bridge = new KurocatBridge({
    endpoint: resolveEndpoint(env),
    log: (m) => orca.log(m),
    // A session nobody spoke about any more loses its pill even if the pet window's own timer is
    // throttled: the deadline lives here, next to what Orca last said.
    onExpire: (key) => {
      const info = tracked.get(key)
      if (info) void clearSession(key, info)
    }
  })
  orca.log(`KuroCat Bridge forwarding to ${bridge.endpointUrl}`)

  const workspaceNames = new Map<string, string>()
  let workspaceFetchedAt = 0
  let workspaceRequest: Promise<void> | null = null

  /** Causes already explained once, so a degraded filter costs one log line, not one per event. */
  const loggedCauses = new Set<string>()
  const logOnce = (cause: string, message: string): void => {
    if (loggedCauses.has(cause)) return
    loggedCauses.add(cause)
    orca.log(message)
  }

  /** `workspaceListId` -> display name, so a bubble reads "Orca › 小马哥" instead of a UUID. */
  const refreshWorkspaces = (): Promise<void> => {
    if (workspaceRequest) return workspaceRequest
    if (Date.now() - workspaceFetchedAt < WORKSPACE_CACHE_MS) return Promise.resolve()
    workspaceRequest = (async () => {
      try {
        const result = await orca.host.call('workspace.list', {})
        workspaceNames.clear()
        for (const workspace of result.workspaces) {
          if (workspace.id && workspace.name) workspaceNames.set(workspace.id, workspace.name)
        }
        workspaceFetchedAt = Date.now()
        // An empty list is not a reason to go quiet either: without names the scope filter can only
        // work by id, and an event naming neither has to bubble.
        if (workspaceNames.size === 0) {
          logOnce(
            'workspace.list-empty',
            'workspace.list named no workspace: scope filtering falls back to workspace ids, and an event naming neither an id nor a workspace always bubbles'
          )
        }
      } catch (error) {
        // No workspace:read yet, or Orca is busy: the pet still works, labels fall back to the
        // worktree path.
        orca.log(`workspace.list unavailable: ${error instanceof Error ? error.message : String(error)}`)
        // The scope filter used to depend on that name, so losing it used to drop every event that
        // was not `blocked`/`waiting`/`done`. Say once that the filter degraded, and how it behaves
        // now, instead of failing silently.
        logOnce(
          'workspace.list-unavailable',
          'workspace name/id unavailable: scope filtering degraded — a workspace is matched by id, and an event naming neither an id nor a workspace always bubbles'
        )
        workspaceFetchedAt = Date.now()
      } finally {
        workspaceRequest = null
      }
    })()
    return workspaceRequest
  };

  void refreshWorkspaces()

  const workspaceNameFor = async (payload: { workspaceListId?: string }): Promise<string | undefined> => {
    const id = payload.workspaceListId?.trim()
    if (!id) return undefined
    const known = workspaceNames.get(id)
    if (known) return known
    // Resolve once for the first event of a workspace instead of waiting for a later tick.
    await refreshWorkspaces()
    return workspaceNames.get(id)
  }

  /**
   * What the bridge has reported, so a session Orca stops mentioning can be taken back down.
   * Orca dispatches no final state for a pane that closes, and a bubble outliving its agent is
   * worse than no bubble at all.
   */
  type Tracked = {
    paneKey: string
    terminalId?: string
    sessionId?: string
    surface: 'chat' | 'terminal'
    /** `<repoId>::<path>`, what `workspace.readContext` and the agent events call the workspace. */
    workspaceId?: string
    /** `identity:wt2:<host>:<ulid>`, what `workspace.list` calls the same workspace. */
    workspaceListId?: string
    workspace?: string
  }
  const tracked = new Map<string, Tracked>()

  /**
   * The ids one workspace answers to, in either of Orca's two namespaces.
   *
   * Orca names a workspace twice: `workspaceId` (`<repoId>::<path>`, carried by
   * `workspace.changed` and `agent.status.changed`) and `workspaceListId`
   * (`identity:wt2:<host>:<ulid>`, what `workspace.list` gives it and the only id a status event
   * carries on host API >= 1.7). They are stable, they are just different namespaces, so every
   * comparison here accepts either rather than betting on one.
   */
  const workspaceIdsOf = (source: {
    workspaceId?: string | null
    workspaceListId?: string
  }): string[] =>
    [source.workspaceListId?.trim(), source.workspaceId?.trim()].filter(
      (id): id is string => Boolean(id)
    )

  /**
   * The workspace the person is looking at, and how strictly that narrows the pet.
   *
   * `focused` (default): ordinary activity only bubbles for the focused workspace.
   * `all`: every workspace bubbles, the way a wall display would want.
   */
  let focusedWorkspace: string | undefined
  /**
   * The same workspace by id, which is what the comparison uses first.
   *
   * A display name is composed for people — `workspace.list` calls a worktree `KuroCat › sockeye`
   * while `context.displayName` is free to say something else, and it drifts when a worktree is
   * renamed — so a name mismatch used to hide the focused workspace's own bubbles with no way to
   * tell why. Ids do not drift; the name stays only as the fallback for a host that sends none.
   */
  let focusedWorkspaceId: string | undefined
  let scope: 'focused' | 'all' = 'focused'

  /** Whether one status event deserves a bubble under the current scope. */
  const shouldForward = (
    payload: { state?: string; workspaceId?: string | null; workspaceListId?: string },
    workspace: string | undefined
  ): boolean => {
    const state = String(payload.state ?? '').toLowerCase()
    // A person has to act, something broke, or a turn ended: those earn a bubble from any
    // workspace. A turn finishing where the person is not looking is the news a coordinator
    // would otherwise miss, and it is transient, so it never crowds out focused work.
    if (
      state === 'blocked' ||
      state === 'waiting' ||
      state === 'error' ||
      state === 'failed' ||
      state === 'done'
    ) {
      return true
    }
    if (scope === 'all') return true
    // Before Orca has told us what is focused, staying silent would hide real work.
    if (!focusedWorkspace && !focusedWorkspaceId) return true

    const eventIds = workspaceIdsOf(payload)
    // Ids first: a match is the same workspace however its two names are spelled today.
    if (focusedWorkspaceId && eventIds.includes(focusedWorkspaceId)) return true
    // Then the display name, which is all an older host (no `workspaceListId`) or a renamed
    // worktree leaves to compare.
    if (focusedWorkspace && workspace && workspace === focusedWorkspace) return true
    // Both sides reported an id and none matched: a definite "elsewhere" (a name match would have
    // been caught above).
    if (focusedWorkspaceId && eventIds.length > 0) return false
    // No id to compare, but both sides did name themselves, differently: the old name comparison,
    // kept for a host that reports no id at all.
    if (focusedWorkspace && workspace) return false
    // 判据缺失 is not 判据为假: one side cannot say which workspace this is (no name resolved, no id
    // reported), so hiding it would be a guess. Bubble, and say why once.
    logOnce(
      'scope-undecidable',
      'scope filter cannot attribute an event to a workspace (no id and no name on one side): forwarding it rather than hiding real work'
    )
    return true
  }

  orca.events.on('agent.status.changed', async (payload) => {
    const key = sessionKeyOf(payload)
    if (!key) return
    const workspace = await workspaceNameFor(payload)
    const event = buildStatusEvent(payload as OrcaStatusPayload, {
      workspace,
      agent: bridge.detailOf(key).agent
    })
    if (!event) return
    // One bubble per agent is only half the job: Orca keeps every tab the person ever opened
    // alive, and a coordinator wakes agents in workspaces nobody is looking at, so a stack of
    // pills appears for work the person is not doing. Only the focused workspace's ordinary
    // activity earns a bubble; anything that needs a person (`blocked`, `waiting`) or reports a
    // failure always does, whichever workspace it came from. `setScope` widens this at runtime.
    if (!shouldForward(payload, workspace)) {
      orca.log(`KuroCat skipped ${payload.state} for ${workspace ?? 'an unfocused workspace'}`)
      return
    }
    tracked.set(key, {
      paneKey: payload.paneKey,
      terminalId: payload.terminalId?.trim() || undefined,
      sessionId: payload.sessionId?.trim() || undefined,
      surface: payload.terminalId?.trim() ? 'terminal' : 'chat',
      // Both of Orca's names for the workspace, so every later comparison has one to work with.
      workspaceId: payload.workspaceId?.trim() || undefined,
      workspaceListId: payload.workspaceListId?.trim() || undefined,
      workspace
    })
    // Armed before the send resolves: a slow or refused send must not leave a pill with no
    // deadline at all. A duplicate report is Orca saying the agent is still alive, so it pushes
    // the deadline out just like a fresh one.
    bridge.scheduleExpiry(key, expiryTtlMs(payload as { state?: string; ttlMs?: number }))
    await bridge.send(event)
  })

  /** Takes one tracked session's bubble down and stops tracking it. */
  const clearSession = async (key: string, info: Tracked): Promise<void> => {
    bridge.cancelExpiry(key)
    tracked.delete(key)
    const event = buildClearEvent({
      paneKey: info.paneKey,
      terminalId: info.terminalId,
      workspace: info.workspace,
      title: bridge.detailOf(key).title
    })
    if (!event) return
    await bridge.send(event)
  }

  /**
   * Reconciles the sessions believed live in one workspace against Orca's own list for it, and
   * clears the ones Orca no longer knows. `agents.list` answers for one workspace only, so a
   * session is only ever cleared when it is attributed to that same workspace; when the call is
   * refused (an older host), only terminal panes are reconciled, from the terminal list.
   */
  const reconcileWorkspace = async (
    workspaceId: string,
    terminals: readonly { id: string }[],
    displayName?: string
  ): Promise<void> => {
    let liveKeys: Set<string> | null = null
    try {
      const result = await orca.host.call('agents.list', { workspaceId })
      liveKeys = new Set<string>()
      for (const agent of result.agents) {
        if (agent.terminalId) liveKeys.add(agent.terminalId)
        if (agent.sessionId) liveKeys.add(agent.sessionId)
      }
    } catch (error) {
      liveKeys = null
      orca.log(`agents.list unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }
    const liveTerminals = new Set(terminals.map((terminal) => terminal.id))
    for (const [key, info] of [...tracked]) {
      const mine = info.workspaceListId
        ? info.workspaceListId === workspaceId
        : Boolean(displayName && info.workspace && info.workspace === displayName)
      if (!mine) continue
      const identity = info.terminalId ?? key
      const stillThere = liveKeys
        ? liveKeys.has(identity) || (info.sessionId ? liveKeys.has(info.sessionId) : false)
        : info.terminalId
          ? liveTerminals.has(info.terminalId)
          : true
      if (stillThere) continue
      await clearSession(key, info)
    }
  }

  orca.events.on('workspace.changed', async (payload) => {
    const context = payload?.context
    if (!context?.workspaceId) return
    focusedWorkspace = context.displayName?.trim() || focusedWorkspace
    // The scope filter compares ids first, so the focused workspace's id is recorded next to its
    // name here; without it the filter had nothing but the display string to go on.
    const focusedIds = workspaceIdsOf(context)
    if (focusedIds.length > 0) focusedWorkspaceId = focusedIds[0]
    await reconcileWorkspace(context.workspaceId, context.terminals ?? [], context.displayName)
  })

  orca.events.on('workspace.removed', async (payload) => {
    const id = payload?.workspaceListId ?? payload?.workspaceId
    if (!id) return
    for (const [key, info] of [...tracked]) {
      if (info.workspaceListId !== id) continue
      await clearSession(key, info)
    }
  })

  // Observe-only for Orca (it does not wait on these); a thrown error or a slow answer would
  // also be ignored, but the send is fire-and-forget regardless so an agent never stalls on
  // a desktop pet that is not running.
  //
  // The tool call is booked before the event is built: only the plugin sees `before`/`after`
  // against Orca's per-second status events, so this is what lets a bare `working` mean "still
  // executing" while a long command runs and "thinking" once it is done (see `phaseOf`).
  const onTool = (kind: 'before' | 'after', payload: OrcaToolPayload): void => {
    const key = sessionKeyOf(payload)
    if (!key) return
    if (kind === 'before') bridge.noteToolStart(key, toolCallIdOf(payload))
    else bridge.noteToolEnd(key, toolCallIdOf(payload))
    // Tool hooks only fire for terminal agents; a chat tab has nothing to add here.
    if (!payload?.terminalId) return
    const state: OrcaAgentState | undefined = bridge.stateOf(key)
    const detail = bridge.detailOf(key)
    const event = buildToolEvent(payload, kind, {
      state,
      title: detail.title,
      workspace: detail.workspace
    })
    if (!event) return
    void bridge.send(event)
  }

  orca.hooks.on('agent.tool.before', (event) => {
    onTool('before', event as OrcaToolPayload)
  })
  orca.hooks.on('agent.tool.after', (event) => {
    onTool('after', event as OrcaToolPayload)
  })

  // `KUROCAT_URL` / `KUROCAT_PORT` need a restart of the Orca host process, so the same override
  // is also reachable at runtime:
  //   orca plugin dev request <dir> setEndpoint --data '{"url":"http://127.0.0.1:27520"}'
  orca.panels.handle('setScope', (input) => {
    const raw = input as { mode?: unknown } | null | undefined
    const mode = typeof raw?.mode === 'string' ? raw.mode.trim().toLowerCase() : ''
    if (mode !== 'focused' && mode !== 'all') {
      return { ok: false, error: 'expected {"mode": "focused" | "all"}', scope }
    }
    scope = mode
    orca.log(`KuroCat Bridge scope is now ${scope} (focused workspace: ${focusedWorkspace ?? 'not reported yet'})`)
    return { ok: true, scope, focusedWorkspace: focusedWorkspace ?? null }
  })

  orca.panels.handle('setEndpoint', (input) => {
    const raw = input as { url?: unknown; endpoint?: unknown } | null | undefined
    const url = typeof raw?.url === 'string' ? raw.url : typeof raw?.endpoint === 'string' ? raw.endpoint : ''
    const next = url.trim()
    if (!next) {
      return { ok: false, error: 'expected {"url": "http://127.0.0.1:<port>"}', endpoint: bridge.endpointUrl }
    }
    const normalized = /\/agent\/event$/.test(next) ? next : `${next.replace(/\/+$/, '')}/agent/event`
    bridge.retarget(normalized)
    orca.log(`KuroCat Bridge now forwarding to ${normalized}`)
    return { ok: true, endpoint: normalized }
  })
}
