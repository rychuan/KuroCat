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

## Load it

```sh
orca plugin dev load ./orca-plugin/kurocat-bridge          # prints a fingerprint
orca plugin dev load ./orca-plugin/kurocat-bridge --approve ap1-…
```

It asks for two capabilities: `agent:read` (status events) and `workspace:read` (so the bubble
can say `Orca · <workspace>` instead of a UUID). Without `workspace:read` the label falls back
to the worktree's folder name.

Tests run on the machine, without Orca:

```sh
orca plugin test ./orca-plugin/kurocat-bridge
```

## When a pane goes away

Orca dispatches no final state for a pane that closes, so a bubble could outlive its agent. Two
things keep that honest:

- On `workspace.changed` and `workspace.removed` the bridge reconciles what it believes live
  against Orca's own `agents.list` for that workspace, and posts an `idle` event (no text, which
  KuroCat reads as "drop this bubble") for anything Orca no longer lists. A session is only
  judged by the workspace it was attributed to, so one workspace's list can never clear another
  workspace's agent.
- A `working` bubble expires after 60s of silence, and Orca re-reports every step, so a live
  agent keeps renewing it. `waiting`/`blocked` keeps the longer 180s: a person has to come back
  to it.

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

### Behaviour when KuroCat is not running

The pet being closed is normal, so a refused connection costs nothing: the bridge backs off
exponentially (500 ms up to 30 s), logs the first failure and then at most one line per 30 s
per distinct message, and drops nothing else in Orca. Orca's `agent.tool.*` hooks are
observe-only for this plugin — it never denies or rewrites a tool call, and it never waits on
the network, so a stopped pet can never stall an agent.

## The payload

The bridge forwards Orca's own vocabulary and KuroCat owns the meaning, so the mapping lives
in one place (`src-tauri/src/mcp.rs`, `orca_state_to_status`):

| Orca | KuroCat |
| --- | --- |
| `working` | `working` |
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
  "paneKey": "structured-agent-session-d01966c0-…:d47a2499-…",
  "terminalId": "term_0b040c89-…",
  "title": "claude · sockeye",
  "workspace": "KuroCat › sockeye",
  "surface": "terminal",
  "state": "working",
  "outcome": "success",
  "tool": "Edit",
  "ts": 1796575658974
}
```

One bubble per agent: a terminal agent is keyed by its `terminalId`, a chat tab by its
`paneKey`. Orca re-reports an unchanged state roughly once a second, so the bridge only posts
a state the pet has not already seen, and tool chatter is limited to one update per 400 ms.
