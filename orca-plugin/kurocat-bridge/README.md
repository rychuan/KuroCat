# KuroCat Bridge (Orca plugin)

Feeds Orca's agent activity to the [KuroCat](../..) desktop pet, so the cat reacts to every
agent running in Orca — not just the ones outside it.

Orca runs two shapes of agent and the bridge covers both:

| Orca surface | Example | How the bridge learns about it |
| --- | --- | --- |
| chat tab | pi, hermes | `agent.status.changed` (`paneKey` = `structured-agent-session-…`, no `terminalId`) |
| terminal pane | claude, codex | `agent.status.changed` (`terminalId` present), plus `agent.tool.before` / `agent.tool.after` for the tool name |

KuroCat's own hook CLI (`KuroCat --hook --source Claude` and friends) goes quiet inside an
Orca-launched agent (`ORCA_PANE_KEY`, or `ORCA_STRUCTURED_SESSION` / `ORCA_AGENT_SESSION_ID`
for a chat tab), so one agent never produces two bubbles: whatever Orca owns reaches the pet
through this plugin, and everything else keeps using hooks.

Host API 1.10 has no method to focus a specific chat tab: `terminal.focus` only targets terminals,
and `commands.run` exposes no chat-focus action. Clicking a chat bubble therefore falls back to
copying its tab label; this is a host limitation, not a bridge choice.

## Load it

```sh
orca plugin dev load ./orca-plugin/kurocat-bridge          # prints a fingerprint
orca plugin dev load ./orca-plugin/kurocat-bridge --approve ap1-…
```

It asks for three capabilities: `agent:read` (status events), `workspace:read` (so the bubble
can say `Orca · <workspace>` instead of a UUID), and `settings:own` (the `scope` switch). Without
`workspace:read` the raw `workspaceId` lets the label fall back to the worktree's folder name.

Tests run on the machine, without Orca:

```sh
orca plugin test ./orca-plugin/kurocat-bridge
```

## Verified install

KuroCat compiles these files into the app (`include_str!` in `src-tauri/src/local/orca_bridge_install.rs`) and
materializes them in its own app data directory, because Orca dev-loads a *folder*, not a binary.
That copy is the one that runs, so "is it the same code as the repo" and "which version is loaded"
should not have to be answered by eye. Next to the sources the app therefore writes a stamp:

```
.install-stamp
# sha256 covers, in this order and joined by one NUL byte: orca-plugin.json, src/kurocat.ts, src/worker.ts.
# Do not edit by hand: the next app start rewrites it, and a hand edit is the drift the verifier reports.
version=0.2.8
sha256=26ef1a4df0abafdd134711f26377c531a23d07e4a8f718e7b18e863387acd926
```

`version` is read out of the manifest that was just written, so a stamp cannot claim a version the
manifest does not carry. `sha256` covers the whole runtime tree — `orca-plugin.json` first, then
every `src/*.ts` by file name, one NUL byte between files (no source file contains one, so two
different file sets cannot hash the same) — and moves when any byte of any shipped file moves. The
stamp is written under the same "identical bytes are not rewritten" rule as the rest of the folder,
because Orca watches it and a needless write is a needless reload.

The folder is refreshed on **every app start** (`ensure_orca_bridge_plugin()` is called from `setup()`,
not only from the `get_orca_bridge_setup` command behind "copy setup"), so upgrading KuroCat repairs
a stale copy by restarting the pet — no button, and no chance of the app and the plugin it loads
drifting apart. An agreeing copy is not touched at all; a folder that cannot be written logs one
line and the pet starts anyway.


Two scripts turn that into something a person (or CI) can run:

```sh
node scripts/verify-installed-bridge.mjs             # 0 = identical; 2 = drifted, naming the file and line
node scripts/verify-installed-bridge.mjs --strict    # 3 when there is no installed copy at all
node scripts/verify-installed-bridge.mjs --self-test # proves the checker can catch drift
```

The target defaults to `~/Library/Application Support/kuro-cat-pet/orca-plugin/kurocat-bridge`;
`--dir <path>` or `KUROCAT_BRIDGE_INSTALL_DIR` point it at another machine's copy. Without
`--strict` a missing folder is a warning and exit 0, so CI on a machine that never installed the
pet stays green; right after an install `--strict` is the honest switch, because a missing copy
then means the app never materialized the plugin. `--self-test` builds a matching copy in a
temporary directory and expects 0, then changes a single character and expects 2 — a verifier that
could only ever pass fails its own test.

### `VERSION.lock`: the version and the bytes move together

The stamp only exists on a machine that installed the pet, and the app rewrites it from whatever the
binary embedded — so nothing in the repo compares *this content* with *this version*. That is how the
content changed twice under a version number that stayed put, and the version stopped answering the
question it exists for (`item 46`). `orca-plugin/kurocat-bridge/VERSION.lock` is that comparison, and it needs no
app:

```
VERSION.lock
version=0.2.8
sha256=26ef1a4df0abafdd134711f26377c531a23d07e4a8f718e7b18e863387acd926
```

Both fields are the install stamp's, in the stamp's own order and with the stamp's own hash — read
from one module (`scripts/orca-bridge-payload.mjs`), which the verifier, the stamp tool and
`scripts/test-orca-bridge-install.mjs` all import, so the two locks cannot be two recipes. Because
the hash covers `orca-plugin.json`, which carries the version, a bump moves the hash by itself.

**Changing plugin content is a four-step move**, and the test says so when it is skipped:

```sh
# 1. change orca-plugin/kurocat-bridge/** (and bump orca-plugin.json + BRIDGE_VERSION — step 2)
# 2. bump the version in both places it is written: orca-plugin.json and kurocat.ts BRIDGE_VERSION
node scripts/orca-bridge-stamp.mjs                 # 3. see the new version/sha256; 2 = lock disagrees
node scripts/orca-bridge-stamp.mjs --write-lock    # 4. record them
node scripts/test-orca-bridge-install.mjs          # 5. the repo-side lock, no install needed
```

`--write-lock` **refuses** to write when the content moved and the version did not (exit 1, with the
old and new hashes printed): the lock is the one file that cannot notice that mistake afterwards, so
the tool refuses to launder it. A version that moves backwards is refused the same way.

What the test catches, in both directions:

| Change | Result |
| --- | --- |
| content changed, version left alone, lock not regenerated | red: lock `sha256` ≠ checkout |
| version bumped, lock not regenerated | red: lock `version` ≠ manifest |
| content changed **and** `--write-lock` run without a bump | the tool refuses (exit 1), so it cannot be recorded |
| content + version + lock together | green |

So a hand edit in the install folder is visible on purpose: change one character in
`src/kurocat.ts` and the verifier exits 2, naming the file, the line and both hashes. Start the pet
again (or re-run the app once) and it writes its own bytes back; the check passes again.
`scripts/test-orca-bridge-install.mjs` is the repo-side half and needs no install at all: it fails
when a runtime file exists that the app does not embed, when an embed points at a file that is not
there, when a payload is embedded but never written out, and when an older version number is still
presented as the current one.

## Host API versions

`engines.orca` in the manifest is an **Orca app** version; it says nothing about the host API the
worker talks to, and the four features the bridge uses arrived in four different host API minors.
So the bridge reads `orca.api` once at activate and checks each gate against it (and against
`orca.host.has(...)`), instead of assuming the manifest's floor implies all of them:

| Feature | Host API | Used for | Without it |
| --- | --- | --- | --- |
| `workspace.list` | 1.3 | the bubble's workspace label, and the name half of the scope filter | no label (`Orca` / the path's folder name), scope filter by id only; the call is not attempted, one log line |
| `payload.workspaceListId` | 1.7 | the id `workspace.list` gives a workspace, used to attribute a session to it | attribution falls back to `workspaceId` (and to the display name) |
| `payload.sessionId` | 1.8 | the only identity a chat tab has for `agents.list` to recognise it by | a chat tab is never judged gone by a list; it is only retired by its own deadline |
| `agents.list` **with** `workspaceId` | **1.10** | reconciliation: retiring a bubble whose pane Orca closed | **cross-workspace reconciliation is off entirely**, one log line (see below) |

The first three only ever add detail, so a host that reports no version at all is assumed to have
them and the payload decides. The last one is destructive — a session missing from that list is
cleared — so it is never assumed:

> **Below host API 1.10 `agents.list` has no `workspaceId` parameter and answers for the *focused*
> workspace.** Asking it about another workspace would hand back someone else's agents, and
> comparing that with this workspace's sessions would take live bubbles off the screen. So the
> bridge does not make the call at all: it logs *"reconciliation degraded: this host API … cannot
> list agents for one workspace (needs 1.10), so cross-workspace cleanup is off"* once, and a bubble
> is then only retired by its own deadline or by a `workspace.removed`. A refused `agents.list`
> (`capability_denied`, `timeout`, …) degrades the same way, also with one line.

The summary is the second line in `orca plugin logs local.kurocat-bridge`, so which gates are off
is answerable without a debugger:

```
KuroCat host capabilities — host API 1.10: workspace.list available, payload.workspaceListId available, payload.sessionId available, agents.list(workspaceId) available
```

## Which agents earn a bubble

Orca keeps every tab the person ever opened, and a coordinator can wake an agent in a workspace
nobody is looking at, so "one bubble per agent" alone still fills the pet with work the person is
not doing. The bridge therefore scopes bubbles to the workspace Orca reports as focused:

| Situation | Bubble? |
| --- | --- |
| ordinary activity (`working`) in the focused workspace | yes |
| ordinary activity in any other workspace | no |
| `blocked` / `waiting` in any workspace (a person has to act) | yes |
| `error` in any workspace | yes |
| `done` in any workspace (a turn ending where you are not looking is news you would otherwise miss, and it is transient) | yes |
| focused workspace not reported yet | yes (never hide real work on a guess) |
| focused workspace named but its name could not be resolved, id still agrees | yes |
| neither side names the workspace (no id, no label) | yes, with one log line (a missing criterion is not a "no") |

The comparison is by workspace **id** first (`workspaceListId` or `workspaceId`): display names are
composed for people and drift, and the two ends do not have to spell them the same way. The name is
only the fallback for a host that reports no id. If `workspace.list` is refused or comes back empty,
the filter says so once in the plugin log instead of quietly dropping every normal bubble.

A skipped event is logged at most once per 30 s per (state, workspace): background agents re-report
about once a second, and one line per event was 40+ lines in two minutes on a single agent.

Skipping an event does not leave a stale question on screen. A skipped event still says the pill
is not news any more, so the bridge posts the same `idle` clear a closed pane gets: "等你确认操作"
goes away when the question is answered instead of when the safety net runs out. That clear cannot be
gated on the bridge tracking the session — a reload wipes what this process knows — so it also goes
out for a session this worker never saw, at most once per session per 30 s (background agents
re-report about once a second). A clear for a pill the pet is not showing is a no-op.

Widen it to every workspace — the way a wall display would want — with the plugin's `scope` setting
in Orca Settings, or with a runtime request, no restart. Both `focused` and `all` take effect through
the same worker path, and `setScope` saves the choice to that setting so it survives an Orca restart:

```sh
orca plugin dev request ./orca-plugin/kurocat-bridge setScope --data '{"mode":"all"}'
orca plugin dev request ./orca-plugin/kurocat-bridge setScope --data '{"mode":"focused"}'
```

The read-only `status` request returns the same answer without changing any state:

```sh
orca plugin dev request ./orca-plugin/kurocat-bridge status --json
```

The answer names the workspace the bridge believes is focused, which is the quickest way to see
why a given agent stayed quiet:

```json
{
  "ok": true,
  "scope": "focused",
  "version": "0.2.8",
  "focusedWorkspace": "KuroCat 改造人",
  "focusedWorkspaceId": "folder:efaafdbc-..."
}
```

`version` is what the loaded copy says about itself: the manifest in `orca-plugin.json` must match
it, and KuroCat's app-data copy is refreshed byte-for-byte from the same files, so this is the
quickest way to tell a stale copy from a fresh one.

## When a session goes quiet

The pet expires its own pills, but a `WKWebView` throttles timers to roughly once a minute while
its window is occluded or in the background, so a pill could hang over the cat long after its
agent stopped. The bridge therefore keeps the deadline itself: every report about a session
(`sent` or a deduplicated repeat — Orca re-reports a live agent about once a second) pushes it
out, and when it runs out the bridge posts the same `idle` clear it uses for a closed pane.
Whichever deadline fires first wins; a clear for a pill that is already gone is a no-op.

### Three lifetimes, three jobs

The bubble's lifetime is decided in three places, and which one you are looking at explains most
"the pill hung" / "the pill vanished" reports:

| Where | Rule | Effective lifetime |
| --- | --- | --- |
| the pet (`bubblePolicy.isPinnedStatus`) | `waiting`/`blocked` are **pinned** (`PINNED_TTL_MS`, 30 min, refreshed by every re-report) | 30 min of silence — a permission prompt nobody saw is the one bubble that mattered, but a pill nobody refreshes must not sit there for days |
| KuroCat's `orca_ttl_ms` (`src-tauri/src/orca.rs`) | what the pet arms for everything else: `working`/`thinking` 60s, `waiting` 180s (dead code, the pin wins), `done` 6.5s, `error` 8.5s | 60s for `working` |
| the bridge (`src/kurocat.ts`) | its own deadline, so a throttled `WKWebView` cannot leave an orphan: `working` 60s (matches the pet), `blocked`/`waiting` **30 min** (`PINNED_SAFETY_TTL_MS`), `done` 6.5s, `error` 8.5s, `idle` 1s | a safety net only |

The 30 minutes is the same number the pet uses (`PINNED_TTL_MS`), on purpose: the two ends make
one promise, and `scripts/test-local-bubble-features.mjs` fails if either side moves. The pet's
value is the one that has to exist, because every path the bridge has to take an old pin down
depends on memory a reload wipes; the bridge's is the one that fires while it is alive. Both have
to stay far longer than a `working` pill so that walking away for a coffee still finds the question
on screen.

### A live state keeps its bubble: repeated, never invented

De-duplication (below) means the pet is told about a state **once**. Its `working` TTL is 60s, so a
tool that runs longer than that — `cargo build`, `sleep 120` — used to make the bubble disappear and
stay gone until the state changed. For a session that is still `working` with an unchanged
signature, the bridge therefore repeats the accepted event once every **30s** (`RENEW_INTERVAL_MS`,
half the pet's TTL). The repeat is the same session and the same state, so the pet refreshes that
pill's timer instead of adding a second one, and it is not logged (one line per 30s per active agent
would be noise).

`waiting`/`blocked` needs the same repeat for the same reason, one order of magnitude later: the pet
pins those states for `PINNED_TTL_MS` (30 min) and re-arms that timer only on an event it actually
receives, so a question that was genuinely still waiting came down after half an hour of nobody
touching it (`item 46`). The owner's rule is the plain one: **if the producer keeps saying
`waiting`, the pill stays**.

The two halves are deliberately not symmetrical, because their deadlines do different jobs:

| State | Repeated every 30s | The bridge's own deadline |
| --- | --- | --- |
| `working` | yes | **never touched** — 60s of silence means the agent is gone, so a renewal that pushed it out would keep a dead agent's pill alive forever (P2-2) |
| `waiting` / `blocked` | yes | **re-armed, but anchored**: always to *last real report* + `PINNED_SAFETY_TTL_MS`, never to *now* + 30 min |

The anchor is the whole safety property. A renewal may only continue while the producer is still
speaking: a real report (`send` without the `renewal` flag, including one dropped as a duplicate —
that is still proof of life) resets the silence clock, and once it is older than the safety TTL the
renewal stops instead of re-arming. So an agent that died, a bridge that was killed and a plugin
that was unloaded all end the same way, inside 30 minutes, with no traffic the bridge invented for
itself. Anchoring to *last report* rather than to *now* is what makes that true: repeating an already
armed deadline is a no-op on the deadline (`lastReportAt + ttl`), while `now + ttl` would walk it out
forever.

## When a pane goes away

Orca dispatches no final state for a pane that closes, so a bubble could outlive its agent. Two
things keep that honest:

- On `workspace.changed` and `workspace.removed` the bridge reconciles what it believes live
  against Orca's own `agents.list` for that workspace, and posts an `idle` event (no text, which
  KuroCat reads as "drop this bubble") for anything Orca no longer lists. A session is only
  judged by the workspace it was attributed to, so one workspace's list can never clear another
  workspace's agent.
- A missing criterion never clears anything: if `agents.list` is refused, or a session has no
  `terminalId`/`sessionId` for that list to recognise it by, the session is left alone — its own
  deadline retires it if it really is gone. `workspace.changed` without a `workspaceId` still moves
  the focus (by display name); only the reconciliation step is skipped, with one log line.
- A `working`, `waiting` or `blocked` bubble is re-armed by the bridge every 30s for as long as the
  producer keeps reporting it (see above), so a long tool and a long wait both keep their pill. The
  pin is the interesting one: the pet would otherwise drop it after its own 30 minutes, having heard
  the state exactly once.

## Where events go

`POST http://127.0.0.1:27420/agent/event`, the same loopback endpoint KuroCat's own hooks use.
The port is not hard-coded:

| Variable | Effect |
| --- | --- |
| `KUROCAT_URL` | Full base URL, e.g. `http://127.0.0.1:28000` (path defaults to `/agent/event`) |
| `KUROCAT_PORT` | Just the port, e.g. `28000` |
| *(neither)* | KuroCat's documented default, `27420` |

Both are read from the environment of the Orca host process, so overriding them means starting
Orca with that variable set. KuroCat's own listening port comes from its settings
(`mcp_port`, default `27420`).

The same override is also available at runtime, which needs no Orca restart (useful while
testing a second KuroCat, e.g. one started with an isolated `HOME`):

```sh
orca plugin dev request ./orca-plugin/kurocat-bridge setEndpoint --data '{"url":"http://127.0.0.1:27520"}'
```

### Privacy: the events reach the app whatever the pet shows

The bridge has **no privacy switch of its own**, and it must not invent one: it knows only whether
KuroCat is reachable, not whether the person has the pet in password/privacy mode. So:

- Events reach the local app even while the pet is privacy-paused. They travel over `127.0.0.1` to
  KuroCat's own HTTP port, which is on this machine; nothing leaves the machine (see below).
- The **bubbles** are hidden downstream, by the frontend's `privacyPaused` gate — the bridge is not
  the thing that keeps the screen clear. A paused pet still parses the event (`dispatched: true`) and
  draws nothing.
- The **OBS browser-source path** honours the same switch. `scripts/test-local-obs-privacy.mjs`
  locks the Rust → server push → `obsMain.ts` → `AgentCompanionController.setPrivacyMode` chain:
  pausing hides the bubble stack without a notification sound and resuming shows it again; the
  effective rule is `.agent-bubble-stack.hidden { display: none }` in `obs.html`.

What is *not* sent is worth knowing too: the payload has no prompt, no reply, no file content and no
tool arguments — only ids, the workspace display name, a state, a tool name, a phase and a timestamp
(`title`, `agent` and `surface` stay inside the plugin). `KUROCAT_URL` is the one setting that can
point any of that off this machine, so it should only ever name `127.0.0.1`.

### Behaviour when KuroCat is not running

The pet being closed is normal, so a refused connection costs nothing: the bridge backs off
exponentially (500 ms up to 30 s), logs the first failure and then at most one line per 30 s
per distinct message, and drops nothing else in Orca. Orca's `agent.tool.*` hooks are
observe-only for this plugin — it never denies or rewrites a tool call, and it never waits on
the network, so a stopped pet can never stall an agent.

### What the log line means

`KuroCat accepted working/working for chat … (queued for the pet)` — and nothing more. KuroCat's
`dispatched: true` only says *it parsed the event into a companion event*; it does **not** say a
bubble is on screen. Privacy mode, a hidden or occluded window, four slots already taken (extra
bubbles fold into `+N`) and "nothing is being drawn right now" all leave it undrawn. The wording says
accepted on purpose: the earlier `KuroCat took …` read like the cat had done something.

### On the way out

Orca stops a worker by ending its process, so nothing here is a leak. `deactivate()` exists for one
thing only: a reload or a disable should not leave bubbles behind. It cancels every timer the bridge
owns (deadlines and renewals), posts one `idle` per session still believed live, and races that
against a **0.8 s** budget — Orca waits at most 2 s, and a pet that is not running must not make a
reload feel hung. It runs once: a second call finds nothing to do.

## The payload

The bridge forwards Orca's own vocabulary and KuroCat owns the meaning, so the mapping lives
in one place (`src-tauri/src/orca.rs`, `orca_state_to_status`):

| Orca | KuroCat |
| --- | --- |
| `working` + `phase: "working"` | `working` (typing) |
| `working` + `phase: "thinking"` | `thinking` (chin rest) |
| `blocked` | `waiting` (needs a person) |
| `waiting` | `waiting` |
| `done` + `mainAgent.outcome: "success"` | `done` |
| `done` + `mainAgent.outcome: "failure"` | `error` (the cat looks cross) |
| `done` + `outcome: "cancellation"` | `done` (a cancel is not a failure) |

`superseded`, `interruption` and `unconfirmed` are not failures either — they read as `done`.
A finished turn never takes one of KuroCat's four bubble slots while an agent that needs you is
waiting for one.

Example body (trimmed):

```json
{
  "adapter": "orca",
  "state": "working",
  "paneKey": "structured-agent-session-d01966c0-…:d47a2499-…",
  "terminalId": "term_0b040c89-…",
  "workspace": "KuroCat › sockeye",
  "outcome": "success",
  "mainAgentState": "waiting",
  "tool": "Edit",
  "phase": "working",
  "ts": 1796575658974
}
```

That is the whole payload, minus the fields a given event does not carry. `wirePayloadOf` is an
allow-list of exactly what `src-tauri/src/orca.rs` reads, because a field the pet does not read has
no business leaving the process: `title` (the pane title), `agent` (which CLI runs in the pane) and
`surface` (`chat`/`terminal`) are used **inside** the plugin — the log lines and the dedupe
signature, and `phaseOf` respectively — and are never sent. `scripts/test-orca-bridge-contract.mjs`
fails if one of them comes back, and the Rust cross-end test asserts the same on the real bytes.
When no display name resolves, `workspaceId` is included instead of `workspace`, so KuroCat can
derive the repository name from its path; a resolved display name suppresses that raw id.

One bubble per agent: a terminal agent is keyed by its `terminalId`, a chat tab by its
`paneKey`. Orca re-reports an unchanged state roughly once a second, so the bridge only posts
a state the pet has not already seen, and tool chatter is limited to one update per 400 ms.
Leading braille spinner frames (U+2800–U+28FF) are ignored by that title comparison, so an
animated title does not repost identical content; the raw title remains available to logs and
the clipboard, and changing its actual text still counts as a rename.

## The `phase` field: thinking vs. working

Orca reports one `working` state for two very different things: the model pondering its next
step (the pet rests its chin) and the agent actually executing (the pet types). KuroCat 5.2.2
splits them into `thinking` and `working`, and the bridge — not KuroCat — decides which one a
`working` event means, because only the plugin sees tool hooks and per-second status events
interleaved for the same session.

Contract: every event whose `state` is `working` also carries
`"phase": "thinking" | "working"`. Other states (`waiting`, `blocked`, `done`, `idle`) carry
no `phase`. The rules, in order:

1. **A tool call is in flight** (`agent.tool.before` seen, no matching `agent.tool.after`) →
   `working`. A `sleep 20` keeps the typing pose instead of flickering back to chin-resting on
   the next bare status event.
2. **No tool in flight, the pane is a terminal, and that session has produced a tool hook
   before** → `thinking`: Orca really does hook that agent, so the absence of a tool means the
   model is between steps.
3. **Anything else** — a chat tab (pi / hermes, no `terminalId`), or a terminal Orca has never
   fired a hook for — → `thinking` for the first **3 s** of a `working` stretch, `working` after
   that. A chat tab gets no hooks at all, so without this rule a chat turn would look like endless
   thinking and never type.

Rule 2 needs that "has produced a hook before" evidence because of **SSH/WSL hosts**: Orca hooks
terminal agents only where it can see the agent's process (*"Agents on SSH or WSL hosts are not
hooked yet"*, `.orca/types/orca-host/index.d.ts`). An agent on a remote host therefore never emits
`agent.tool.*`, and reading that silence as "between tool calls" kept the cat chin-resting for the
whole turn — it never typed (2026-12-10 audit, P2-6). **Known limitation:** the bridge cannot ask
whether an agent is hookable, so it uses the evidence it has. A remote agent now looks like it is
typing while it is thinking, for the first three seconds of each `working` stretch, and a local
agent whose first tool call has not happened yet does the same once. One hook is enough to switch
to the strict rule for that session from then on.

Constants (`src/kurocat.ts`):

| Constant | Value | Why |
| --- | --- | --- |
| `CHAT_TYPING_GRACE_MS` | `3000` | Time for the prompt to be accepted and the first tokens to arrive; a chat that is still silent after it is producing output. |
| `WORKING_TTL_MS` | `60000` | The bridge's own `working` deadline; matches the pet's `orca_ttl_ms`. |
| `RENEW_INTERVAL_MS` | `30000` | Half of `WORKING_TTL_MS`: how often an unchanged renewable state (`working`, `waiting`, `blocked`) is repeated so the pet's own timer never lapses underneath a live agent. |
| `PINNED_SAFETY_TTL_MS` | `1800000` | 30 min silence budget for a pinned (`waiting`/`blocked`) bubble: measured from the **last real report**, so it is both the safety net for an agent that died silently and the bound on how long the renewal chain may run. Deliberately equal to the pet's `PINNED_TTL_MS`: the two ends make one promise (see "Three lifetimes, three jobs"). |
| `DONE_TTL_MS` / `ERROR_TTL_MS` / `IDLE_TTL_MS` | `6500` / `8500` / `1000` | The remaining `orca_ttl_ms` values, so the two ends do not disagree. |
| `TOOL_INFLIGHT_MAX_MS` | `600000` | A lost `agent.tool.after` (crashed pane, Orca restart) must not pin a bubble to `working` forever. 10 min is far beyond any sane tool call. |
| `MAX_INFLIGHT_TOOLS` | `8` | Parallel tool calls are normal; more unanswered calls than this means `after` is not coming. |

A `thinking` bubble shares `working`'s 60 s lifetime on the KuroCat side, and the 30 s renewal
covers it as well: 60 s of silence means the agent is gone, not thinking. `isRenewableState` is the
single list of what gets repeated (`working` plus the two pinned states) — a state added there
without thinking about the deadline table above is how a pill starts hanging.

KuroCat treats `phase` as the source of truth when it is present and valid, and otherwise falls
back to its own heuristic (a `working` step that names a tool is executing, a bare one is
thinking). So a hand-rolled `curl` posting a raw Orca payload, or an older bridge, still works.
