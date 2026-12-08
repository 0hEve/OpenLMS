# OpenLMS Faculty Backend

Zero-dependency Node.js backend that provisions isolated per-course workspaces, enforces per-bot folder and MCP permissions, runs three-stage sleep-time memory consolidation ("dreaming"), and provides a clean launch contract for Claude Code and Codex App Server.

## Workspace Layout

```text
faculty/
├── state/<course_id>.json                # Host-owned course settings, weekly availability, mounts, artifact IDs
├── dean/
│   ├── AGENTS.md
│   ├── MEMORY.md                         # Capped <= 150 lines / 25 KiB
│   └── students/<student_id>.md          # Cross-course load, projected timelines, and learning preferences
└── courses/course-<course_id>/
    ├── AGENTS.md                         # Shared instructions for Claude Code and Codex App Server
    ├── MEMORY.md                         # Course index, capped <= 150 lines / 25 KiB
    ├── class-memory.md                   # Course-level memory above students
    ├── resource-map.md                   # Local mounts, reference URLs, and missing materials
    ├── students/<student_id>/
    │   ├── journal/                      # Awake-phase episodic notes per Canvas event
    │   └── dreamed/                      # Consolidated mastery.md and pacing.md
    ├── artifacts/                        # Single source of truth (.tex/.typ/slides -> PDFs in Canvas)
    ├── solution_keys/                    # Private faculty mark schemes and worked solutions
    ├── sources/                          # Read-only symlinks to learner-supplied folders
    └── transcripts/                      # Ephemeral run logs excluded from Git
```

## Design Alignment

- **Time & rolling horizon:** Courses use weekly availability (`weeklyAvailability` / `weeklyHours`) and an adaptive `projectedCompletionAt`—never a hard cutoff. `evaluateBufferStatus` keeps ~28 days authored ahead and extends as the learner progresses.
- **Single source of truth:** Canvas holds grades, submissions, and published files; `artifacts/` holds the canonical editable source; memory files store concise observations and pointers only.
- **Three-stage dreaming:** Student dreams consolidate pending `journal/` files into `dreamed/{mastery,pacing}.md`; class dreams cross-check all enrolled students into `class-memory.md`; Dean dreams cross-check courses into `dean/`. Placeholder turns leave journals pending.
- **Provider integration:** The agent runtime hosts the course bots (`agent-runtime/src/faculty/professors.mjs`) with provider `runtime`: every turn, awake or dreaming, runs as a course-professor run (course sandbox, `openlms` MCP scoped to the course, saved session, the Faculty tab's provider and model). Canvas events reach a bot through `POST /faculty/courses/:id/events`. `claude-code` and `codex-app-server` adapters still produce a launch spec for an injected executor; without one (CLI, tests) turns are placeholders. Dean dreams do not run through the runtime yet.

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
