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
  BRIDGE_VERSION,
  KurocatBridge,
  buildClearEvent,
  describeHostCapabilities,
  detectHostCapabilities,
  expiryTtlMs,
  buildStatusEvent,
  buildToolEvent,
  isPinnedState,
  resolveEndpoint,
  sessionKeyOf,
  toolCallIdOf,
  type OrcaAgentState,
  type OrcaStatusPayload,
  type OrcaToolPayload
} from './kurocat'

/** Orca's workspace list changes rarely; a minute keeps labels fresh without polling hard. */
const WORKSPACE_CACHE_MS = 60_000
/** Unknown workspace ids retry quickly enough to name a new workspace without hammering the host. */
const UNKNOWN_WORKSPACE_REFRESH_MS = 3_000

/**
 * How often one skip message may be written, per (state, workspace).
 *
 * Background agents re-report their state about once a second, so an unlimited line per skipped
 * event was 40+ lines in two minutes on this machine, and ~10 lines a second with ten background
 * agents (2026-12-10 audit, P2-4). The message is still useful when a person wonders why the cat
 * is quiet, so it is throttled rather than removed.
 */
const SKIP_LOG_INTERVAL_MS = 30_000
/** Distinct (state, workspace) pairs remembered for throttling; agent-supplied names, so bounded. */
const SKIP_LOG_KEYS_MAX = 64

/**
 * How often a skipped session may have its pill taken down, per session.
 *
 * A skipped event normally costs nothing, but after a worker reload nothing is tracked any more,
 * and a pin an earlier process made has no other way down: the pet cannot tell a stale pin from a
 * real one, and its own backstop is `PINNED_TTL_MS` (30 minutes). One clear per session per window
 * keeps that repair going without turning a background agent's per-second re-report into a
 * request per second.
 */
const SKIP_CLEAR_INTERVAL_MS = 30_000

/**
 * How long `deactivate()` may spend taking bubbles down.
 *
 * Orca waits at most 2 s for a worker's `deactivate()`, so the clearing is best-effort with a
 * budget well inside that: a stopped pet must not make Orca's reload feel hung.
 */
const SHUTDOWN_BUDGET_MS = 800

/** What this module's `deactivate()` runs, for the activation that is live. */
let shutdown: (() => Promise<void>) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  // A new activation replaces the previous one's teardown (the host starts a fresh process for a
  // reload, so the old one is already gone).
  shutdown = null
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
  // The version is in the first line so `orca plugin logs local.kurocat-bridge` answers "which copy
  // is Orca running": a dev folder can be reloaded from a stale app-data copy after an upgrade.
  orca.log(`KuroCat Bridge ${BRIDGE_VERSION} forwarding to ${bridge.endpointUrl}`)

  const workspaceNames = new Map<string, string>()
  let workspaceFetchedAt = 0
  let workspaceRequest: Promise<void> | null = null
  let unknownWorkspaceRefreshAt = 0

  /** Causes already explained once, so a degraded filter costs one log line, not one per event. */
  const loggedCauses = new Set<string>()
  const logOnce = (cause: string, message: string): void => {
    if (loggedCauses.has(cause)) return
    loggedCauses.add(cause)
    orca.log(message)
  }

  /**
   * What this Orca can do, read once here rather than assumed per call.
   *
   * `engines.orca` in the manifest is an app version, not the host API the plugin talks to, and the
   * four features the bridge uses arrived in four different host API minors (see `HOST_API`).
   * Reading them once means an old host degrades in one place with one log line instead of failing
   * quietly on each event — and, for `agents.list(workspaceId)`, means the dangerous case (a list
   * for another workspace judging this one's sessions) is refused before it is called at all.
   */
  const capabilities = detectHostCapabilities(orca)
  orca.log(`KuroCat host capabilities — ${describeHostCapabilities(capabilities)}`)

  /**
   * One line per (state, workspace) per `SKIP_LOG_INTERVAL_MS`.
   *
   * Skipping is a decision, not an error, and it happens once a second per background agent; a line
   * per event drowns everything else in `orca plugin logs`.
   */
  const skippedAt = new Map<string, number>()
  const logSkip = (state: string, workspace: string | undefined): void => {
    const label = workspace ?? 'an unfocused workspace'
    const cause = `${state}\u0000${label}`
    const now = Date.now()
    if (now - (skippedAt.get(cause) ?? 0) < SKIP_LOG_INTERVAL_MS) return
    if (skippedAt.size >= SKIP_LOG_KEYS_MAX) {
      const oldest = skippedAt.keys().next().value
      if (oldest !== undefined) skippedAt.delete(oldest)
    }
    skippedAt.set(cause, now)
    orca.log(`KuroCat skipped ${state} for ${label}`)
  }

  /**
   * When each session last had a skipped event take its pill down.
   *
   * The map exists so the orphan clear below stays bounded: a background agent re-reports about
   * once a second, and one request per report would be the storm the scope filter exists to avoid
   * (`deactivate()` is not the only thing this worker owes the host). Keys are agent-supplied
   * session keys, so the map needs the same cap `skippedAt` has.
   */
  const skippedClearedAt = new Map<string, number>()
  const claimSkippedClear = (key: string): boolean => {
    const now = Date.now()
    if (now - (skippedClearedAt.get(key) ?? 0) < SKIP_CLEAR_INTERVAL_MS) return false
    if (skippedClearedAt.size >= SKIP_LOG_KEYS_MAX) {
      const oldest = skippedClearedAt.keys().next().value
      if (oldest !== undefined) skippedClearedAt.delete(oldest)
    }
    skippedClearedAt.set(key, now)
    return true
  }

  /** `workspaceListId` -> display name, so a bubble reads "Orca › 小马哥" instead of a UUID. */
  const refreshWorkspaces = (force = false): Promise<void> => {
    if (!capabilities.workspaceList) {
      // Not offered at all: calling it would only produce a refusal per attempt. Labels and the
      // name half of the scope filter are gone, the id half still works.
      logOnce(
        'workspace.list-missing',
        'this host offers no workspace.list (host API 1.3): bubbles carry no workspace label, and an event naming no id has to bubble'
      )
      return Promise.resolve()
    }
    if (workspaceRequest) return workspaceRequest
    if (!force && Date.now() - workspaceFetchedAt < WORKSPACE_CACHE_MS) return Promise.resolve()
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

  const refreshUnknownWorkspace = async (): Promise<void> => {
    const now = Date.now()
    if (now - unknownWorkspaceRefreshAt < UNKNOWN_WORKSPACE_REFRESH_MS) return
    unknownWorkspaceRefreshAt = now
    await refreshWorkspaces(true)
  }

  const workspaceNameFor = async (payload: { workspaceListId?: string }): Promise<string | undefined> => {
    const id = payload.workspaceListId?.trim()
    if (!id) return undefined
    const known = workspaceNames.get(id)
    if (known) return known
    // An unknown id must not sit behind the ordinary cache: a new workspace needs its name now.
    await refreshUnknownWorkspace()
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
   * A tracked-shaped description of a session that came from the event, not from `tracked`.
   *
   * Taking a pill down only needs the same identity the pet already has on screen — pane key,
   * terminal id, workspace label — and after a reload the event is the only place those are left.
   */
  const clearedFromEvent = (
    payload: { paneKey: string; terminalId?: string; workspaceId?: string },
    workspace: string | undefined
  ): Tracked => ({
    paneKey: payload.paneKey,
    terminalId: payload.terminalId?.trim() || undefined,
    surface: payload.terminalId?.trim() ? 'terminal' : 'chat',
    workspaceId: payload.workspaceId?.trim() || undefined,
    workspace
  })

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
  const applyScope = (value: unknown): void => {
    scope = value === 'all' ? 'all' : 'focused'
    orca.log(`KuroCat Bridge scope is now ${scope}`)
  }
  const readScopeSetting = async (): Promise<void> => {
    try {
      applyScope(await orca.settings.get('scope'))
    } catch (error) {
      orca.log(`KuroCat Bridge scope setting unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  void readScopeSetting()
  orca.settings.onDidChange((change) => {
    if (change.key === 'scope') void readScopeSetting()
  })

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
      // `error`/`failed` are not states `agent.status.changed` produces (the host type has four,
      // see `OrcaAgentState`). They are here only so a hand-written `curl` payload — which
      // KuroCat's `orca_state_to_status` still accepts — bubbles from any workspace like the failure
      // it is. Same for `expiryTtlMs` and the adapter's `"error" | "failed"` arm.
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
    const event = buildStatusEvent(payload as OrcaStatusPayload, { workspace })
    if (!event) return
    // One bubble per agent is only half the job: Orca keeps every tab the person ever opened
    // alive, and a coordinator wakes agents in workspaces nobody is looking at, so a stack of
    // pills appears for work the person is not doing. Only the focused workspace's ordinary
    // activity earns a bubble; anything that needs a person (`blocked`, `waiting`) or reports a
    // failure always does, whichever workspace it came from. `setScope` widens this at runtime.
    if (!shouldForward(payload, workspace)) {
      // A pinned bubble (`waiting`/`blocked`) stays on screen until something replaces it, so a
      // session that resolved its question and went back to `working` in a workspace we do not
      // bubble must be taken down explicitly: otherwise "等你确认操作" hangs there until the
      // bridge's 30 minute safety net (2026-12-10 audit, P2-3). This is the same `idle` clear a
      // closed pane gets — the pill is simply not news any more, and a later `blocked`/`done` from
      // that workspace re-tracks and re-bubbles it.
      //
      // The clear cannot be gated on `tracked`, though: that map only knows what *this* process
      // put up, and a reload wipes it, so the P2-3 downgrade was unreachable in exactly the case
      // that produces a day-long pill — a pin made by a worker that is gone, with every later
      // `working` for it landing here with nothing tracked (2026-12-10, item 44). A skipped event
      // is still a statement that the pill is not news, and an `idle` clear for a session the pet
      // is not showing removes nothing, so the clear goes out either way. What stays bounded is
      // the cost: one per session per `SKIP_CLEAR_INTERVAL_MS`, not one per re-report.
      const info = tracked.get(key)
      const pinned = Boolean(info) && isPinnedState(bridge.stateOf(key))
      if (pinned || claimSkippedClear(key)) {
        await clearSession(key, info ?? clearedFromEvent(payload, workspace))
      }
      if (!info) {
        // Nothing on screen for this key, so Orca's tool hooks for it (which are booked before the
        // scope decision) must not accumulate (P2-5).
        bridge.forgetSession(key)
      }
      logSkip(String(payload.state ?? ''), workspace)
      return
    }
    // Back on screen, so the next skip for this session may clear straight away again.
    skippedClearedAt.delete(key)
    tracked.set(key, {
      paneKey: payload.paneKey,
      terminalId: payload.terminalId?.trim() || undefined,
      // Only recorded when the host is new enough to send it: a field the host cannot send must not
      // be invented from a stray value, and `undefined` here already means "do not judge on it".
      sessionId: capabilities.sessionId ? payload.sessionId?.trim() || undefined : undefined,
      surface: payload.terminalId?.trim() ? 'terminal' : 'chat',
      // Both of Orca's names for the workspace, so every later comparison has one to work with.
      workspaceId: payload.workspaceId?.trim() || undefined,
      workspaceListId: capabilities.workspaceListId
        ? payload.workspaceListId?.trim() || undefined
        : undefined,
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
    bridge.cancelSession(key)
    tracked.delete(key)
    const event = buildClearEvent({
      paneKey: info.paneKey,
      terminalId: info.terminalId,
      workspace: info.workspace,
      workspaceId: info.workspaceId,
      title: bridge.detailOf(key).title
    })
    if (!event) return
    await bridge.send(event)
  }

  /**
   * Reconciles the sessions believed live in one workspace against Orca's own list for it, and
   * clears the ones Orca no longer knows. `agents.list` answers for one workspace only, so a
   * session is only ever judged by a list for the workspace it was attributed to — and only when
   * this host can scope that call to a workspace at all (`liveKeysOf`).
   *
   * The rule throughout is "a missing criterion is not a false one": when Orca's list cannot be
   * read, or cannot vouch for a session either way, the session is left alone. A bubble that
   * lingers is a small annoyance that the bridge's own deadline retires; clearing a session that
   * is still running takes a live agent's pill off the screen.
   */
  /**
   * Orca's own list of the agents one workspace has, or `null` when it cannot be trusted.
   *
   * `null` is the answer in both failure modes, and both mean the same thing downstream: no session
   * is cleared, because a verdict without a list is a guess.
   *
   * 1. **The host cannot scope the call.** Below host API 1.10 `agents.list` has no `workspaceId`
   *    parameter and answers for the *focused* workspace. Called from a `workspace.changed` for
   *    another workspace, that answer describes someone else's agents, and comparing it with this
   *    workspace's sessions would clear live bubbles — the one thing the bridge promises never
   *    happens. So the call is not made at all, rather than made and then distrusted.
   * 2. **The call was refused.** Capability withdrawn, Orca busy, consent missing: nothing to
   *    judge against.
   */
  const liveKeysOf = async (workspaceId: string): Promise<Set<string> | null> => {
    if (!capabilities.agentsListWorkspaceScope) {
      logOnce(
        'reconcile-degraded',
        `reconciliation degraded: this host API ${
          capabilities.versionKnown
            ? `${capabilities.major}.${capabilities.minor}`
            : '(version unreported)'
        } cannot list agents for one workspace (needs 1.10), so cross-workspace cleanup is off — a bubble is only retired by its own deadline or by a workspace removal`
      )
      return null
    }
    try {
      const result = await orca.host.call('agents.list', { workspaceId })
      const liveKeys = new Set<string>()
      for (const agent of result.agents) {
        if (agent.terminalId) liveKeys.add(agent.terminalId)
        if (agent.sessionId) liveKeys.add(agent.sessionId)
        // `agents.list` has no `paneKey` field on host API 1.10, but a chat tab's only key in the
        // bridge is its pane key, so read one if a host ever reports it: then a chat can be matched
        // instead of being judged only by a `sessionId` it may not have.
        const paneKey = (agent as { paneKey?: string | null }).paneKey
        if (paneKey) liveKeys.add(paneKey)
      }
      return liveKeys
    } catch (error) {
      // Once, not once per focus change: a withdrawn capability would otherwise write a line on
      // every `workspace.changed` for the life of the session.
      logOnce(
        'reconcile-degraded',
        `reconciliation degraded: agents.list is unavailable (${
          error instanceof Error ? error.message : String(error)
        }), so no session is cleared on this workspace's events`
      )
      return null
    }
  }

  const reconcileWorkspace = async (context: {
    workspaceId: string
    terminals: readonly { id: string }[]
    displayName?: string
  }): Promise<void> => {
    const { workspaceId, terminals, displayName } = context
    const workspaceIds = workspaceIdsOf(context)
    const liveKeys = await liveKeysOf(workspaceId)
    const liveTerminals = new Set(terminals.map((terminal) => terminal.id))
    for (const [key, info] of [...tracked]) {
      const trackedIds = workspaceIdsOf(info)
      const attributed =
        trackedIds.some((id) => workspaceIds.includes(id)) ||
        // A terminal the focused workspace lists is in it, whatever ids the event carried.
        Boolean(info.terminalId && liveTerminals.has(info.terminalId)) ||
        // The old name comparison, for a session tracked before the ids were recorded.
        Boolean(
          displayName &&
            info.workspace &&
            trackedIds.length === 0 &&
            info.workspace === displayName
        )
      if (!attributed) continue
      // No list: nothing to judge against. Never guess a session away.
      const live = liveKeys
      if (!live) continue
      // A session with no `terminalId` and no `sessionId` has no identity `agents.list` reports, so
      // the list cannot say it is gone; its pane key only ever rescues it.
      if (!info.terminalId && !info.sessionId) continue
      const identities = [info.terminalId, info.sessionId, info.paneKey, key].filter(
        (identity): identity is string => Boolean(identity)
      )
      if (identities.some((identity) => live.has(identity))) continue
      await clearSession(key, info)
    }
  }

  orca.events.on('workspace.changed', async (payload) => {
    const context = payload?.context
    const displayName = context?.displayName?.trim()
    const focusedIds = workspaceIdsOf(context ?? {})
    const movedToAnotherName = Boolean(
      displayName && focusedWorkspace && displayName !== focusedWorkspace
    )
    // The focus is updated even when Orca sends no `workspaceId` (the host type makes it optional,
    // and it says nothing about the focused workspace's terminals either). Returning early here
    // used to lose the name as well, so a host without that field stopped tracking focus and
    // stopped reconciling in one go.
    focusedWorkspace = displayName || focusedWorkspace
    if (focusedIds.length > 0) focusedWorkspaceId = focusedIds[0]
    // A new focus with no id must not inherit the previous workspace's: a stale id would keep
    // claiming the workspace the person just left is the focused one.
    else if (movedToAnotherName) focusedWorkspaceId = undefined
    // Reconciliation still needs a workspace id: `agents.list` answers for one workspace only, and
    // judging sessions against a workspace guessed from a display name could clear another one's.
    if (!context?.workspaceId) {
      logOnce(
        'workspace.changed-without-id',
        'workspace.changed carried no workspaceId: focus is tracked by name, session reconciliation is skipped'
      )
      return
    }
    await reconcileWorkspace({
      workspaceId: context.workspaceId,
      terminals: context.terminals ?? [],
      displayName
    })
  })

  orca.events.on('workspace.created', async () => {
    await refreshUnknownWorkspace()
  })

  orca.events.on('workspace.removed', async (payload) => {
    const removedIds = workspaceIdsOf(payload ?? {})
    if (removedIds.length === 0) return
    for (const [key, info] of [...tracked]) {
      // Tolerant on purpose: a session tracked before host API 1.7 has no `workspaceListId` at all,
      // and `undefined !== id` then left every one of its bubbles on screen until its deadline.
      // Any id either side reports is enough to attribute the session to the removed workspace.
      const trackedIds = workspaceIdsOf(info)
      if (!trackedIds.some((id) => removedIds.includes(id))) continue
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
    if (kind === 'before') {
      bridge.noteToolStart(key, toolCallIdOf(payload), undefined, payload.tool, payload.input)
    } else {
      bridge.noteToolEnd(key, toolCallIdOf(payload))
    }
    // Tool hooks only fire for terminal agents; a chat tab has nothing to add here.
    if (!payload?.terminalId) return
    const state: OrcaAgentState | undefined = bridge.stateOf(key)
    const detail = bridge.detailOf(key)
    const event = buildToolEvent(payload, kind, {
      state,
      title: detail.title,
      workspace: detail.workspace,
      workspaceId: detail.workspaceId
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

  const statusReply = () => ({
    ok: true,
    scope,
    version: BRIDGE_VERSION,
    focusedWorkspace: focusedWorkspace ?? null,
    focusedWorkspaceId: focusedWorkspaceId ?? null
  })
  orca.panels.handle('status', () => statusReply())

  // `KUROCAT_URL` / `KUROCAT_PORT` need a restart of the Orca host process, so the same override
  // is also reachable at runtime:
  //   orca plugin dev request <dir> setEndpoint --data '{"url":"http://127.0.0.1:27520"}'
  orca.panels.handle('setScope', async (input) => {
    const raw = input as { mode?: unknown } | null | undefined
    const mode = typeof raw?.mode === 'string' ? raw.mode.trim().toLowerCase() : ''
    if (mode !== 'focused' && mode !== 'all') {
      return { ok: false, error: 'expected {"mode": "focused" | "all"}', scope }
    }
    await orca.settings.set('scope', mode)
    applyScope(mode)
    // The id and the version are here so a person can check, from outside the app, that Orca
    // loaded the copy this repository builds: `orca plugin dev request . setScope --data ...`.
    return statusReply()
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

  /**
   * The last word: every bubble this bridge put up belongs to a session Orca is about to stop
   * reporting, and the pet would keep each one until its own TTL (or the 30 minute pin net).
   *
   * Ending the process is how Orca actually stops a worker, so this is not about leaks — it is
   * about leaving the screen honest on a reload/disable. Two rules keep it cheap: the timers are
   * cancelled first (nothing new can be armed), and the whole thing races a short budget so a
   * stopped pet cannot hold the host for the 2 s it waits (2026-12-10 audit, P2-9).
   */
  shutdown = async (): Promise<void> => {
    bridge.stop()
    const sends: Promise<unknown>[] = []
    for (const [key, info] of [...tracked]) {
      tracked.delete(key)
      const event = buildClearEvent({
        paneKey: info.paneKey,
        terminalId: info.terminalId,
        workspace: info.workspace,
        workspaceId: info.workspaceId,
        title: bridge.detailOf(key).title
      })
      if (event) sends.push(bridge.send(event))
    }
    if (sends.length === 0) return
    await Promise.race([
      Promise.allSettled(sends),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SHUTDOWN_BUDGET_MS)
        ;(timer as unknown as { unref?: () => void }).unref?.()
      })
    ])
  }
}

/**
 * Called by Orca (it awaits up to 2 s) before the worker stops.
 *
 * Runs at most once: a second call finds nothing left to do, which is what makes "every bubble was
 * taken down once" a property rather than a race.
 */
export async function deactivate(): Promise<void> {
  const stop = shutdown
  shutdown = null
  if (!stop) return
  await stop()
}
