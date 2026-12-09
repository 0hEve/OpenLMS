# OpenLMS Faculty Backend

Zero-dependency Node.js backend that provisions isolated per-course workspaces, enforces per-bot folder and MCP permissions, keeps agent memory usable as it grows (nightly "dreaming"), and provides a clean launch contract for Claude Code and Codex App Server.

## Workspace Layout

```text
faculty/
├── state/<course_id>.json                # Host-owned course settings, weekly availability, mounts, artifact IDs
├── dean/
│   ├── AGENTS.md
│   ├── MEMORY.md                         # Master index, <= 200 lines / 25 KB
│   ├── memory/                           # Notes the Dean organizes in subfolders
│   └── students/<student_id>.md          # Cross-course load, projected timelines, and learning preferences
└── courses/course-<course_id>/
    ├── AGENTS.md                         # Shared instructions for Claude Code and Codex App Server
    ├── MEMORY.md                         # Master index, <= 200 lines / 25 KB
    ├── memory/                           # Notes the professor organizes in subfolders
    ├── resource-map.md                   # Local mounts, reference URLs, and missing materials
    ├── students/<student_id>/journal/    # One note per Canvas event; dreamed ones move to archive/
    ├── artifacts/                        # Single source of truth (.tex/.typ/slides -> PDFs in Canvas)
    ├── solution_keys/                    # Private faculty mark schemes and worked solutions
    ├── sources/                          # Read-only symlinks to learner-supplied folders
    └── transcripts/                      # Ephemeral run logs excluded from Git
```

## Design Alignment

- **Time & rolling horizon:** Courses use weekly availability (`weeklyAvailability` / `weeklyHours`) and an adaptive `projectedCompletionAt`—never a hard cutoff. `evaluateBufferStatus` measures the learner's unfinished work (sent by OpenLMS with each event) and asks the professor to top it up to ~28 days of the plan whenever the learner finishes something, until the professor marks the course complete.
- **Single source of truth:** Canvas holds grades, submissions, and published files; `artifacts/` holds the canonical editable source; memory files store concise observations and pointers only.
- **Memory:** `MEMORY.md` is the master index every run loads; detail lives in `memory/` notes the agent organizes and greps. A nightly dream (at the learner's chosen hour, only when something changed, paused and rolled back when live work arrives) verifies notes against journals, transcripts and Canvas, merges duplicates, retires stale facts and rewrites the index; course dreams run first, then the Dean's, which gets each course's index inline. After each run, whatever is over 200 lines moves to `memory/_overflow/`, never deleted, and the next quiet moment brings a dream that folds it back. Placeholder turns leave journals pending.
- **Provider integration:** The agent runtime hosts the course bots (`agent-runtime/src/faculty/professors.mjs`) with provider `runtime`: every turn, awake or dreaming, runs as a course-professor run (course sandbox, `openlms` MCP scoped to the course, saved session, the Faculty tab's provider and model). Canvas events reach a bot through `POST /faculty/courses/:id/events`. `claude-code` and `codex-app-server` adapters still produce a launch spec for an injected executor; without one (CLI, tests) turns are placeholders. Dreams run on the dreaming model chosen in Settings > AI Providers, in fresh sessions; the runtime's memory keeper (`agent-runtime/src/faculty/memory-keeper.mjs`) schedules them.

## CLI & Tests

```bash
node --test faculty/test/faculty.test.mjs mcp/test/mcp.test.mjs

faculty/bin/openlms-faculty provision \
  --course-id 242 --code MATH242 --title "Calculus II" \
  --availability mon=2,wed=2,sat=4 --buffer-days 28 \
  --source /path/to/your/notes

faculty/bin/openlms-faculty check-sandbox --course-id 242 --path sources/notes
faculty/bin/openlms-faculty dispatch --course-id 242 --event quiz.completed
```
