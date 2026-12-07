# OpenLMS

OpenLMS is a fork of [Canvas LMS](https://github.com/instructure/canvas-lms)
for one person studying on their own Mac. It runs natively (no Docker) and
opens from the Dock, already signed in.

## Install

```bash
script/openlms/setup            # one time: brew deps, gems, node packages, database, assets
cd desktop && npm install && npm run install-app   # builds OpenLMS.app, adds it to the Dock
```

The app can also run the setup itself on first launch if it finds nothing set up.

## How it runs

```
OpenLMS.app (Electron, desktop/)
 ├─ script/openlms/run postgres   Postgres 17 on 127.0.0.1:54329
 ├─ script/openlms/run redis      Redis on 127.0.0.1:63799
 ├─ script/openlms/run web        Canvas (puma) on 127.0.0.1:3939
 └─ script/openlms/run jobs       delayed_job worker
```

- Your data (database, uploaded files, logs, secrets) lives in
  `~/Library/Application Support/OpenLMS`. Deleting the app keeps it.
- Sign-in: setup issues an API token for your account. On launch the app trades
  it for a browser session through `GET /login/session_token`, so you never see
  a login form.
- Quitting the app stops every service it started. If a port is already in use
  (you ran `script/openlms/run web` yourself), the app reuses that service and
  leaves it running.
- Logs: `~/Library/Application Support/OpenLMS/logs/` (`desktop.log`, `web.log`,
  `jobs.log`, `postgres.log`, `redis.log`). Menu: OpenLMS → Open Logs.

## Running without the app

```bash
script/openlms/run postgres &   # in separate terminals, or with &
script/openlms/run redis &
script/openlms/run web &
script/openlms/run jobs &
open http://localhost:3939
```

Every Canvas command needs `source script/openlms/env.sh` first (Ruby 3.4,
Yarn 1, ports, secrets).

## Layout

| Path | What |
|---|---|
| `script/openlms/` | env, setup, service runner, token bootstrap |
| `config/openlms/` | config templates copied into `config/` by setup |
| `public/openlms/` | built-in Better Canvas + concentric Tasks Wheel UI (`better-canvas.js`, `better-canvas.css`, `better-canvas-early.js`) |
| `desktop/` | Electron shell (`src/main.js`, `src/services.js`) and app installer |

## Better Canvas & Tasks Wheel

OpenLMS includes a built-in, clean-room implementation of Better Canvas and the
Tasks for Canvas radial progress wheel (no browser extension required; works in
both `OpenLMS.app` and `http://localhost:3939`):

- **Tasks Wheel sidebar**: concentric color-coded completion rings for every
  subject, clickable ring filtering, period switching (`1W` / `2W` / `1M`),
  Open / Done / News tabs, one-click completion via Canvas Planner Overrides,
  inline custom tasks via Planner Notes, hover previews, and completion confetti.
- **Better Canvas enhancements**: customizable Dark Mode (8 presets, color
  pickers, macOS system appearance sync, night schedule, dark-mode fixer),
  dashboard card due lists, live grade badges, interactive GPA calculator,
  dashboard notes, gradient/condensed cards, card color palettes, custom fonts,
  per-course card customization, color-coded favicons, due-soon reminders, and
  custom CSS + JSON import/export.
- Open settings anytime via the **Better** button in Canvas's left rail,
  **View → Better Canvas Settings…**, or `⌘,`.
