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
export const BRIDGE_VERSION = '0.2.9'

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

/**
 * How long the bridge keeps a bubble up after the last thing Orca said about it.
 *
 * These are **not** a copy of the pet's own lifetimes, they are the third of three numbers, and the
 * relationship is worth spelling out because a bug report about "the bubble hangs" or "the bubble
 * vanished" lands on a different one each time:
 *
 * 1. **The pet pins `waiting`/`blocked`** (KuroCat 5.x `isPinnedStatus` -> `MAX_TIMER_MS`, ~24 days):
 *    a permission prompt nobody saw is the one bubble that mattered, so it stays until something
 *    replaces it. Effective lifetime: **no timeout at all**.
 * 2. **KuroCat's `orca_ttl_ms`** (`src-tauri/src/orca.rs`) is what the pet arms for every other
 *    status: `working`/`thinking` 60 s, `waiting` 180 s, `done` 6.5 s, `error` 8.5 s. For `waiting`
 *    that number is dead code in practice (rule 1 pins it), which is why it is 180 s and not ∞.
 * 3. **These** are the bridge's own deadlines. They exist because a `WKWebView` throttles timers to
 *    about once a minute while the pet is occluded, and because Orca never says anything when a
 *    pane dies: if nobody speaks for a session again, the bridge posts the same `idle` clear a
 *    closed pane gets. `working` matches the pet (60 s) so the two do not fight; the pinned state
 *    gets 30 min, which is purely a safety net for an agent that died without Orca noticing — it is
 *    **not** the mirror of any pet value, and it must stay much longer than 180 s so a person who
 *    walks away for a coffee still finds the question on screen.
 *
 * The pinned deadline is also what bounds the pinned renewal (item 46): a `waiting`/`blocked`
 * bubble is repeated every `RENEW_INTERVAL_MS` while the producer keeps re-reporting, and the
 * renewal re-arms **this** deadline rather than extending it — always to
 * `last real report + PINNED_SAFETY_TTL_MS` — so "a genuinely long wait stays on screen" and
 * "an agent that went away is gone within half an hour" are the same rule, not two.
 */
export const WORKING_TTL_MS = 60_000
export const PINNED_SAFETY_TTL_MS = 1_800_000
export const DONE_TTL_MS = 6_500
export const ERROR_TTL_MS = 8_500
export const IDLE_TTL_MS = 1_000

/**
 * How often a session that is still in the same state re-posts its own unchanged event.
 *
 * The de-duplication below exists because Orca re-reports the same state about once a second, but
 * it also means the pet is never told "still working" — and the pet's `working` TTL is 60 s, so a
 * tool that runs longer than that (`cargo build`, `sleep 120`) used to make the bubble disappear
 * and stay gone until the state changed. One repeat per half TTL re-arms it without turning into a
 * per-second stream; the pet keys bubbles by session, so the repeat refreshes the pill on screen
 * instead of adding one. See `KurocatBridge.armRenewal`.
 */
export const RENEW_INTERVAL_MS = 30_000

/** A request deadline that does not hold the process open once the answer is in. */
function requestSignal(ms: number): AbortSignal {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  ;(timer as unknown as { unref?: () => void }).unref?.()
  return controller.signal
}

export type OrcaAgentState = 'working' | 'blocked' | 'waiting' | 'done'

/**
 * Is this a state a person has to act on?
 *
 * The same two states KuroCat pins on screen (`bubblePolicy.isPinnedStatus`), so the pet will not
 * expire that pill by itself: it stays until something replaces it. The bridge uses this to know
 * whether a pill currently on screen is one it must actively take down (see the skip path in
 * `worker.ts`), and it is where the longer `PINNED_SAFETY_TTL_MS` comes from.
 */
export function isPinnedState(state?: string | null): boolean {
  const s = String(state ?? '').toLowerCase()
  return s === 'blocked' || s === 'waiting'
}

/**
 * States whose bubble the bridge itself repeats so it cannot fall out from under a live agent.
 *
 * `working` is here because the pet's own `working` TTL is 60 s and a long tool would lose the
 * bubble (P2-2). The two pinned states are here for a slower version of the same reason: the pet
 * pins them for `PINNED_TTL_MS` (30 min) and — because de-duplication means the pet hears a state
 * **once** — a genuinely waiting agent's question came down after 30 minutes of nobody touching
 * it. The owner's rule is the obvious one: if the producer keeps saying `waiting`, the pill stays.
 * See `KurocatBridge.armRenewal` for how the repeat stays bounded by the producer's own reports.
 */
export function isRenewableState(state?: string | null): boolean {
  return String(state ?? '').toLowerCase() === 'working' || isPinnedState(state)
}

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
  /** Which agent runs in the pane (`claude`, `codex`, …). Read for nothing but logs: not forwarded. */
  agent: string
  terminalId?: string
  workspaceId?: string | null
  tool: string
  input?: unknown
  callId?: string
}

const TOOL_DETAIL_MAX_CHARS = 200

function redactToolSecrets(raw: string): string {
  return raw
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer ***')
    .replace(/\b(password|passwd|token|api[_-]?key|secret)\s*([:=])\s*([^\s,'"&;]+)/gi, '$1$2***')
}

function cleanInlineText(raw: string, maxChars: number): string | undefined {
  const collapsed = redactToolSecrets(raw.replace(/[\r\n\t]+/g, ' ')).replace(/\s+/g, ' ').trim()
  if (!collapsed) return undefined
  if (collapsed.length <= maxChars) return collapsed
  return `${collapsed.slice(0, maxChars - 1)}…`
}

/**
 * Turns `agent.tool.before`'s `input` into one concise, secret-redacted preview line so a blocked
 * approval bubble can show the actual command or file path awaiting confirmation.
 */
export function summarizeToolInput(tool: string | undefined, input: unknown): string | undefined {
  const toolName = (tool ?? '').trim()
  let core: string | undefined
  if (typeof input === 'string') {
    core = cleanInlineText(input, TOOL_DETAIL_MAX_CHARS)
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>
    const preferredKeys = [
      'command',
      'cmd',
      'CommandLine',
      'file_path',
      'filePath',
      'path',
      'Path',
      'url',
      'pattern',
      'query',
      'prompt',
      'description',
    ]
    for (const key of preferredKeys) {
      const val = obj[key]
      if (typeof val === 'string' && val.trim()) {
        core = cleanInlineText(val, TOOL_DETAIL_MAX_CHARS)
        if (core) break
      }
    }
    if (!core) {
      const parts: string[] = []
      for (const [k, v] of Object.entries(obj)) {
        if (parts.length >= 3) break
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          const text = String(v).trim()
          if (!text) continue
          parts.push(`${k}=${text.slice(0, 48)}`)
        }
      }
      if (parts.length > 0) core = cleanInlineText(parts.join(' '), TOOL_DETAIL_MAX_CHARS)
    }
  }
  if (!core) return undefined
  if (toolName && !core.toLowerCase().startsWith(`${toolName.toLowerCase()}:`)) {
    return cleanInlineText(`${toolName}: ${core}`, TOOL_DETAIL_MAX_CHARS)
  }
  return core
}

/**
 * One event about one agent, as the bridge handles it internally.
 *
 * KuroCat owns the semantics: it turns `state` + `outcome` into the pet's own statuses and
 * decides which key identifies the bubble, so this payload carries Orca's vocabulary
 * (`blocked`, `outcome: "failure"`) rather than a pre-chewed status.
 *
 * Not all of it goes on the wire: `title` and `surface` are bookkeeping the bridge needs (the log
 * lines and the dedupe signature, and `phaseOf` respectively), and `wirePayloadOf` is the one place
 * that decides what KuroCat actually sees. A field the pet's adapter does not read has no business
 * leaving the process (2026-12-10 audit, P2-7).
 */
export interface KurocatEvent {
  adapter: 'orca'
  paneKey?: string
  terminalId?: string
  /**
   * Local only. Orca renames a terminal pane to the prompt it is on, so this is the one thing that
   * changes while the state does not — hence its place in `signatureOf` and in the log line. Not
   * forwarded: KuroCat's adapter reads no title (its bubble text is composed from `text`/`tool`).
   */
  title?: string
  workspace?: string
  /** Raw `<repoId>::<path>` used only when no display name resolved. */
  workspaceId?: string
  /** `chat` for an Orca chat tab (pi / hermes), `terminal` for an agent in a terminal pane. Local only. */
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
   * Concise command/file summary captured from `agent.tool.before` while a terminal agent is
   * blocked/waiting for approval, so KuroCat can show what needs confirmation right on hover.
   */
  detail?: string
  /**
   * Present on `working` events only, and always decided here rather than by KuroCat: only the
   * bridge sees the order of tool hooks against the roughly once-a-second status events. Absent
   * on `idle`/`waiting`/`done`. KuroCat falls back to its own tool-name heuristic without it.
   */
  phase?: AgentPhase
  text?: string
  ts: number
}

/** What one event looks like as bytes on the loopback: only what KuroCat's adapter reads. */
export type KurocatWireEvent = Omit<KurocatEvent, 'title' | 'surface'>

/**
 * The event as it goes on the wire.
 *
 * An allow-list, not `{...event, title: undefined}`: a new internal field must be added here on
 * purpose before it can leave the process. `src-tauri/src/orca.rs` reads exactly these: `state`,
 * `mainAgentState`, `outcome`, `tool`, `text`, `phase`, `paneKey`/`terminalId`, `workspace`,
 * `workspaceId`, `ts` (plus `adapter` as the marker). `title`, `agent` and `surface` used to be
 * sent and read by nobody.
 */
export function wirePayloadOf(event: KurocatEvent): KurocatWireEvent {
  // Field order is fixed here so the bytes are stable: a test on either side can pin them.
  return {
    adapter: event.adapter,
    state: event.state,
    ...(event.paneKey ? { paneKey: event.paneKey } : {}),
    ...(event.terminalId ? { terminalId: event.terminalId } : {}),
    ...(event.workspace ? { workspace: event.workspace } : {}),
    ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
    ...(event.outcome ? { outcome: event.outcome } : {}),
    ...(event.mainAgentState ? { mainAgentState: event.mainAgentState } : {}),
    ...(event.tool ? { tool: event.tool } : {}),
    ...(event.detail ? { detail: event.detail } : {}),
    ...(event.phase ? { phase: event.phase } : {}),
    ...(event.text ? { text: event.text } : {}),
    ts: event.ts
  }
}

/**
 * The half of `working` Orca itself does not distinguish: `thinking` is the chin-rest pose (no
 * typing hands), `working` is the typing animation. KuroCat picks its status from this when it is
 * present, so a chat turn that is really typing does not spend its whole life looking pensive.
 */
export type AgentPhase = 'thinking' | 'working'

export type SendOutcome = 'sent' | 'renewed' | 'duplicate' | 'backoff' | 'throttled' | 'failed'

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
  workspaceId?: string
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
  else if (target.workspaceId?.trim()) event.workspaceId = target.workspaceId.trim()
  if (target.title?.trim()) event.title = target.title.trim()
  return event
}

/**
 * How long the pet may keep showing a session that has gone quiet.
 *
 * The bridge retires a bubble itself instead of leaving it to the pet window's `setTimeout`, because
 * WKWebView throttles timers down to about once a minute while the pet is occluded, and a pill that
 * outlives its agent is worse than one that leaves early. Orca re-reports a live agent about once a
 * second, so a working session keeps pushing its own deadline out; only silence lets this run out.
 * The three-way relationship between this, `orca_ttl_ms` and the pet's pinning is documented on
 * `PINNED_SAFETY_TTL_MS`.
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
  if (isPinnedState(state)) return PINNED_SAFETY_TTL_MS
  if (state === 'done') return DONE_TTL_MS
  // `error`/`failed` never come from `agent.status.changed` (the host type has four states, see
  // `OrcaAgentState`); they are kept only for a hand-written `curl` payload, which KuroCat's
  // `orca_state_to_status` still accepts. Do not treat them as live states anywhere else.
  if (state === 'error' || state === 'failed') return ERROR_TTL_MS
  if (state === 'working') return WORKING_TTL_MS
  return IDLE_TTL_MS
}

export function buildStatusEvent(
  payload: OrcaStatusPayload,
  extra: { workspace?: string } = {},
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
  else if (payload.workspaceId?.trim()) event.workspaceId = payload.workspaceId.trim()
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
  extra: { state?: OrcaAgentState; title?: string; workspace?: string; workspaceId?: string } = {},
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
  else if (extra.workspaceId?.trim()) event.workspaceId = extra.workspaceId.trim()
  if (kind === 'before') event.text = payload.tool?.trim() ? `${payload.tool.trim()} 中…` : undefined
  return event
}

/** Spinner frames are not title edits; the raw title stays on the event for logs and the clipboard. */
export function normalizePaneTitle(title: string | undefined): string {
  return (title ?? '').trim().replace(/^[\u2800-\u28ff]+/u, '').trimStart()
}

/**
 * Posts events to KuroCat and stays quiet while the pet is not running.
 *
 * Repeated identical events for a session are dropped (Orca re-reports `working` about once a
 * second), and a refused connection backs off exponentially instead of logging on every event. A
 * state that outlives the pet's own TTL — a long `working` tool, or a `waiting`/`blocked` question
 * nobody answers — is repeated once per `RENEW_INTERVAL_MS` so the bubble does not vanish
 * underneath a live agent (see `armRenewal`).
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
  /** sessionKey -> title / workspace, so tool events and log lines can reuse the status event's. */
  private readonly remembered = new Map<string, { title?: string; workspace?: string; workspaceId?: string }>()
  private readonly lastToolAt = new Map<string, number>()
  /** sessionKey -> callId -> start time of a tool call that is still running (no `after` yet). */
  private readonly inflightTools = new Map<string, Map<string, number>>()
  /** sessionKey -> callId -> latest pending tool + summarized input for approval previews. */
  private readonly inflightToolDetails = new Map<string, Map<string, { tool?: string; detail: string }>>()
  /**
   * Sessions this host has ever fired a tool hook for.
   *
   * That is not the same as "a terminal": Orca hooks terminal agents only where it can see the
   * agent's process, and an agent on an SSH or WSL host is not hooked yet (`orca-host` typings:
   * "Agents on SSH or WSL hosts are not hooked yet"). So the absence of a tool hook is only
   * evidence for a session that has produced one before (see `phaseOf`).
   */
  private readonly toolHooksSeen = new Set<string>()
  /** sessionKey -> when it rose into `working` from some other state, for the chat typing grace. */
  private readonly workingSince = new Map<string, number>()
  private readonly setTimeoutImpl: BridgeTimers['setTimeout']
  private readonly clearTimeoutImpl: BridgeTimers['clearTimeout']
  private readonly onExpire: ((key: string) => void) | undefined
  /** sessionKey -> pending deadline, so a new report retires the old one. */
  private readonly expiries = new Map<string, unknown>()
  /** sessionKey -> pending same-signature renewal, for a state that is still standing. */
  private readonly renewals = new Map<string, unknown>()
  /**
   * sessionKey -> when the producer last reported this session *for real* (a non-renewal send).
   *
   * A pinned renewal needs to know whether the agent is still saying `waiting`, or whether the
   * bridge is only hearing its own echo: this map is that answer, and nothing else writes to it.
   */
  private readonly lastReportAt = new Map<string, number>()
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

  public detailOf(key: string): { title?: string; workspace?: string; workspaceId?: string } {
    return this.remembered.get(key) ?? {}
  }

  /**
   * Records tool calls so a status event knows whether work is actually in flight.
   *
   * Orca re-reports `working` about once a second with no tool name; without this the bridge could
   * not tell "a long command is still running" from "the model is thinking" and a `sleep 20`
   * would flicker back to the chin-rest pose.
   */
  public noteToolStart(
    key: string,
    callId: string,
    now: number = this.now(),
    tool?: string,
    input?: unknown,
  ): void {
    if (!key) return
    this.toolHooksSeen.add(key)
    const calls = this.inflightTools.get(key) ?? new Map<string, number>()
    calls.set(callId, now)
    // Parallel tool calls are normal; more than a handful unanswered means `after` is not coming.
    while (calls.size > MAX_INFLIGHT_TOOLS) {
      const oldest = calls.keys().next().value as string | undefined
      if (oldest === undefined) break
      calls.delete(oldest)
      this.inflightToolDetails.get(key)?.delete(oldest)
    }
    this.inflightTools.set(key, calls)
    const summary = summarizeToolInput(tool, input)
    if (summary) {
      const details = this.inflightToolDetails.get(key) ?? new Map<string, { tool?: string; detail: string }>()
      details.set(callId, { tool: tool?.trim() || undefined, detail: summary })
      while (details.size > MAX_INFLIGHT_TOOLS) {
        const oldest = details.keys().next().value as string | undefined
        if (oldest === undefined) break
        details.delete(oldest)
      }
      this.inflightToolDetails.set(key, details)
    }
  }

  public noteToolEnd(key: string, callId: string): void {
    const calls = this.inflightTools.get(key)
    if (calls) {
      calls.delete(callId)
      if (calls.size === 0) this.inflightTools.delete(key)
    }
    const details = this.inflightToolDetails.get(key)
    if (details) {
      details.delete(callId)
      if (details.size === 0) this.inflightToolDetails.delete(key)
    }
  }

  public pendingToolDetailOf(key: string): { tool?: string; detail: string } | undefined {
    const details = this.inflightToolDetails.get(key)
    if (!details || details.size === 0) return undefined
    let latest: { tool?: string; detail: string } | undefined
    for (const entry of details.values()) latest = entry
    return latest
  }

  /**
   * Forgets everything about a session the bridge is not showing.
   *
   * The worker calls this for a session whose status events are filtered out by scope: Orca keeps
   * firing tool hooks for a background agent, `noteToolStart` runs before the scope decision (it has
   * to — the phase of the event being built depends on it), and without this the per-session tool
   * map would grow for sessions that never produce a bubble (2026-12-10 audit, P2-5). Only the
   * tool bookkeeping goes; `lastState`/`remembered` are what a tracked session's own deadline and
   * clear event still need.
   */
  public forgetSession(key: string): void {
    if (!key) return
    this.inflightTools.delete(key)
    this.inflightToolDetails.delete(key)
    this.toolHooksSeen.delete(key)
    this.workingSince.delete(key)
    this.lastToolAt.delete(key)
  }

  /** How many tool calls are on record for a session. Diagnostics; the residue test reads it. */
  public inflightToolCount(key: string): number {
    return this.inflightTools.get(key)?.size ?? 0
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
   * 2. A terminal agent that **has produced a tool hook before** and has none in flight ->
   *    `thinking`: it is between tool calls, and Orca really does fire hooks for that agent, so the
   *    absence of a tool is information.
   * 3. Any other session — a chat tab, or a terminal Orca never hooked — types once it has been
   *    working long enough for output to appear, and is still thinking before that.
   *
   * Rule 3 for a terminal is the SSH/WSL case: Orca hooks terminal agents only where it can see the
   * agent's process ("Agents on SSH or WSL hosts are not hooked yet", `orca-host` typings), so a
   * remote agent produces no `agent.tool.*` at all. Treating that silence as "between tool calls"
   * kept the cat chin-resting for the whole turn — it never typed (2026-12-10 audit, P2-6). The
   * bridge cannot ask a host whether an agent is hookable, so it uses the evidence it has: a session
   * that never produced a hook, whatever the reason, gets the lenient rule (typing), and one hook is
   * enough to trust the strict one from then on. A remote agent may therefore look like it is typing
   * while it thinks for the first three seconds, which is the failure the pet can live with.
   */
  public phaseOf(key: string, event: KurocatEvent, now: number = this.now()): AgentPhase | undefined {
    if (event.state !== 'working' || !key) return undefined
    if (this.runningTool(key, now)) return 'working'
    if (event.surface === 'terminal' && this.toolHooksSeen.has(key)) return 'thinking'
    const since = this.workingSince.get(key)
    if (since === undefined) return 'thinking'
    return now - since < CHAT_TYPING_GRACE_MS ? 'thinking' : 'working'
  }

  /**
   * How many posts KuroCat accepted, renewals included.
   *
   * Test-only by design (the worker logs what it needs): it is not a metric anyone reads at runtime,
   * and it is here because "sent twice" vs "sent once" is the kind of thing a test should be able to
   * ask without reaching into the maps.
   */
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
   * Keeps a live state alive on the pet side by repeating the exact event it already accepted.
   *
   * De-duplication means the pet is never told "still working" or "still waiting": it hears the
   * state once and then only Orca's own repeats, which the bridge drops. That was invisible for a
   * long `working` state until the pet's 60 s TTL took the bubble down mid-tool (2026-12-10 audit,
   * P2-2), and it was the same trap one order of magnitude later for a pinned state: the pet pins
   * `waiting`/`blocked` for `PINNED_TTL_MS` (30 min), nobody re-armed it, and a permission prompt
   * that was genuinely still waiting came down after half an hour (item 46). One repeat per
   * `RENEW_INTERVAL_MS` re-arms the pet's timer, and because the pet keys bubbles by session the
   * repeat refreshes the pill on screen instead of adding one (`bubblePolicy` has no "new" concept:
   * same session, same pill).
   *
   * The two halves of the state machine are deliberately *not* the same:
   *
   * - `working` renews and **never touches `expiries`**: its deadline (60 s) is the one thing that
   *   retires a session that went silent, and a renewal that pushed it out would keep a dead
   *   agent's bubble alive forever (P2-2's standing rule, kept here).
   * - A pinned state renews **and re-arms the deadline**, because otherwise the bridge would clear
   *   its own pin 30 minutes in while the producer was still saying `waiting` — the exact complaint
   *   being fixed. The re-arm is not "now + 30 min", though: it is anchored to the **last real
   *   report** (`lastReportAt`), so the deadline is always `lastReportAt + PINNED_SAFETY_TTL_MS`.
   *   Re-arming it to "now + 30 minutes" would let the bridge's own repeats walk the deadline out
   *   forever, which is the one thing that must not happen.
   *
   * Which is also the safety rule: a renewal may only continue while the producer is still speaking.
   * A pinned state whose last real report is older than its safety TTL stops renewing and is retired
   * by its own deadline — so an agent that died, a bridge that was killed and a plugin that was
   * unloaded all end the same way, inside 30 minutes, with no invented traffic.
   *
   * The repeat is deliberately not logged: it happens every 30 s per active agent and carries no
   * new information.
   */
  private armRenewal(key: string, event: KurocatEvent, signature: string): void {
    this.cancelRenewal(key)
    if (!isRenewableState(event.state)) return
    const pinned = isPinnedState(event.state)
    const ttlMs = pinned ? expiryTtlMs({ state: event.state }) : 0
    const handle = this.setTimeoutImpl(() => {
      this.renewals.delete(key)
      // Only the exact event that is still standing may be repeated: if the state moved on (a
      // `done` that could not be sent, a cleared session, a phase flip), the next real report owns
      // the bubble and this renewal is stale.
      if (this.lastState.get(key) !== event.state) return
      if (this.lastSent.get(key) !== signature) return
      if (pinned) {
        // The producer's silence is measured from its last real report, never from the last renewal:
        // an unchained renewal cannot keep a state alive that nobody is still announcing.
        const silence = this.now() - (this.lastReportAt.get(key) ?? 0)
        if (silence >= ttlMs) return
        // Same absolute deadline a real report would have set: `lastReportAt + ttlMs`.
        this.scheduleExpiry(key, ttlMs - silence)
      }
      void this.send({ ...event, ts: this.now() }, { renewal: true })
    }, Math.max(20, RENEW_INTERVAL_MS))
    ;(handle as { unref?: () => void } | undefined)?.unref?.()
    this.renewals.set(key, handle)
  }

  /**
   * Ends every timer one session owns, before anything is posted for it: a session cleared while
   * KuroCat is down must not have its last state renewed once the pet comes back.
   */
  public cancelSession(key: string): void {
    this.cancelExpiry(key)
    this.cancelRenewal(key)
  }

  private cancelRenewal(key: string): void {
    const handle = this.renewals.get(key)
    if (handle === undefined) return
    this.renewals.delete(key)
    this.clearTimeoutImpl(handle)
  }

  private cancelAllRenewals(): void {
    for (const key of [...this.renewals.keys()]) this.cancelRenewal(key)
  }

  /**
   * Ends every timer this bridge owns: the per-session deadlines and the state renewals.
   *
   * Called from the worker's `deactivate()`, so nothing keeps ticking (or keeps the process alive,
   * however briefly) after Orca has decided this worker is going away.
   */
  public stop(): void {
    this.cancelAllExpiries()
    this.cancelAllRenewals()
  }

  /**
   * Points the bridge at another KuroCat, the way `KUROCAT_URL` does at startup. Used by the
   * `setEndpoint` request so the port can be changed on a running Orca without restarting it.
   */
  public retarget(endpoint: string): void {
    this.endpoint = endpoint
    // Everything known about the old peer is irrelevant to the new one.
    this.cancelAllExpiries()
    this.cancelAllRenewals()
    this.lastSent.clear()
    this.lastReportAt.clear()
    this.nextAttemptAt = 0
    this.failures = 0
    this.lastFailureMessage = ''
  }

  private signatureOf(event: KurocatEvent): string {
    // `title` counts, although the wire payload does not carry it (KuroCat labels a bubble by its
    // workspace, never by its pane title): Orca renames a terminal pane to the prompt it is on, and
    // a rename is forwarded even when the state stays `working` — as a post that repeats what the
    // pet already has. Leading braille spinner frames are normalized away so animation is not a
    // rename; the raw title itself is read by `detailOf`, for the logs and the clipboard.
    // `phase` counts: it is the one thing that changes while the state does not, and it is what
    // turns a chat turn from chin-resting into typing (see `phaseOf`).
    return [
      event.state,
      event.outcome ?? '',
      event.mainAgentState ?? '',
      event.tool ?? '',
      event.detail ?? '',
      event.phase ?? '',
      event.text ?? '',
      normalizePaneTitle(event.title)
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
      workspaceId: event.workspaceId ?? previous.workspaceId,
    })
    while (this.remembered.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.remembered.keys().next().value as string | undefined
      if (!oldest || oldest === key) break
      this.remembered.delete(oldest)
      this.lastState.delete(oldest)
      this.lastSent.delete(oldest)
      this.lastToolAt.delete(oldest)
      this.inflightTools.delete(oldest)
      this.inflightToolDetails.delete(oldest)
      this.toolHooksSeen.delete(oldest)
      this.workingSince.delete(oldest)
      this.lastReportAt.delete(oldest)
      this.cancelRenewal(oldest)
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

  public async send(event: KurocatEvent, options: { renewal?: boolean } = {}): Promise<SendOutcome> {
    const key = sessionKeyOf(event)
    if (!key) return 'failed'
    // The producer said something about this session. Recorded *before* the de-duplication below on
    // purpose: a repeat that is dropped as a duplicate is still proof of life, and that is the only
    // thing a pinned renewal is allowed to depend on (`armRenewal`). A renewal writes nothing here —
    // it repeats an old report, so it must not refresh the silence the safety net is measured
    // against, or the bridge would renew forever off its own echoes.
    if (!options.renewal) this.lastReportAt.set(key, this.now())
    // Decide the phase here, synchronously, before the state is remembered: the answer depends on
    // the state this event is leaving, and on tool hooks that may land between two status events.
    const phase = this.phaseOf(key, event)
    if (phase) event.phase = phase
    else delete event.phase
    // Attach the active in-flight tool input preview to blocked/waiting events so the pet can
    // display the exact command or file awaiting approval.
    if (isPinnedState(event.state)) {
      const pending = this.pendingToolDetailOf(key)
      if (pending) {
        if (!event.detail) event.detail = pending.detail
        if (!event.tool && pending.tool) event.tool = pending.tool
      }
    } else if (event.state === 'done' || event.state === 'idle') {
      this.inflightToolDetails.delete(key)
    }
    const signature = this.signatureOf(event)
    // A renewal exists precisely to repeat a signature the pet has already accepted, so it skips
    // the de-duplication — and nothing else.
    if (!options.renewal && this.lastSent.get(key) === signature) return 'duplicate'
    if (event.tool && !isPinnedState(event.state)) {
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
        body: JSON.stringify(wirePayloadOf(event)),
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
      // Armed here rather than in the worker: only the bridge knows the event that was actually
      // accepted, which is the one a renewal repeats.
      this.armRenewal(key, event, signature)
      if (options.renewal) return 'renewed'
      // Worth one line: it is how an owner sees which KuroCat build answered, and whether the pet
      // actually accepted the event (a building without the Orca adapter says `false`).
      //
      // `dispatched: true` means "KuroCat parsed this into a companion event", and **not** "a bubble
      // is on screen": the pet drops it when privacy is paused, when the window is hidden, when the
      // four slots are full (extra bubbles fold into `+N`), and when it is drawing nothing at all.
      // The wording says accepted/queued for that reason — "took" read like "the cat did it"
      // (2026-12-10 audit, P2-10).
      const body = typeof response.text === 'function' ? await response.text().catch(() => '') : ''
      const label = event.title || `${event.surface} ${key.slice(-12)}`
      // The phase is in the line because it is the half of `working` the pet acts out, and the only
      // part a reader can confirm from outside the app.
      const detail = event.phase ? `${event.state}/${event.phase}` : event.state
      if (/"dispatched"\s*:\s*false/.test(body)) {
        this.log(`KuroCat did not accept ${detail} for ${label}: ${body.slice(0, 160)}`)
      } else {
        this.log(`KuroCat accepted ${detail} for ${label} (queued for the pet)`)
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
