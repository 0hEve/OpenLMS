# OpenLMS Faculty MCP Server

A lightweight, zero-dependency [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server that gives AI professor/faculty agents full control over your local OpenLMS instance (`http://127.0.0.1:3939`).

- **Zero dependencies & instant startup:** Pure Node.js ESM (`>=18`), no `npm install` or build step required (~40ms startup).
- **Zero-config local auth:** Automatically discovers your local token from `~/Library/Application Support/OpenLMS/tokens/professor.token` (falling back to `faculty.token` / `desktop.token`), or honors `OPENLMS_API_TOKEN` / `OPENLMS_URL`.
- **Full faculty surface (57 tools + resources + prompts):** Courses, syllabi, modules, wiki pages, assignments, assignment groups, moving/reordering, bulk date updates & schedule shifting, Classic Quizzes & questions, rubrics, grading & feedback, announcements, discussions, calendar events, and file uploads.

## Quick Setup

### Claude Code / Claude Desktop / Cursor / T3 Code (stdio MCP)

```json
{
  "mcpServers": {
    "openlms-faculty": {
      "command": "/path/to/openlms/mcp/bin/openlms-mcp"
    }
  }
}
```

Or invoke via `node`:

```json
{
  "mcpServers": {
    "openlms-faculty": {
      "command": "node",
      "args": ["/path/to/openlms/mcp/bin/openlms-mcp"]
    }
  }
}
```

### Anthropic / OpenAI Agent SDKs

Point any MCP stdio transport at `mcp/bin/openlms-mcp` (Node 18+). No environment variables are required when OpenLMS is running on the default local port (`3939`).

### Environment Variables (Optional)

| Variable | Default | Description |
|---|---|---|
| `OPENLMS_URL` | `http://127.0.0.1:3939` | Base URL of the OpenLMS server |
| `OPENLMS_API_TOKEN` | _(auto-discovered)_ | Explicit Bearer API token |
| `OPENLMS_TOKEN_FILE` | _(auto-discovered)_ | Path to a file containing the API token |
| `OPENLMS_HOME` | `~/Library/Application Support/OpenLMS` | OpenLMS data directory (looks for `tokens/professor.token`, then `tokens/faculty.token`, then `tokens/desktop.token`) |
| `OPENLMS_ACCOUNT_ID` | `1` | Root account ID used when creating/listing courses |

To mint or refresh `professor.token`:

```bash
source script/openlms/env.sh
bundle exec rails runner script/openlms/ensure_tokens.rb
```

## Available Tools

### Courses, Syllabus & Enrollments
- `get_lms_status` — Verify connectivity, current user, default account, and course count
- `list_courses` / `get_course` — Inspect courses (optionally with syllabus & structural overview)
- `create_course` — Create a course (publishes and enrolls the local learner as a Student by default)
- `update_course` / `delete_course` — Edit metadata, dates, grading weights, or publish/conclude/delete
- `set_syllabus` — Set/replace HTML syllabus (optionally set as home view)
- `list_enrollments` / `enroll_user` — View enrollments/grades or enroll a user
- `manage_course_tabs` — List or hide/reorder course navigation tabs

### Modules & Curriculum Structure
- `list_modules` / `create_module` / `update_module` / `delete_module`
- `add_module_item` — Add Page, Assignment, Quiz, Discussion, File, SubHeader, or ExternalUrl
- `update_module_item` — Reorder, indent, rename, publish, or move an item to another module (`move_to_module_id`)
- `delete_module_item`

### Pages (Lecture Notes & Readings)
- `list_pages` / `get_page` / `create_page` / `update_page` / `delete_page` (supports `module_id` auto-attach and `todo_date`)

### Assignments, Groups & Scheduling
- `list_assignment_groups` / `create_assignment_group` / `update_assignment_group` / `delete_assignment_group`
- `list_assignments` / `get_assignment` / `create_assignment` / `update_assignment` / `delete_assignment`
- `move_assignment` — Move an assignment across groups, positions, and/or modules (and optionally update dates) in one call
- `bulk_update_dates` — Synchronously update `due_at`, `unlock_at`, and `lock_at` across multiple assignments
- `shift_course_dates` — Shift all assignment dates, module unlock dates, and calendar events by `delta_days` (supports `dry_run: true`)

### Classic Quizzes & Questions
- `list_quizzes` / `get_quiz` / `create_quiz` (supports creating questions + attaching to a module in one call) / `update_quiz` / `delete_quiz`
- `list_quiz_questions` / `create_quiz_question` / `update_quiz_question` / `delete_quiz_question`
- `list_quiz_submissions`

### Grading, Submissions & Rubrics
- `list_submissions` — List submissions for an assignment or across an entire course (use `workflow_state: "submitted"` as a grading queue)
- `get_submission` — Inspect student text, URL, file attachments, comments, and history
- `grade_submission` — Record score/grade, feedback comment, excuse flag, and/or rubric assessment
- `get_gradebook` — Course gradebook summary with overall and per-assignment grades
- `list_rubrics` / `create_rubric` / `delete_rubric`

### Announcements & Discussions
- `list_discussions` / `get_discussion`
- `create_announcement` / `create_discussion` / `reply_to_discussion` / `update_discussion` / `delete_discussion`

### Calendar
- `list_calendar_events` / `create_calendar_event` / `update_calendar_event` / `delete_calendar_event`

### Files
- `list_files` / `upload_file` (handles Canvas's 3-step upload from local `file_path` or inline `content`) / `delete_file`

### Document Inspection & Semantic Annotations (Agent-First DocViewer)
- `inspect_document` — Extract structured per-page text, line indices, normalized bounding boxes, and live viewer URL from any uploaded PDF/text/Office file (pass `file_id` OR `course_id` + `assignment_id` to inspect a student's submission attachment directly)
- `list_document_annotations` — List active AI Faculty annotations and threaded learner replies on a file or submission
- `annotate_document` — Create a semantic quote-anchored annotation (`highlight`, `strikeout`, `point`, `area`, `freetext`, `ink`, or `comment_reply`) with optional `category` (`praise`, `rubric`, `suggestion`, `issue`, `question`) and `rubric_criterion` — OpenLMS resolves `quote` to exact normalized PDF coordinates automatically
- `batch_annotate_document` — Apply an entire rubric grading or study annotation pass in one atomic call (supports `replace_mine: true` for clean re-runs)
- `update_document_annotation` / `delete_document_annotation` — Edit, re-anchor, or delete existing annotations

Interactive local MCP + DocViewer simulator (while OpenLMS is running): `http://localhost:3939/openlms_docviewer/simulator`

## Testing

```bash
# Fast unit tests (mock Canvas server, no running OpenLMS required)
node --test mcp/test/mcp.test.mjs

# Live end-to-end integration test against local OpenLMS (creates a temporary course, exercises all workflows, and cleans up)
node mcp/test/live.integration.mjs
```
