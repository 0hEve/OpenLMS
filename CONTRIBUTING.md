# Contributing to OpenLMS

OpenLMS is a single-user native macOS fork of [Canvas LMS](https://github.com/instructure/canvas-lms) (see [OPENLMS.md](OPENLMS.md) for architecture and runtime details).

> **Looking for upstream Canvas LMS?** If your change is meant for multi-tenant upstream Canvas rather than the OpenLMS local macOS distribution, contribute directly to [instructure/canvas-lms](https://github.com/instructure/canvas-lms) under Instructure's CLA. OpenLMS PRs do **not** require Instructure's CLAHub signature or Jira ticket references.

---

## Local Setup

```bash
script/openlms/setup                               # one-time: Homebrew deps, Ruby gems, Node deps, Postgres DB, assets
cd desktop && npm install && npm run install-app   # builds OpenLMS.app and installs it in /Applications + Dock
```

To run services from the terminal without launching `OpenLMS.app`:

```bash
source script/openlms/env.sh
script/openlms/run postgres &   # 127.0.0.1:54329
script/openlms/run redis &      # 127.0.0.1:63799
script/openlms/run web &        # 127.0.0.1:3939
script/openlms/run jobs &
open http://localhost:3939
```

User data, secrets, and service logs live in `~/Library/Application Support/OpenLMS` (`logs/desktop.log`, `logs/web.log`, `logs/jobs.log`, `logs/postgres.log`, `logs/redis.log`).

---

## Pull Request Rules

Use the repository's [pull request template](.github/pull_request_template.md) for every PR (including drafts).

### 1. One problem per PR

Keep each PR focused on a single bug fix or one cohesive OpenLMS feature. Include all changes required for that unit of work (runtime code, Electron shell, tests, and docs), and split unrelated cleanups or refactors into separate PRs.

### 2. Stacked PRs & clean history

- Base new branches off `master` (or the current OpenLMS integration branch when stacking). If your PR is stacked on an unmerged PR, state the base PR/branch at the top of the description.
- Keep commits focused and clean—avoid "train of thought" commits or committing generated runtime config (`config/*.yml`, `.bundle/`, `public/dist/`, logs).
- Use a concise conventional title in plain language, e.g. `feat(openlms): ...`, `fix(desktop): ...`, or `docs(openlms): ...`.
- Keep your branch mergeable against its base branch.

### 3. Follow the verification ladder

Go as far up the verification ladder as your change requires, and report **what you ran and what you observed**—`"Tests pass"` alone is not enough.

1. **Static & syntax checks**:
   - OpenLMS JS / Electron: `node --check <files>`
   - Frontend JS/TS/CSS: `yarn lint`, `yarn check:ts`, `yarn check:biome`
   - Ruby: `bin/rubocop <files>`
2. **Focused automated tests**:
   - OpenLMS unit tests: `node --test test/openlms/<file>.mjs`
   - Canvas JS tests: `yarn test <path>`
   - Canvas Ruby specs: `bin/rspec <path>`
3. **Live runtime verification**:
   - Boot the local server (`script/openlms/run web`) or `OpenLMS.app`, exercise the changed flow end-to-end, and confirm zero console/runtime errors.

Keep **tests added** distinct from **tests executed**, and **syntax/compile checks** distinct from **live checks**. If something could not be run, say so explicitly under `Verification`.

### 4. Visual proof for UI changes

Any user-visible UI, theming, layout, or Electron desktop change must include **before/after screenshots** (or a short recording for animations/interactions) formatted in a **Markdown table** inside the PR description:

```markdown
| Before | After |
| --- | --- |
| ![Before](<uploaded-url>) | ![After](<uploaded-url>) |
```

**Upload screenshots to GitHub** (PR attachments or a public Gist raw URL). **Never commit PR-only screenshots, recordings, or scratch scripts into the git branch.**

### 5. AI / agent disclosure

If an AI coding agent authored or assisted with the PR, add a short line at the bottom of the PR description naming the model and harness (for example, `Created with <model> in <harness>.`).

---

## Filing Issues

When reporting a bug, include:

- **Summary**: What broke and what you expected to happen.
- **Steps to reproduce**: Exact sequence, including Canvas role (`student`, `teacher`, `admin`) and whether you used `OpenLMS.app` or a browser at `http://localhost:3939`.
- **Environment**: macOS version, architecture (Apple Silicon / Intel), and branch/commit SHA.
- **Logs**: Relevant snippets from `~/Library/Application Support/OpenLMS/logs/`.
