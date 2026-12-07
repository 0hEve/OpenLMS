# OpenLMS Faculty Backend — Sandboxed Per-Course Agents & Dreaming Memory

Zero-dependency Node.js ESM (`>=18`) backend that provisions isolated, per-course AI Professor workspaces with strict folder sandboxing, hierarchical sleep-time memory consolidation ("dreaming"), and dual-provider integration for **Claude Code** and **Codex App-Server**.

## Core Architecture

### 1. Isolated Per-Course Bots (OpenMausBot-Inspired)
Every class gets its own `CourseBot` managed by `FacultyOrchestrator`:
- **Independent concurrency:** different courses execute concurrently; events for the same course serialize cleanly through that course's FIFO lane.
- **Strict folder sandboxing (`src/sandbox.mjs`):**
  - **Writable:** *only* that course's own directory (`courses/course-<id>-<slug>/`).
  - **Read-only:** student-mounted local reference folders (`sources/*`) + the Faculty Dean summary directory (`dean/`).
  - **Hard-denied:** sibling course workspaces (cross-course isolation), OpenLMS secrets/tokens/Postgres data, host credential directories, `../` traversal, and symlink escapes.
- **Permission Broker (`PermissionBroker`):** evaluates file, MCP (`course_id`-scoped), and shell actions into `allow`, `deny`, or `ask` (with an injectable approval callback for interactive `/faculty` Allow/Deny cards).

### 2. Dual-Provider Workspace Layout (Claude Code + Codex App-Server)
Calling `provisionCourseWorkspace(...)` creates a self-contained directory under `~/Library/Application Support/OpenLMS/faculty/` (tracked by a local git repo for rollback):

```text
faculty/
├── dean/                                 # Faculty-wide layer above all courses (Dean writable, courses read-only)
│   ├── CLAUDE.md / AGENTS.md
│   ├── MEMORY.md                         # Capped <= 150 lines
│   └── students/<student_id>.md
└── courses/
    └── course-<id>-<slug>/
        ├── CLAUDE.md                     # Auto-discovered by Claude Code
        ├── AGENTS.md                     # Auto-discovered by Codex App-Server
        ├── .claude/settings.local.json   # Generated Claude Code allow/deny & sandbox rules
        ├── .codex/config.toml            # Generated Codex workspace-write sandbox & MCP wiring
        ├── MEMORY.md                     # Always-loaded working memory (capped <= 150 lines / 25 KB)
        ├── class-memory.md               # Course memory ABOVE students (cross-checked during dreaming)
        ├── resource-map.md               # Index/pointers into mounted read-only local folders
        ├── students/<student_id>/
        │   ├── journal/                  # Awake phase: append-only episodic Markdown notes
        │   └── dreamed/                  # Dreaming phase: consolidated mastery.md & pacing.md
        ├── artifacts/                    # Single source of truth (.tex/.typ/slides -> compiled PDFs in Canvas)
        ├── solution_keys/                # Private mark schemes & worked solutions
        ├── sources/                      # Read-only symlinks to student's local material folders
        └── transcripts/                  # Ephemeral raw run logs (gitignored)
```

### 3. Single Source of Truth (Zero Redundancy)
Student-facing deliverables (syllabus, lecture notes, slide decks, practice exam booklets) are authored once inside `artifacts/` (e.g., `artifacts/syllabus.tex` → compiled PDF uploaded to Canvas via `mcp/bin/openlms-mcp`). Memory files hold only pointers and pedagogical/pacing insights — never duplicate copies of the syllabus or lecture notes.

### 4. Three-Stage Sleep-Time Dreaming (`src/dreaming.mjs`)
1. **Stage 1 — Student Dream:** consolidates un-dreamed `students/<id>/journal/*.md` into `students/<id>/dreamed/{mastery,pacing}.md`, retiring mastered weaknesses.
2. **Stage 2 — Class Cross-Check Dream:** cross-checks every enrolled `students/*/dreamed/*.md` against `class-memory.md` and the rolling ~28-day authoring buffer.
3. **Stage 3 — Dean Cross-Check Dream:** runs inside the Dean's own sandbox (writable only to `dean/`, read-only across `courses/*`) so every course professor shares up-to-date awareness of student workload and preferences.

## Plugging in Live Claude SDK / Codex App-Server Backends

Both `ClaudeCodeProviderAdapter` and `CodexAppServerProviderAdapter` (`src/providers.mjs`) run in placeholder mode by default and accept an `executor` callback so the live provider server plugs directly in without touching sandboxing, workspaces, or dreaming:

```js
import {
  ClaudeCodeProviderAdapter,
  CodexAppServerProviderAdapter,
  FacultyOrchestrator,
} from "./faculty/src/index.mjs";

const orchestrator = new FacultyOrchestrator({
  providerFactory: (name) =>
    name === "codex-app-server"
      ? new CodexAppServerProviderAdapter({
          executor: async ({ spec }) => {
            // Send spec.rpc.threadStart and spec.rpc.turnStart to codex app-server
            return { output: "...", sessionId: "thread_123" };
          },
        })
      : new ClaudeCodeProviderAdapter({
          executor: async ({ spec }) => {
            // Launch Claude Agent SDK / CLI with spec.cwd, spec.args, spec.mcpConfig
            return { output: "...", sessionId: "session_123" };
          },
        }),
});
```

## CLI & Tests

```bash
# Run unit & integration test suite
node --test faculty/test/faculty.test.mjs

# Provision a course workspace locally
faculty/bin/openlms-faculty provision \
  --course-id 242 --code MATH242 --title "Calculus II" \
  --deadline 2027-05-15T23:59:00Z --weekly-hours 8 --buffer-days 28 \
  --source /path/to/your/notes
```
