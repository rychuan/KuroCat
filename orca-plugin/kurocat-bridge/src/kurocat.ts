/**
 * KuroCat side of the Orca bridge.
 *
 * Kept free of Orca imports so `src/kurocat.test.ts` can mount it with a fake `fetch`:
 * `worker.ts` does the Orca wiring, this module decides what goes on the wire and how a
 * stopped KuroCat is tolerated.
 */

/**
 * The plugin's own version, in one place.
 *
 * `orca-plugin.json` must say the same thing ("the installed copy vs the source" check in
 * `scripts/test-orca-bridge-contract.mjs` compares them), and KuroCat's `ensure_orca_bridge_plugin`
 * compares bytes, so bumping this is what makes an installed app overwrite an older copy. It is
 * logged at activate and returned by `setScope`, which is how a person confirms which copy Orca is
 * actually running: `orca plugin logs local.kurocat-bridge` / `orca plugin dev request . setScope`.
 */
export const BRIDGE_VERSION = '0.2.1'

/** Where KuroCat listens unless something overrides it. */
export const DEFAULT_PORT = 27420

/**
 * The host API minor each Orca feature the bridge uses arrived in.
 *
 * `orca-plugin.json` can only say `engines.orca` (an Orca app version), which is not the host API
 * the plugin actually talks to, so the thresholds are named here and checked against `orca.api` at
 * activate instead of being assumed. Values are from the doc comments in
 * `.orca/types/orca-host/index.d.ts`.
 */
export const HOST_API = {
  /** `workspace.list`: the display names a bubble is labelled with. */
  workspaceList: 3,
  /** `payload.workspaceListId` on status and workspace events: `workspace.list`'s own id. */
  workspaceListId: 7,
  /** `payload.sessionId`: what `agent.resume` takes, and the only identity a chat tab has. */
  sessionId: 8,
  /**
   * `agents.list` **with** `workspaceId`. Before this the method only answers for the focused
   * workspace, which is why a host below it must not be used to reconcile other workspaces.
   */
  agentsListWorkspaceId: 10
} as const

/** What this host offers of the four features above. Decided once, at activate. */
export interface HostCapabilities {
  /** `orca.api`. `minor` is 0 when the host named no version at all. */
  major: number
  minor: number
  versionKnown: boolean
  /** `workspace.list` can be called (labels; a missing one only costs the label). */
  workspaceList: boolean
  /** A status event carries `workspaceListId`, the id `workspace.list` gave the workspace. */
  workspaceListId: boolean
  /** A status event carries `sessionId`. */
  sessionId: boolean
  /**
   * `agents.list` accepts `workspaceId`, so its answer is about one named workspace.
   *
   * This is the only destructive permission in the list (a session missing from that list gets
   * cleared), so it is the only one that is never assumed: a host that names no version, or one
   * whose `has()` refuses the method, leaves it off.
   */
  agentsListWorkspaceScope: boolean
}

/**
 * What the host in front of this plugin can actually do.
 *
 * Two rules, deliberately opposite in direction:
 *
 * - A missing detail is not a reason to go silent. `workspace.list` and the two optional payload
 *   fields only add information, so a host that names no version is assumed to have them and the
 *   payload decides: an absent field is already handled as "unknown, do not judge on it".
 * - A destructive verdict is never assumed. Cross-workspace reconciliation clears bubbles, so it
 *   needs `agents.list(workspaceId)` to be positively known to exist (2026-12-10 audit, P1-3).
 */
export function detectHostCapabilities(
  probe: {
    api?: { major?: number; minor?: number } | null
    host?: { has?: (method: string) => boolean } | null
  } = {}
): HostCapabilities {
  const major = Number(probe.api?.major)
  const minor = Number(probe.api?.minor)
  const versionKnown = Number.isFinite(major) && Number.isFinite(minor)
  const known = versionKnown ? minor : 0
  const named = (since: number): boolean => versionKnown && known >= since
  const offers = (method: string): boolean => {
    try {
      return probe.host?.has?.(method) === true
    } catch {
      // A host that throws from `has` is not one to trust with a destructive call either.
      return false
    }
  }
  return {
    major: versionKnown ? major : 0,
    minor: known,
    versionKnown,
    // Detail only: a host that names no version can still offer the method.
    workspaceList: offers('workspace.list') && (versionKnown ? named(HOST_API.workspaceList) : true),
    workspaceListId: versionKnown ? named(HOST_API.workspaceListId) : true,
    sessionId: versionKnown ? named(HOST_API.sessionId) : true,
    // Destructive: positively known, or off.
    agentsListWorkspaceScope: offers('agents.list') && named(HOST_API.agentsListWorkspaceId)
  }
}

/** The one-line capability summary logged at activate, so a degraded bridge says so up front. */
export function describeHostCapabilities(capabilities: HostCapabilities): string {
  const mark = (available: boolean, label: string): string => `${label} ${available ? 'available' : 'UNAVAILABLE'}`
  const version = capabilities.versionKnown
    ? `${capabilities.major}.${capabilities.minor}`
    : 'unknown (every version-gated feature is treated as absent)'
  return `host API ${version}: ${mark(capabilities.workspaceList, 'workspace.list')}, ${mark(
    capabilities.workspaceListId,
    'payload.workspaceListId'
  )}, ${mark(capabilities.sessionId, 'payload.sessionId')}, ${mark(
    capabilities.agentsListWorkspaceScope,
    'agents.list(workspaceId)'
  )}`
}
/** Covers the slowest path (`requestSignal`) so a hung pet cannot pile up requests. */
const REQUEST_TIMEOUT_MS = 1_500
/** A KuroCat that is not running must not be retried on every single event. */
const BACKOFF_BASE_MS = 500
const BACKOFF_MAX_MS = 30_000
/** How often the same failure may be logged, so a closed app does not fill the plugin log. */
const FAILURE_LOG_INTERVAL_MS = 30_000
/** Tool-level updates are chatter; the pet only needs a hint that the agent is busy. */
const TOOL_MIN_GAP_MS = 400
const MAX_TRACKED_SESSIONS = 200
/**
 * How long a chat turn counts as "still thinking" before it starts typing.
 *
 * Orca's tool hooks only fire for terminal agents, so a chat tab (pi / hermes) never reports a
 * tool name and would otherwise look like it is thinking for its entire turn — the pet would rest
 * its chin and never type. A real chat turn spends its first seconds thinking (prompt in, first
 * token out) and then types, which is exactly this long.
 */
export const CHAT_TYPING_GRACE_MS = 3_000
/**
 * A tool whose `agent.tool.after` never arrived (a crashed pane, an Orca restart) must not pin a
 * session to `working` forever. Ten minutes is far longer than any sane tool call and short
 * enough that a stuck session recovers on its own.
 */
export const TOOL_INFLIGHT_MAX_MS = 600_000
/** At most this many unanswered tool calls are remembered per session (parallel tool calls). */
const MAX_INFLIGHT_TOOLS = 8

/** A request deadline that does not hold the process open once the answer is in. */
function requestSignal(ms: number): AbortSignal {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  ;(timer as unknown as { unref?: () => void }).unref?.()
  return controller.signal
}

export type OrcaAgentState = 'working' | 'blocked' | 'waiting' | 'done'

export interface OrcaMainAgent {
  state?: OrcaAgentState
  outcome?: string
  stateStartedAt?: number
}

/** The `agent.status.changed` payload Orca dispatches, narrowed to what the bridge reads. */
export interface OrcaStatusPayload {
  workspaceId?: string | null
  workspaceListId?: string
  paneKey: string
  terminalId?: string
  title?: string
  state: OrcaAgentState
  receivedAt?: number
  mainAgent?: OrcaMainAgent
  sessionId?: string
}

export interface OrcaToolPayload {
  agent: string
  terminalId?: string
  workspaceId?: string | null
  tool: string
  callId?: string
}

/**
 * The body POSTed to KuroCat's `/agent/event`.
 *
 * KuroCat owns the semantics: it turns `state` + `outcome` into the pet's own statuses and
 * decides which key identifies the bubble, so this payload carries Orca's vocabulary
 * (`blocked`, `outcome: "failure"`) rather than a pre-chewed status.
 */
export interface KurocatEvent {
  adapter: 'orca'
  paneKey?: string
  terminalId?: string
  title?: string
  workspace?: string
  agent?: string
  /** `chat` for an Orca chat tab (pi / hermes), `terminal` for an agent in a terminal pane. */
  surface: 'chat' | 'terminal'
  /**
   * Orca's own states, plus `idle` for a session the bridge watched disappear: Orca dispatches
   * nothing when a pane closes, so its absence has to be reported here or the bubble outlives it.
   */
  state: OrcaAgentState | 'idle'
  outcome?: string
  /**
   * Orca's `mainAgent.state`, verbatim. The top-level `state` describes the pane, which includes
   * whatever its sub-agents are doing; when the two disagree KuroCat says a sub-agent has the
   * floor. Forwarded un-mapped so the pet owns that wording (`phaseHint`).
   */
  mainAgentState?: OrcaAgentState
  tool?: string
  /**
   * Present on `working` events only, and always decided here rather than by KuroCat: only the
   * bridge sees the order of tool hooks against the roughly once-a-second status events. Absent
   * on `idle`/`waiting`/`done`. KuroCat falls back to its own tool-name heuristic without it.
   */
  phase?: AgentPhase
  text?: string
  ts: number
}

/**
 * The half of `working` Orca itself does not distinguish: `thinking` is the chin-rest pose (no
 * typing hands), `working` is the typing animation. KuroCat picks its status from this when it is
 * present, so a chat turn that is really typing does not spend its whole life looking pensive.
 */
export type AgentPhase = 'thinking' | 'working'

export type SendOutcome = 'sent' | 'duplicate' | 'backoff' | 'throttled' | 'failed'

export interface BridgeTimers {
  now: () => number
  setTimeout: (handler: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

export interface KurocatBridgeOptions {
  endpoint: string
  log?: (message: string) => void
  fetch?: typeof fetch
  timers?: Partial<BridgeTimers>
  /** Called when a session's deadline runs out: the worker clears that bubble. */
  onExpire?: (key: string) => void
}

/**
 * `KUROCAT_URL` (a full URL) wins, then `KUROCAT_PORT`, then the documented default. Both are
 * read from the environment of the Orca host process, so the plugin never hard-codes the port
 * an owner moved.
 */
export function resolveEndpoint(env: Record<string, string | undefined> = {}): string {
  const explicit = env.KUROCAT_URL?.trim()
  if (explicit) {
    return /\/agent\/event$/.test(explicit) ? explicit : `${explicit.replace(/\/+$/, '')}/agent/event`
  }
  const rawPort = env.KUROCAT_PORT?.trim()
  const parsed = rawPort ? Number.parseInt(rawPort, 10) : Number.NaN
  const port = Number.isFinite(parsed) && parsed > 0 && parsed < 65_536 ? parsed : DEFAULT_PORT
  return `http://127.0.0.1:${port}/agent/event`
}

/** One bubble per agent: a terminal is keyed by its id, a chat tab by its pane key. */
export function sessionKeyOf(event: { terminalId?: string; paneKey?: string }): string {
  return event.terminalId?.trim() || event.paneKey?.trim() || ''
}

/**
 * Identity of one tool call, so `before` and `after` can be paired. Orca always sends a `callId`;
 * the tool name is the fallback for a host that does not, and a constant ultimate fallback keeps
 * an unpaired call from being silently dropped.
 */
export function toolCallIdOf(event: { callId?: string; tool?: string }): string {
  return event.callId?.trim() || `tool:${event.tool?.trim() || 'unknown'}`
}

/** A chat tab has no terminal: Orca keeps it in a structured session pane. */
export function surfaceOf(event: { terminalId?: string; paneKey?: string }): 'chat' | 'terminal' {
  return event.terminalId?.trim() ? 'terminal' : 'chat'
}

/**
 * A session the bridge watched disappear: Orca closed its pane, or its workspace was removed, and
 * Orca will never dispatch a final state for it. An empty `text` is deliberate — KuroCat drops a
 * bubble whose text is empty, which is exactly what a gone agent needs.
 */
export function buildClearEvent(target: {
  paneKey?: string
  terminalId?: string
  workspace?: string
  title?: string
}): KurocatEvent | null {
  const key = sessionKeyOf(target)
  if (!key) return null
  const event: KurocatEvent = {
    adapter: 'orca',
    paneKey: target.paneKey?.trim() || undefined,
    terminalId: target.terminalId?.trim() || undefined,
    surface: surfaceOf(target),
    state: 'idle',
    ts: Date.now(),
  }
  if (target.workspace?.trim()) event.workspace = target.workspace.trim()
  if (target.title?.trim()) event.title = target.title.trim()
  return event
}

/**
 * How long the pet may keep showing a session that has gone quiet.
 *
 * Mirrors KuroCat's own `orca_ttl_ms` so the bridge can retire a bubble itself instead of
 * leaving it to the pet window's `setTimeout`: WKWebView throttles timers down to about once a
 * minute while the pet is occluded or in the background, and a pill that outlives its agent is
 * worse than one that leaves early. Orca re-reports a live agent about once a second, so a
 * working session keeps pushing its own deadline out; only silence lets this run out.
 */
export function expiryTtlMs(payload: { state?: string; ttlMs?: number }): number {
  // A payload that names its own lifetime wins (KuroCat honours the same field), which is also
  // what lets the tests drive this in milliseconds instead of minutes.
  const explicit = payload.ttlMs
  if (typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0) {
    return Math.max(20, Math.min(300_000, explicit))
  }
  const state = String(payload.state ?? '').toLowerCase()
  // A state that needs a person must not quietly disappear: the pet pins it (no TTL), so this is
  // only a safety net for an agent that dies without Orca ever saying so.
  if (state === 'blocked' || state === 'waiting') return 1_800_000
  if (state === 'done') return 6_500
  if (state === 'error' || state === 'failed') return 8_500
  if (state === 'working') return 60_000
  return 1_000
}

export function buildStatusEvent(
  payload: OrcaStatusPayload,
  extra: { workspace?: string; agent?: string } = {},
): KurocatEvent | null {
  if (!payload.state) return null
  const key = sessionKeyOf(payload)
  if (!key) return null
  const event: KurocatEvent = {
    adapter: 'orca',
    paneKey: payload.paneKey || undefined,
    terminalId: payload.terminalId || undefined,
    surface: surfaceOf(payload),
    state: payload.state,
    ts: Math.max(1, Math.round(payload.receivedAt ?? Date.now())),
  }
  if (payload.title?.trim()) event.title = payload.title.trim()
  if (extra.workspace?.trim()) event.workspace = extra.workspace.trim()
  const agent = extra.agent?.trim()
  if (agent) event.agent = agent
  const outcome = payload.mainAgent?.outcome?.trim()
  if (outcome) event.outcome = outcome
  // A main agent waiting on its sub-agents must be distinguishable from a busy pane, and it is
  // part of the event's identity: the copy changes while the top-level state does not.
  //
  // The name `mainAgentState` is a cross-end contract: it goes on the wire flat (this line), and
  // KuroCat's `orca_main_agent_state` reads that exact top-level name beside the nested
  // `mainAgent.state` shape Orca's own host event uses. Do not rename it on one side alone — the
  // two ends were once tested only against themselves (this file's tests asserted the flat name,
  // the Rust tests asserted the nested shape), so the field was silently dropped for a whole
  // release. `scripts/test-orca-bridge-contract.mjs` now fails when either end renames it.
  if (payload.mainAgent?.state) event.mainAgentState = payload.mainAgent.state
  return event
}

/**
 * A tool call is only forwarded as a `working` hint, and only for an agent the bridge has
 * already seen working: otherwise a tool hook that fires while Orca is shutting a finished
 * pane would bring a finished bubble back to life.
 */
export function buildToolEvent(
  payload: OrcaToolPayload,
  kind: 'before' | 'after',
  extra: { state?: OrcaAgentState; title?: string; workspace?: string } = {},
): KurocatEvent | null {
  const key = sessionKeyOf(payload)
  if (!key) return null
  if (extra.state !== 'working') return null
  const event: KurocatEvent = {
    adapter: 'orca',
    terminalId: payload.terminalId,
    surface: 'terminal',
    state: 'working',
    tool: payload.tool?.trim() || undefined,
    ts: Date.now(),
  }
  if (extra.title?.trim()) event.title = extra.title.trim()
  if (extra.workspace?.trim()) event.workspace = extra.workspace.trim()
  if (payload.agent?.trim()) event.agent = payload.agent.trim()
  if (kind === 'before') event.text = payload.tool?.trim() ? `${payload.tool.trim()} 中…` : undefined
  return event
}

/**
 * Posts events to KuroCat and stays quiet while the pet is not running.
 *
 * Repeated identical events for a session are dropped (Orca re-reports `working` about once a
 * second), and a refused connection backs off exponentially instead of logging on every event.
 */
export class KurocatBridge {
  private endpoint: string
  private readonly log: (message: string) => void
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  /** sessionKey -> signature of the last event KuroCat accepted. */
  private readonly lastSent = new Map<string, string>()
  /** sessionKey -> last accepted Orca state, so tool hooks know whether work is in flight. */
  private readonly lastState = new Map<string, OrcaAgentState | 'idle'>()
  /** sessionKey -> title / workspace / agent, so tool events can reuse the status event's. */
  private readonly remembered = new Map<string, { title?: string; workspace?: string; agent?: string }>()
  private readonly lastToolAt = new Map<string, number>()
  /** sessionKey -> callId -> start time of a tool call that is still running (no `after` yet). */
  private readonly inflightTools = new Map<string, Map<string, number>>()
  /** sessionKey -> when it rose into `working` from some other state, for the chat typing grace. */
  private readonly workingSince = new Map<string, number>()
  private readonly setTimeoutImpl: BridgeTimers['setTimeout']
  private readonly clearTimeoutImpl: BridgeTimers['clearTimeout']
  private readonly onExpire: ((key: string) => void) | undefined
  /** sessionKey -> pending deadline, so a new report retires the old one. */
  private readonly expiries = new Map<string, unknown>()
  private nextAttemptAt = 0
  private failures = 0
  private lastFailureLogAt = 0
  private lastFailureMessage = ''
  private delivered = 0

  constructor(options: KurocatBridgeOptions) {
    this.endpoint = options.endpoint
    this.log = options.log ?? (() => {})
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init))
    this.now = options.timers?.now ?? (() => Date.now())
    this.setTimeoutImpl =
      options.timers?.setTimeout ?? ((handler, ms) => globalThis.setTimeout(handler, ms))
    this.clearTimeoutImpl = options.timers?.clearTimeout ?? ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>))
    this.onExpire = options.onExpire
  }

  /** What KuroCat has already accepted about a session. */
  public stateOf(key: string): OrcaAgentState | undefined {
    const state = this.lastState.get(key)
    return state === 'idle' ? undefined : state
  }

  public detailOf(key: string): { title?: string; workspace?: string; agent?: string } {
    return this.remembered.get(key) ?? {}
  }

  /**
   * Records tool calls so a status event knows whether work is actually in flight.
   *
   * Orca re-reports `working` about once a second with no tool name; without this the bridge could
   * not tell "a long command is still running" from "the model is thinking" and a `sleep 20`
   * would flicker back to the chin-rest pose.
   */
  public noteToolStart(key: string, callId: string, now: number = this.now()): void {
    if (!key) return
    const calls = this.inflightTools.get(key) ?? new Map<string, number>()
    calls.set(callId, now)
    // Parallel tool calls are normal; more than a handful unanswered means `after` is not coming.
    while (calls.size > MAX_INFLIGHT_TOOLS) {
      const oldest = calls.keys().next().value as string | undefined
      if (oldest === undefined) break
      calls.delete(oldest)
    }
    this.inflightTools.set(key, calls)
  }

  public noteToolEnd(key: string, callId: string): void {
    const calls = this.inflightTools.get(key)
    if (!calls) return
    calls.delete(callId)
    if (calls.size === 0) this.inflightTools.delete(key)
  }

  /** Is a tool call still running for this session? Expired calls are forgotten, not trusted. */
  private runningTool(key: string, now: number): boolean {
    const calls = this.inflightTools.get(key)
    if (!calls) return false
    for (const [callId, startedAt] of [...calls]) {
      if (now - startedAt > TOOL_INFLIGHT_MAX_MS) calls.delete(callId)
    }
    if (calls.size === 0) {
      this.inflightTools.delete(key)
      return false
    }
    return true
  }

  /**
   * `thinking` or `working` for a `working` event, or `undefined` for a state that is neither.
   *
   * 1. A tool call is in flight -> `working`, whatever the surface: something is really executing.
   * 2. A terminal agent with no tool in flight -> `thinking`: it is between tool calls, and Orca
   *    only fires tool hooks for terminal panes, so the absence of a tool is real information.
   * 3. A chat tab has no tool hooks at all, so it types once it has been working long enough that
   *    the prompt is followed by output; before that it is still thinking.
   */
  public phaseOf(key: string, event: KurocatEvent, now: number = this.now()): AgentPhase | undefined {
    if (event.state !== 'working' || !key) return undefined
    if (this.runningTool(key, now)) return 'working'
    if (event.surface === 'terminal') return 'thinking'
    const since = this.workingSince.get(key)
    if (since === undefined) return 'thinking'
    return now - since < CHAT_TYPING_GRACE_MS ? 'thinking' : 'working'
  }

  public get sentCount(): number {
    return this.delivered
  }

  public get endpointUrl(): string {
    return this.endpoint
  }

  /**
   * Starts (or restarts) the clock on one session's bubble.
   *
   * Orca re-reports a live agent about once a second, so every report pushes the deadline out;
   * only silence lets it run out, and then `onExpire` takes the pill down. Doing this here rather
   * than in the pet window matters: WKWebView throttles timers to roughly once a minute while
   * the pet is occluded, which would leave a pill hanging over a cat whose agent is long gone.
   */
  public scheduleExpiry(key: string, ttlMs: number): void {
    if (!this.onExpire) return
    this.cancelExpiry(key)
    const handle = this.setTimeoutImpl(() => {
      this.expiries.delete(key)
      this.onExpire?.(key)
    }, Math.max(20, ttlMs))
    ;(handle as { unref?: () => void } | undefined)?.unref?.()
    this.expiries.set(key, handle)
  }

  public cancelExpiry(key: string): void {
    const handle = this.expiries.get(key)
    if (handle === undefined) return
    this.expiries.delete(key)
    this.clearTimeoutImpl(handle)
  }

  private cancelAllExpiries(): void {
    for (const key of [...this.expiries.keys()]) this.cancelExpiry(key)
  }

  /**
   * Points the bridge at another KuroCat, the way `KUROCAT_URL` does at startup. Used by the
   * `setEndpoint` request so the port can be changed on a running Orca without restarting it.
   */
  public retarget(endpoint: string): void {
    this.endpoint = endpoint
    // Everything known about the old peer is irrelevant to the new one.
    this.cancelAllExpiries()
    this.lastSent.clear()
    this.nextAttemptAt = 0
    this.failures = 0
    this.lastFailureMessage = ''
  }

  private signatureOf(event: KurocatEvent): string {
    // `title` counts: Orca renames a terminal pane to the prompt it is on, and the bubble shows
    // that title, so a rename is information even when the state stays `working`.
    // `phase` counts: it is the one thing that changes while the state does not, and it is what
    // turns a chat turn from chin-resting into typing (see `phaseOf`).
    return [
      event.state,
      event.outcome ?? '',
      event.mainAgentState ?? '',
      event.tool ?? '',
      event.phase ?? '',
      event.text ?? '',
      event.title ?? ''
    ].join('|')
  }

  private remember(key: string, event: KurocatEvent): void {
    const previousState = this.lastState.get(key)
    this.lastState.set(key, event.state)
    // The chat typing grace starts when the session rises into `working`; any other state clears it
    // so the next turn waits again instead of typing from its first second.
    if (event.state === 'working') {
      if (previousState !== 'working') this.workingSince.set(key, this.now())
    } else {
      this.workingSince.delete(key)
    }
    const previous = this.remembered.get(key) ?? {}
    this.remembered.set(key, {
      title: event.title ?? previous.title,
      workspace: event.workspace ?? previous.workspace,
      agent: event.agent ?? previous.agent,
    })
    while (this.remembered.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.remembered.keys().next().value as string | undefined
      if (!oldest || oldest === key) break
      this.remembered.delete(oldest)
      this.lastState.delete(oldest)
      this.lastSent.delete(oldest)
      this.lastToolAt.delete(oldest)
      this.inflightTools.delete(oldest)
      this.workingSince.delete(oldest)
    }
  }

  private failure(message: string): void {
    this.failures += 1
    const backoff = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(this.failures - 1, 10))
    this.nextAttemptAt = this.now() + backoff
    const now = this.now()
    const changed = message !== this.lastFailureMessage
    if (changed || now - this.lastFailureLogAt >= FAILURE_LOG_INTERVAL_MS) {
      this.lastFailureLogAt = now
      this.lastFailureMessage = message
      this.log(`KuroCat unreachable at ${this.endpoint} (${message}); retrying quietly in ${backoff} ms`)
    }
  }

  private recovered(): void {
    if (this.failures > 0) this.log(`KuroCat reachable again at ${this.endpoint}`)
    this.failures = 0
    this.nextAttemptAt = 0
    this.lastFailureMessage = ''
  }

  public async send(event: KurocatEvent): Promise<SendOutcome> {
    const key = sessionKeyOf(event)
    if (!key) return 'failed'
    // Decide the phase here, synchronously, before the state is remembered: the answer depends on
    // the state this event is leaving, and on tool hooks that may land between two status events.
    const phase = this.phaseOf(key, event)
    if (phase) event.phase = phase
    else delete event.phase
    const signature = this.signatureOf(event)
    if (this.lastSent.get(key) === signature) return 'duplicate'
    if (event.tool) {
      const lastToolAt = this.lastToolAt.get(key) ?? 0
      if (this.now() - lastToolAt < TOOL_MIN_GAP_MS) return 'throttled'
    }
    if (this.now() < this.nextAttemptAt) return 'backoff'

    // Claim the signature before awaiting. Two identical events can arrive together (Orca emits
    // the same state from more than one producer), and both would otherwise pass the check above
    // and post twice. A failed send puts the claim back so the next event retries.
    const previous = this.lastSent.get(key)
    this.lastSent.set(key, signature)

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: requestSignal(REQUEST_TIMEOUT_MS)
      })
      if (!response.ok) {
        this.restoreClaim(key, previous)
        this.failure(`HTTP ${response.status}`)
        return 'failed'
      }
      this.recovered()
      this.lastSent.set(key, signature)
      if (event.tool) this.lastToolAt.set(key, this.now())
      this.delivered += 1
      this.remember(key, event)
      // Worth one line: it is how an owner sees which KuroCat build answered, and whether the
      // pet actually accepted the event (a building without the Orca adapter says `false`).
      const body = typeof response.text === 'function' ? await response.text().catch(() => '') : ''
      const label = event.title || `${event.surface} ${key.slice(-12)}`
      // The phase is in the line because it is the half of `working` the pet acts out, and the only
      // part a reader can confirm from outside the app.
      const detail = event.phase ? `${event.state}/${event.phase}` : event.state
      if (/"dispatched"\s*:\s*false/.test(body)) {
        this.log(`KuroCat ignored ${detail} for ${label}: ${body.slice(0, 160)}`)
      } else {
        this.log(`KuroCat took ${detail} for ${label}`)
      }
      return 'sent'
    } catch (error) {
      this.restoreClaim(key, previous)
      this.failure(error instanceof Error ? error.message : String(error))
      return 'failed'
    }
  }

  /** Undo the optimistic dedupe claim taken before a request that did not land. */
  private restoreClaim(key: string, previous: string | undefined): void {
    if (previous === undefined) this.lastSent.delete(key)
    else this.lastSent.set(key, previous)
  }
}
