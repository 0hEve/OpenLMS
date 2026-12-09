# OpenLMS

OpenLMS is a stripped-down, single-user fork of [Canvas LMS](https://github.com/instructure/canvas-lms)
for one person studying on their own Mac. It runs natively (no Docker, no Electron)
and opens from the Dock in a native macOS WebKit app, already signed in.

## Install

```bash
script/openlms/setup             # one time: brew deps, gems, node packages, database, optimized assets
desktop/scripts/install-app.sh   # compiles native Swift/WebKit OpenLMS.app (~484 KB), pins it to Dock
```

The app can also run the setup itself on first launch if it finds nothing set up.

## How it runs

```
OpenLMS.app (Native Swift + WebKit, desktop/, ~484 KB)
 ├─ script/openlms/run postgres   Postgres 17 on 127.0.0.1:54329 (32 MB buffers, no replication worker)
 ├─ script/openlms/run redis      Redis on 127.0.0.1:63799 (64 MB in-memory LRU, no disk snapshots)
 ├─ script/openlms/run web        Canvas (Puma + Ruby 3.4 YJIT + cached classes + minified JS) on 127.0.0.1:3939
 ├─ script/openlms/run agents     AI faculty runtime (Codex app-server + Claude Agent SDK) on 127.0.0.1:3941
 └─ script/openlms/run jobs       Single-process non-forking worker spawned on demand (0 MB idle, exits after 120s)
```

- **Your data stays put.** Database, uploaded files, logs and per-install secrets live in
  `~/Library/Application Support/OpenLMS`. Deleting the app keeps your data.
- **You are the student; the AI is the professor.** Setup (`script/openlms/ensure_tokens.rb`)
  keeps two local identities:
  - `student@openlms.local` is you. It has no admin roles, so Canvas shows the learner view.
  - `professor@openlms.local` ("AI Professor") is the account admin that authors courses
    and grades. Its API token lives in `tokens/professor.token` for the local AI agent runtime.

  Older installs move their single admin (`you@openlms.local`) to the student login on the
  next launch and keep all their data.
- **No sign-in.** `script/openlms/run web` turns on single-user mode (`OPENLMS_SINGLE_USER=1`,
  see `lib/open_lms.rb`): every request to `localhost`/`127.0.0.1` runs as the student, so
  there is no login page, Logout button or password re-prompt. The login code is still there;
  run with `OPENLMS_SINGLE_USER=0` to bring Canvas accounts back.
- **Clean shutdown.** Quitting the app stops every service it started (plus any running
  on-demand job worker). If a port is already open when you launch, the app reuses it and
  leaves it running on quit.
- **Logs.** `~/Library/Application Support/OpenLMS/logs/` (`desktop.log`, `web.log`,
  `jobs.log`, `agents.log`, `postgres.log`, `redis.log`). Menu: **OpenLMS → Open Logs**.
- **AI providers.** Settings → AI Providers links your OpenAI (ChatGPT/Codex) and Anthropic
  (Claude) accounts and picks the models the faculty may use. The model indicator at the top
  left of the Faculty tab switches provider, model and effort.
- **Faculty documents.** Agents write LaTeX or Markdown and build PDFs, slides and Word files
  with `openlms-doc`, and search the learner's PDFs, Word files and slides with
  `openlms-materials` (both in `faculty/toolchain/`). Their shells have no network, so
  `script/openlms/setup toolchain` (part of a full setup) fills an offline TeX cache and a
  Python with numpy, scipy, sympy and matplotlib under `toolchain/` (about 300 MB). Both are
  mounted read only into every agent's sandbox. To make another TeX package available, add it
  to a file in `faculty/toolchain/warmup/` and run the step again.
- **Live Ruby development.** Class caching is enabled by default for fast responses; set
  `OPENLMS_RELOAD=1` (and optionally `OPENLMS_LOG_LEVEL=debug`) while editing Ruby files.

## Campus shell and Better Canvas

OpenLMS wraps Canvas in a student "campus" shell (OpenLMS's own code) and runs
[Better Canvas](https://github.com/ksucpea/bettercanvas) 5.12.6 (MIT, pinned at `f8741f3`)
on every page, built from its repo rather than reimplemented. Later upstream commits only
relicense it; its closed-source successor (BetterCampus) is not used.

- **Sidebar** (`public/openlms/extensions/campus.js` / `campus.css`): the only global
  navigation. Search, Dashboard, Courses, Grades, Calendar, Inbox, Faculty, a course list with
  each course's pages, and Settings and Collapse at the bottom. On narrow windows the mobile
  header's menu button opens it as a drawer.
- **Search** (⌘K / Ctrl+K): pages, courses, common course pages and planner items.
- **Dashboard rail**: streak (days since a due date was last missed), notifications and GPA.
- **Grades** (`/grades`, `grades.js` / `grades.css`; replaces Canvas's grades page): term goal,
  class goals, term and cumulative GPA with a trend over every term, a card per class with a
  What if slider, and term history. Grades come from the REST API (posted grades only).
- **Credits**: the AI faculty sets each course's US credit hours (the `credit_hours` course
  setting: 0, 0.25, or 0.5 to 12 in halves) from the course's scope. The GPA weights courses by
  them; 0 keeps a course out of it, and a course without credits counts as 3.
- **Settings** (sidebar): dark mode and the grade scale. Dark mode is the
  `widget_dashboard_dark_mode` user preference; `_head` passes it to `campus.js`, which themes
  every page, and Better Canvas follows it. The scale is Canvas user custom data
  (`edu.openlms`, `grades/scale`; goals are `grades/goals`), used by the Grades page and the rail.
- `runtime.js` gives Better Canvas the part of the `chrome.*` API it uses (storage, messages),
  so the upstream code runs unmodified.
- Setup builds it (`script/openlms/setup extensions`, also part of `setup assets`); the output
  in `public/openlms/extensions/bettercanvas/` is not committed. To update, bump the pinned
  commit in `script/openlms/build-extensions` (needs `git` and `node`). Tests: `node --test test/openlms/`.

## What was trimmed from upstream Canvas

- **4 institutional plugins removed:** `academic_benchmark`, `account_reports`,
  `moodle_importer`, `respondus_soap_endpoint` (keeping `simply_versioned` and `qti_exporter`).
- **Institutional backend subsystems removed:** Account Reports, Analytics Hub, Course Reports,
  Conferences (BigBlueButton/Wimba), ePortfolios, Microsoft Sync, Smart Search, Canvas Career /
  Horizon, AWS Translation, telemetry/profiling initializers (Datadog APM, Kafka, StatsD,
  Prosopite, Marginalia, Sentry, LiveEvents Kinesis sink), and all 35+ multi-tenant periodic
  cron jobs.
- **69 institutional frontend feature bundles removed** from `ui/features/` & `ui/featureBundles.ts`
  (SIS import, Blueprint courses, Outcomes/Mastery, Collaborations, Conferences, ePortfolios,
  K5 dashboard, Theme Editor, Brand Configs, Pendo, Auth Providers, etc.).
- **Locales trimmed to English** (`config/locales/` shrunk from 128 MB to ~106 KB) and
  minified production JS bundles (`webpack-production`, ~45 MB vs 286 MB dev).
- **Repo CI/Docker/cloud slop removed:** Jenkinsfiles, Dockerfiles, docker-compose configs,
  `inst-cli/`, `build/`, `.github/`, cloud service `.example` templates.
- **Clean learner navigation:** Institutional tabs (Outcomes, Conferences, Collaborations) and
  global Admin/Instructure Help clutter hidden from the sidebar.

## Running without the app

```bash
script/openlms/run postgres &
script/openlms/run redis &
script/openlms/run web &
open http://localhost:3939
```

Every Canvas CLI command needs `source script/openlms/env.sh` first (Ruby 3.4 + YJIT,
Yarn 1, `PGGSSENCMODE=disable`, ports, secrets).

## Layout

| Path | What |
|---|---|
| `script/openlms/` | `env.sh`, `setup`, `run`, `worker.rb`, `ensure_tokens.rb` (student + AI professor) |
| `config/openlms/` | local config templates (`database`, `redis`, `logging`, `dynamic_settings`, etc.) |
| `config/environments/development-openlms.rb` | local Rails performance tuning (cached classes, lean middleware) |
| `config/initializers/openlms_jobs.rb` | on-demand background job worker trigger |
| `desktop/` | native macOS Swift/WebKit shell (`Sources/*.swift`, `scripts/install-app.sh`) |
| `agent-runtime/` | AI faculty runtime: Codex app-server and Claude Agent SDK connectors, sign-in, sandbox, runs API (see [agent-runtime/README.md](agent-runtime/README.md)) |
| `mcp/` | zero-dependency Faculty MCP server for AI agents (`mcp/bin/openlms-mcp`, see [mcp/README.md](mcp/README.md)) |
| `faculty/` | per-course workspace provisioning, permission policies, memory consolidation, and provider adapters (see [faculty/README.md](faculty/README.md)) |
