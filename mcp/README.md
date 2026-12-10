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
- `update_course` / `delete_course` — Edit metadata, dates, grading weights, credit hours (`credit_hours`: 0, 0.25, or 0.5–12 in halves), or publish/conclude/delete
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
- `set_course_home`: publish a designed HTML page (inline styles, flex/grid, images) as the course's front page and make it the course home; refuses markup Canvas strips (`<style>`, `<script>`, inline `<svg>`, forms)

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
- `list_files` / `list_folders` / `update_file` (rename, move, hide, lock, `unlock_at`) / `delete_file`
- `upload_file`: publish from `artifacts/` or the learner's material folders (or inline `content`). Same filename replaces the file in place; `module_id` and `attach_to` link it once; solutions and mark schemes publish only on purpose, with `publish_solutions` (now) or `release_after_assignment_id` (after grading).
- `download_file`: copy a course file or the learner's submission into the workspace (`inbox/`)
- `fetch_url`: save a public page or PDF into the workspace (`research/<host>/`); private and loopback addresses are refused
- In agent runs, every local path is checked and pinned by `agent-runtime/bin/openlms-mcp-guard` first; without it, course-scoped servers refuse `file_path` and `dest_dir`.

### Document feedback (inline DocViewer)
- `inspect_document`: numbered page text, the feedback already on the file (including learner replies), and the learner's `viewer_url`. Pass `file_id`, or `course_id` + `assignment_id` for the learner's submission file.
- `annotate_document`: one comment or a whole grading pass in one call. Anchor each item with a `quote` from the document (or `page` + `line`); OpenLMS finds the position. All-or-nothing: an unmatched quote saves nothing and the error lists the closest lines. `replace_mine: true` makes re-grading idempotent. `reply_to` answers a learner reply.
- `update_document_annotation` / `delete_document_annotation`

Pages and lines are 1-based. Categories (`praise`, `issue`, `suggestion`, `question`, `rubric`) pick the badge and color.

To try the tools against your running OpenLMS and watch the learner's viewer update:

```bash
mcp/bin/openlms-mcp-simulator   # http://127.0.0.1:3940
```

### Office hours & Faculty Network
- `office_hours_ask`: a structured question under the Dean's reply (`choice`, `quiz`, `availability`, `material`, `proposal`)
- `office_hours_close`: fold open forms the learner answered in chat or moved on from
- `office_hours_update_plan`: goals, knowledge, materials, weekly availability, and pace (finish date is computed automatically from availability and syllabus hours)
- `faculty_roster` / `faculty_open_course` / `faculty_close_course` / `faculty_coordinate` / `faculty_course_update` / `faculty_rename_course` / `faculty_ask_dean`: department roster, opening a course and appointing its professor, dropping or completing a course (retires its professor), inter-bot consult/work delegation, course metadata updates, renaming a course (the Dean any course, a professor its own), and a professor writing back to the Dean on its instruction (the Dean answers with `faculty_coordinate` `answers`)

## Testing

```bash
# Fast unit tests (mock Canvas server, no running OpenLMS required)
node --test mcp/test/mcp.test.mjs

# Live end-to-end integration test against local OpenLMS (creates a temporary course, exercises all workflows, and cleans up)
node mcp/test/live.integration.mjs
```
