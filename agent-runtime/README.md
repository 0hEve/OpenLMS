# OpenLMS agent runtime

The AI faculty's model backend. One local process drives two harnesses:

| Provider | Harness | Sign-in |
|---|---|---|
| OpenAI | `codex app-server` (JSON-RPC over stdio) | ChatGPT, device code or API key, stored in an isolated `CODEX_HOME` (`$OPENLMS_HOME/agents/codex-home`) |
| Anthropic | Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) | Claude subscription (`claude auth login`, shared `~/.claude`), Anthropic Console, or an API key in `$OPENLMS_HOME/agents/secrets` |

Both harnesses get the OpenLMS Faculty MCP server (`mcp/bin/openlms-mcp`) as the `openlms` tool server.

```bash
script/openlms/run agents     # 127.0.0.1:3941 (OPENLMS_AGENTS_PORT)
cd agent-runtime && npm test
```

`OpenLMS.app` starts it after Canvas, logging to `logs/agents.log`. Canvas works without it.

## Sandbox

Every run names a **workspace** (writable, strictly inside `$OPENLMS_HOME/faculty`) and
optional **materials** (read-only folders, such as your course notes). The runtime rejects
material folders that are too broad (`/`, `/Users`, your home folder, `~/Library`, `~/.ssh`,
`~/.claude`, `~/.codex` and so on) or that lie inside `OPENLMS_HOME`.

- **Codex:** a seatbelt permission profile (`default_permissions = "openlms_faculty"`) that
  allows reads of materials and the toolchain and writes only to the workspace and tmpdir.
  `approvalPolicy` is `never`, so commands outside the box fail instead of asking.
- **Claude:** the Claude Code sandbox (`denyRead: [home]`, materials in `allowRead` and
  `denyWrite`), plus a `PreToolUse` hook and `canUseTool` check that block file tools outside the box.

## HTTP API

Loopback only. Every request needs `Authorization: Bearer $(cat $OPENLMS_HOME/tokens/agents.token)`.
Requests that send an `Origin` header are refused, so browsers cannot call it. The learner UI
reaches it through Rails (`/faculty/agents/...`, see `AgentProvidersController`).

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/providers[?fresh=1]` | providers, sign-in state, models, settings |
| POST | `/providers/:id/login` | `{method: chatgpt\|deviceCode\|apiKey\|claudeai\|console, apiKey?}` → login flow |
| GET | `/providers/:id/login/:flowId` | poll a flow |
| POST | `/providers/:id/login/:flowId/code` | `{code}`, the code Claude's page shows |
| POST | `/providers/:id/login/cancel` | cancel the open flow |
| POST | `/providers/:id/logout` | sign out or remove the key |
| GET, PATCH | `/settings` | enabled models per provider and the current `{provider, model, effort}` selection |
| GET | `/runs` | recent runs |
| POST | `/runs` | start a run (below) |
| GET | `/runs/:id?events=1&after=N` | run state and its events |
| GET | `/runs/:id/stream?after=N` | Server-Sent Events |
| POST | `/runs/:id/cancel` | interrupt |
| POST | `/faculty/courses/:id/events` | `{type, id?, summary?, studentId?, title?, payload?}` → wake the course's professor (below) |

### Starting a run

```json
POST /runs
{
  "prompt": "Draft the MATH242 syllabus from the notes.",
  "workspace": "/Users/you/Library/Application Support/OpenLMS/faculty/courses/math242",
  "materials": ["/Users/you/Documents/Uni/MATH242"],
  "systemPrompt": "You are the MATH242 professor…",
  "lane": "course:math242",
  "label": "syllabus",
  "sessionId": null
}
```

`provider`, `model` and `effort` are optional and default to the selection made in the Faculty
tab. Paths must be absolute. Runs in the same `lane` run one after another. Pass the `sessionId` from a `session`
event to continue a Codex thread or Claude session.

### Course events

`POST /faculty/courses/242/events {"type": "quiz.completed", "summary": "Scored 4/10 on integration by parts"}`
wakes the professor of course 242 (a course the Dean opened with `faculty_open_course`). Its
`faculty/` course bot writes the wake prompt (the event, the course's `MEMORY.md` index,
weekly availability and rolling-buffer status) and journals the event. The turn is an ordinary
course-professor run in lane `course-242`: the same sandbox, scoped MCP tools and saved session as
work the Dean assigns. Only the admin token may send events; answers `202` once queued.

Rails stops retrying once the runtime answers, so a queued event is saved first in
`agents/inbox/course-<id>/` and leaves only when its turn completes. A failed turn runs again after
1, 2, 4… minutes (at most an hour apart), told to check what the earlier try already did; one that
fails three times after doing work is parked in `failed/`. Events left there when the app quit run
when the runtime starts. Rails sends each event with an `id`: a resent id answers
`{"duplicate": true}` and runs nothing.

### Usage limits

A turn that stops because the provider's plan ran out of usage (`usageLimit` on the run) is not a
failure. The runtime remembers the limit until it resets (`GET /usage`; the Faculty tab shows it) and
holds the interrupted work: a course event stays in the inbox without using up its retries, a Dean
instruction stays open (and survives a restart), and the course keeps its session. Once the faculty's
provider has usage again (at the reset, or at once when the learner switches provider), each runs
again, told to check what it already did and carry on. Chats with the Dean or a professor live in
OpenLMS, so the runtime asks Rails to resume them (`POST /api/v1/openlms/faculty/resume`).

### Build plans

A professor plans before it builds. Its first turn (the Dean's kickoff) writes and publishes the
syllabus, then lays out the authoring tasks for the first rolling horizon with
`faculty_course_update({ add_tasks })`; later turns add tasks when the learner's buffer runs low.
While tasks are open, the runtime queues `course.build` events in the inbox, one turn at a time:
each builds the next tasks and closes them with `done_tasks`. Learner events run in between, a
failed build turn retries like any event, and a turn that closes no task pauses the build until
the next event, Dean assignment or start. The roster shows progress as `build=<closed>/<total> tasks`.

### Memory upkeep

Each agent's memory is `MEMORY.md` (the master index, loaded every run, under 200 lines / 25 KB)
over a `memory/` tree of notes the agent organizes itself. After every faculty run, whatever is over
the cap moves to `memory/_overflow/`, never deleted. The memory keeper checks every 5 minutes whether
an agent should dream:

- **When.** Once a night, from the hour set in Settings (`settings.dreaming.hour`, default 3 AM
  local time), for each course whose memory or event journals changed since its last dream, then the
  Dean. Sooner when the cap moved something into `memory/_overflow/`. A night missed while the Mac
  slept is caught up on the next check; a failed dream waits for the next night.
- **What.** The agent verifies its notes against the evidence, merges duplicates, supersedes stale
  facts, folds the overflow back into notes and rewrites the index. Course journals it folded in move
  to `journal/archive/`. The Dean's dream gets each course's index inline. Dreams run in fresh
  sessions on the dreaming model (`settings.dreaming`, default Claude Opus 5.5 at medium effort) and
  commit a git snapshot of the faculty root.
- **Live work first.** An agent only dreams after 10 quiet minutes. A turn that arrives mid-dream
  (an event, an assignment, a Dean chat or side thread) cancels the dream run, memory goes back to
  how it was before the dream, and the turn runs. The dream starts over once the agent is quiet again.

Events: `session`, `status`, `text.delta`, `reasoning.delta`, `message`, `reasoning`,
`tool.started`, `tool.completed`, `files.changed`, `sandbox.denied`, `usage`, `error`,
`completed`. Transcripts are written to `$OPENLMS_HOME/agents/runs/<id>.jsonl`.
