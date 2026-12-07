/**
 * KuroCat side of the Orca bridge.
 *
 * Kept free of Orca imports so `src/kurocat.test.ts` can mount it with a fake `fetch`:
 * `worker.ts` does the Orca wiring, this module decides what goes on the wire and how a
 * stopped KuroCat is tolerated.
 */

/** Where KuroCat listens unless something overrides it. */
export const DEFAULT_PORT = 27420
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
  tool?: string
  text?: string
  ts: number
}

export type SendOutcome = 'sent' | 'duplicate' | 'backoff' | 'throttled' | 'failed'

export interface BridgeTimers {
  now: () => number
}

export interface KurocatBridgeOptions {
  endpoint: string
  log?: (message: string) => void
  fetch?: typeof fetch
  timers?: Partial<BridgeTimers>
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
  }

  /** What KuroCat has already accepted about a session. */
  public stateOf(key: string): OrcaAgentState | undefined {
    const state = this.lastState.get(key)
    return state === 'idle' ? undefined : state
  }

  public detailOf(key: string): { title?: string; workspace?: string; agent?: string } {
    return this.remembered.get(key) ?? {}
  }

  public get sentCount(): number {
    return this.delivered
  }

  public get endpointUrl(): string {
    return this.endpoint
  }

  /**
   * Points the bridge at another KuroCat, the way `KUROCAT_URL` does at startup. Used by the
   * `setEndpoint` request so the port can be changed on a running Orca without restarting it.
   */
  public retarget(endpoint: string): void {
    this.endpoint = endpoint
    // Everything known about the old peer is irrelevant to the new one.
    this.lastSent.clear()
    this.nextAttemptAt = 0
    this.failures = 0
    this.lastFailureMessage = ''
  }

  private signatureOf(event: KurocatEvent): string {
    // `title` counts: Orca renames a terminal pane to the prompt it is on, and the bubble shows
    // that title, so a rename is information even when the state stays `working`.
    return [event.state, event.outcome ?? '', event.tool ?? '', event.text ?? '', event.title ?? ''].join('|')
  }

  private remember(key: string, event: KurocatEvent): void {
    this.lastState.set(key, event.state)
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
      if (/"dispatched"\s*:\s*false/.test(body)) {
        this.log(`KuroCat ignored ${event.state} for ${label}: ${body.slice(0, 160)}`)
      } else {
        this.log(`KuroCat took ${event.state} for ${label}`)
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
