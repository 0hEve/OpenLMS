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
  `jobs.log`, `postgres.log`, `redis.log`). Menu: **OpenLMS → Open Logs**.
- **Live Ruby development.** Class caching is enabled by default for fast responses; set
  `OPENLMS_RELOAD=1` (and optionally `OPENLMS_LOG_LEVEL=debug`) while editing Ruby files.

## Campus shell, Better Canvas and Tasks for Canvas

OpenLMS wraps Canvas in a student "campus" shell and ships two open-source student extensions
as part of every page, built from their real repos rather than reimplemented:

| Extension | Upstream | License | What you get |
|---|---|---|---|
| Better Canvas 5.12.6 | [ksucpea/bettercanvas](https://github.com/ksucpea/bettercanvas) @ `f8741f3` | MIT | dark mode and themes, card colors/images, per-card due lists, grade pills, GPA calculator, dashboard notes, better to-do list, custom fonts, reminders |
| Tasks for Canvas 1.4.0 | [jtcheng26/canvas-task-extension](https://github.com/jtcheng26/canvas-task-extension) @ `774a0fc` | MIT | the task-ring sidebar with day/week/month periods, check-off, custom tasks |

Better Canvas is pinned to its 5.12.6 release commit, which is MIT licensed; later upstream
commits only relicense it (AGPL plus extra terms) without code changes. Its closed-source
successor (BetterCampus) is not used; the campus shell below is OpenLMS's own code.

- **Sidebar** (`public/openlms/extensions/campus.js` / `campus.css`): the only global
  navigation (Canvas's icon rail, its trays and its mobile menu are removed). Customize, Search,
  Dashboard, Courses, Grades, Calendar, Inbox, Faculty and a course list with each course's color
  and its pages one click away. Collapse it to icons from the bottom button; on narrow windows the
  mobile header's menu button opens it as a drawer.
- **Search** (⌘K / Ctrl+K, or the Search pill on the dashboard): pages, courses, common course
  pages and recent or upcoming work from the planner.
- **Dashboard rail**: streak (days since a due date was last missed), notifications (Canvas
  activity stream) and GPA (Better Canvas's bounds, credits and weights) above the Tasks for
  Canvas ring.
- **Grades** (`/grades`, `public/openlms/extensions/grades.js` / `grades.css`; replaces Canvas's
  all-courses grades page): term goal, a target letter per class, current term and cumulative
  GPA with a trend chart over every term, a card per class with its score over the term and a
  What if mode that projects the score and GPA from a slider, and a term-by-term history.
  Grades come from the REST API (posted grades only); `users#grades` only passes course and term
  names. Goals and per-course credits are saved in Canvas user custom data
  (`edu.openlms/grades`) and the dashboard rail uses the same credits.
- **Customize** opens one drawer with the Better Canvas and Tasks for Canvas settings. Settings
  live in the app's local storage.
- The dashboard defaults to Canvas's widget dashboard. **Switch to old dashboard view** brings
  back the card dashboard, where Better Canvas's card features apply. Better Canvas dark mode
  also switches the widget dashboard and Tasks for Canvas to dark.
- `public/openlms/extensions/runtime.js` gives each extension the small part of the
  `chrome.*` API it uses (storage, messages, i18n), so the upstream code runs unmodified.
- Setup builds the extensions (`script/openlms/setup extensions`, also part of `setup assets`);
  the build output in `public/openlms/extensions/` is not committed. Existing installs: run
  `script/openlms/setup extensions` once and relaunch. To update, bump the pinned commits in
  `script/openlms/build-extensions` (needs `git`, `node`, `npm`). Tests: `node --test test/openlms/`.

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
| `mcp/` | zero-dependency Faculty MCP server for AI agents (`mcp/bin/openlms-mcp`, see [mcp/README.md](mcp/README.md)) |
| `faculty/` | per-course workspace provisioning, permission policies, memory consolidation, and provider adapters (see [faculty/README.md](faculty/README.md)) |
