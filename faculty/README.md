# OpenLMS Faculty Backend

The faculty backend provisions a local workspace per Canvas course. One orchestrator runs a FIFO queue for each course and lets separate courses work concurrently. Claude Code and Codex App Server share the same workspace and instructions.

## Workspace

```text
faculty/
├── state/<course_id>.json                # Host-owned workspace settings, source permissions, and artifact IDs
├── dean/
│   ├── AGENTS.md
│   ├── MEMORY.md
│   └── students/<student_id>.md         # Cross-course workload and learning preferences
└── courses/course-<course_id>/
    ├── AGENTS.md                        # Shared instructions for both providers
    ├── MEMORY.md                        # Course index, capped at 150 lines and 25 KiB
    ├── class-memory.md                   # Course-level observations across students
    ├── resource-map.md                   # Chapters, references, and missing material
    ├── students/<student_id>/
    │   ├── journal/                      # Episodic notes from Canvas events
    │   └── dreamed/                      # Consolidated mastery and pacing
    ├── artifacts/                        # One editable source per student-facing deliverable
    ├── solution_keys/                    # Private faculty materials
    ├── sources/                          # Links to the learner's reference folders
    └── transcripts/                      # Local run logs excluded from Git
```

Canvas owns academic records and published material. The course agent authors a syllabus, slides, or an exam once in `artifacts/` and publishes the rendered result to Canvas. Faculty memory stores observations and references to those materials. Setup retains existing course directories and moves their settings into `state/`. Provisioning drops duplicate legacy guides and archives any differing guide text.

Student dreams consolidate pending journal entries. Class dreams cross-check the enrolled students' profiles. Dean dreams read class memory and the current student's dreamed profiles across enrolled courses. Placeholder turns leave journals pending. Successful dreams can snapshot the corresponding workspace in the local faculty Git repository.

## Provider integration

The default adapters return a placeholder turn. Each runtime executor receives the same launch contract with the workspace, filesystem policy, permission broker, scoped MCP configuration for courses, and `AGENTS.md` as instructions. Dean turns have no Canvas MCP server.

The live runtime must enforce the filesystem policy through its provider's sandbox. It should keep provider configuration and credentials outside the course workspace, apply the supplied broker to tool approvals, and prevent approved shell commands from leaving the sandbox. The local policy checker only evaluates paths. Source links rely on the runtime to enforce read-only access. The backend leaves Canvas event delivery and live provider execution to their respective integrations.

Course-scoped MCP calls check the course before dispatch and hide account-wide capabilities. Course uploads take inline UTF-8 or base64 content. Local-path uploads remain available to the standalone faculty MCP server.

## CLI

```bash
node --test faculty/test/faculty.test.mjs mcp/test/mcp.test.mjs

faculty/bin/openlms-faculty provision \
  --course-id 242 --code MATH242 --title "Calculus II" \
  --deadline 2027-05-15T23:59:00Z --weekly-hours 8 --buffer-days 28 \
  --source /path/to/your/notes

faculty/bin/openlms-faculty check-sandbox --course-id 242 --path sources/notes
faculty/bin/openlms-faculty dispatch --course-id 242 --event quiz.completed
```
