# AGENTS.md

Guidance for AI coding agents working on **OpenLMS**.

## Vision & Goals

OpenLMS is a **personal, local-first, AI-taught LMS** built as a stripped-down native macOS fork of Canvas LMS. Instead of a multi-tenant university platform, it is a fast single-learner study environment running natively on your Mac (`OpenLMS.app` — Swift/WebKit + local Homebrew Postgres, Redis, and Ruby 3.4; no Docker, no Electron, no cloud dependencies).

**The core model: you are the student; AI agents are the faculty.**

- **Default to the learner experience.** Opening OpenLMS drops you directly into your student workspace—no sign-in screens, no institutional clutter, and no teacher/admin edit controls exposed to the learner.
- **Course authoring & scheduling live behind the AI Teacher.** Rather than manually creating courses, tweaking due dates, or editing assignments, you tell the AI Teacher what you want to learn and how much time you have each week. A coordinated network of agents designs the syllabus, builds modules (pages, notes, papers, slide decks), creates assignments and quizzes, populates your calendar, and decides whether requested schedule or curriculum changes are warranted.
- **Real grading & feedback loop.** When you submit work (text, code, or uploaded PDFs/documents), the AI faculty reads the submission against the assignment rubric/prompt, annotates where helpful, leaves actionable feedback, and records a real grade in the gradebook.
- **Canvas primitives, not Canvas bloat.** Reuse Canvas's battle-tested course, module, assignment, Classic Quiz, calendar, submission, and gradebook data models. Do not maintain institutional/enterprise subsystems, and do not depend on closed Instructure cloud microservices.

## How Learning Works on OpenLMS

This section describes the product. Build features so they serve this model.

### You come with a goal, not a course

- **The learner states a goal, broad or specific.** "Teach me maths" and "I want to pass MIT 18.06 using these notes" are both valid starts. The AI Faculty turns the goal into a **learning path**: the ordered set of courses and prerequisites needed to reach it. The Faculty tab is where goals start, not a form for making one course.
- **Breadth of the request sets the depth of the intake.** A broad goal needs more questions. A specific goal with material needs fewer.
- **Find out what the learner already knows first.** Use a short interview, then an AI-written diagnostic quiz. Place the learner on the path from the results. Do not reteach what they have shown they know, and do not skip gaps the quiz finds.

### All of the learning happens here

- A university gives you a few credit hours of teaching and leaves the rest to self-study. OpenLMS does not. **The learner should never need to leave the platform to learn a topic.** The faculty teaches it, gives practice, tests it, and closes the gaps until the learner has mastered it.
- **Do not assume lectures plus quizzes is the best method.** Faculty agents choose the method that fits the topic and the learner: notes, worked examples, slides, videos, practice papers, problem sets, code labs, Socratic tutoring, spaced retrieval, and others. Every unit must still end with real checks of understanding.

### Time: a weekly commitment, not a deadline

- **Do not ask for a final deadline.** A deadline plus a weekly hour budget plus an ambitious goal ("teach me PhD maths by June at 3 h/week") is often impossible, and the learner cannot know that up front.
- **Ask for weekly availability instead.** The learner ticks the days they can study (weekends included) and sets the hours for each day. The weekly commitment is the sum. The faculty schedules work into those slots and shows a **projected completion date**, which it updates as the learner progresses.
- **Adapt the pace continuously.** If the learner moves fast, speed up and raise difficulty. If they want to study 20 hours in one night, keep material coming. If they struggle, slow down and reteach. Mastery, not hours, decides when they move on.
- **Author ahead on a rolling horizon.** Generating a whole multi-month course up front is slow and goes out of date. Agents author a buffer of upcoming material (around a month, or less when the learner is fast) and extend it as the learner gets close to the end of it, adapting to their quiz and assignment results.

### Material the learner brings

- The learner can point the faculty at material to build from, in **one input** that takes a local folder path or a URL (for example an MIT OpenCourseWare course page). On the Mac app, a native folder picker supplies the path.
- Agents read and search that material in place (grep, PDF text) and also research how the subject is usually taught. They use it to design the syllabus, write notes and questions, and set the level. They do not just copy it into Canvas.
- If something important is missing (a set textbook, past papers), the faculty asks the learner for it.

### One agent per course, driven by events

- Each course gets its own faculty agent with a persistent workspace and memory of the learner. It is created with the course from the Faculty tab.
- Agents wake on events instead of polling: a submission to grade, a finished quiz, a completed module item, a question left on a document, or a schedule check. They grade, give feedback, update their model of the learner, and adjust upcoming material.

### Knowledge library

- We must build a **central local library of reference knowledge** for agents: textbooks the learner supplies, open courseware (syllabi, lecture notes, problem sets, exams), and standard course outlines. Agents cite this library when they design syllabi and write material and questions, so courses are grounded in real curricula and not only in model memory.
- **Current scope is undergraduate-level learning.** Build the library and the intake around undergraduate subjects first.

## How We Build (Design Principles)

1. **Local-first & zero-friction.** Everything runs on `127.0.0.1` with data persisted in `~/Library/Application Support/OpenLMS`. Avoid Docker assumptions, cloud telemetry, login ceremonies, and external SaaS dependencies.
2. **Strip institutional baggage.** Actively remove or keep disabled university-only features (SIS, Blueprint courses, Outcomes/Mastery, Analytics Hub, Account/Course Reports, Conferences, ePortfolios, multi-tenant cron jobs, non-English locales, Datadog/Sentry/Kinesis/Pendo).
3. **Preserve the Student vs. AI-Faculty boundary.** Keep the learner UI read/submit-focused (student permissions). Course creation, content authoring, calendar mutations, and grading belong to the AI faculty layer via structured APIs/tools.
4. **Replace cloud-only Canvas features cleanly.** Where upstream Canvas relies on proprietary external services (e.g., New Quizzes LTI, CanvaDoc/DocViewer, IgniteAI), use native Canvas equivalents (e.g., Classic Quizzes) or build lightweight local replacements.
5. **Optimize for a fast native Mac app.** Favor native Swift/WebKit (`desktop/`), Ruby 3.4 YJIT, cached classes, on-demand background jobs (`script/openlms/worker.rb`), and minified production JS bundles over heavyweight dev infrastructure.
6. **Keep changes focused and verifiable.** Scope each PR to one cohesive problem or feature. Never commit local runtime configs (`config/*.yml`), logs, tokens, or compiled build artifacts.

## Working in This Repo

Read [OPENLMS.md](OPENLMS.md) for the native runtime layout, ports, and setup flow.

### Local Commands (Native macOS — No Docker)

Always load the local environment before running Ruby, Rails, or Yarn commands:

```bash
source script/openlms/env.sh
```

| Task | Command |
|---|---|
| **Run web server** | `script/openlms/run web` (set `OPENLMS_RELOAD=1` for live Ruby reload) |
| **Run backing services** | `script/openlms/run postgres` / `script/openlms/run redis` |
| **Rails console** | `bundle exec rails c` |
| **Build native Mac app** | `desktop/scripts/install-app.sh` |
| **Compile optimized assets** | `script/openlms/setup assets` |
| **Ruby tests / lint** | `bin/rspec <path>` / `bin/rubocop <path>` |
| **JS tests / lint / types** | `yarn test <path>` / `yarn check:biome` / `yarn check:ts` |

### Key Directories

- `desktop/` — Native Swift + WebKit `OpenLMS.app` shell and installer
- `script/openlms/` — Local environment, setup, service runner, on-demand job worker, token provisioning
- `config/openlms/` — Local config templates (rendered into gitignored `config/*.yml`)
- `app/` & `lib/` — Rails models, controllers, REST `/api/v1` & GraphQL APIs, business logic
- `ui/` & `packages/` — React frontend components and shared packages

### Commits & PRs

- Keep commit messages short, clear, and focused on *why* the change is being made.
- Keep PRs scoped to a single cohesive change and include concrete verification steps (commands run and live local checks when touching UI/runtime behavior).
- **Before & after screenshots are required for any PR that touches a UI surface** (web views, React components, CSS/theming, layout, navigation, or `desktop/` `OpenLMS.app` UI/chrome):
  - Capture **Before** (base branch / prior state) and **After** (your change running locally in `OpenLMS.app` or `http://localhost:3939`) screenshots for every affected UI surface and embed them inline in the PR description (e.g., a `| Before | After |` Markdown table under `## Visual Proof`).
  - Upload screenshots to GitHub (PR attachment or Gist raw URL) so they render directly in the PR. **Never** commit PR-only screenshots into the branch, and **never** use unrendered local file paths.
  - For a brand-new UI surface with no prior state, note `N/A (new surface)` in the Before cell and include the After screenshot(s).
  - Do not consider a UI PR complete or ready for review until the before/after screenshots are visible in the PR.
