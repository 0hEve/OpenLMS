# Contributing to OpenLMS

OpenLMS is a personal, local-first fork of Canvas LMS. Read [AGENTS.md](AGENTS.md) for what we
build and [OPENLMS.md](OPENLMS.md) for the local setup. Upstream Canvas's contribution process
(CLA, Instructure QA) does not apply to this fork.

## Pull requests

- Every change to `main` goes through a PR. Keep each PR to one problem or feature.
- Open PRs with the [PR template](.github/pull_request_template.md). The **PR description**
  check fails until the description follows the rules below.
- Keep commit messages short and focused on why the change was made.
- Never commit local configs (`config/*.yml`), logs, tokens, build artifacts or PR-only
  screenshots.

## Pull request descriptions

Write for an outsider. Assume the reader has never seen OpenLMS, Canvas or this code. Use
plain words and short sentences, and explain any term you have to use. Keep every section
short. Leave out what did not change and who wrote the PR.

The description has these sections, in this order:

1. **TL;DR**: one sentence, about 10 words, that says what the PR does.
   Example: `Lets the learner upload a PDF as an assignment submission.`
2. **Problem**: what was wrong or missing, and who it affected. Give a concrete example.
3. **Solution**: how the PR fixes it, in plain words. Add only the mechanism a reviewer needs.
4. **Verification**: a quick list of the commands or checks you ran and what you saw. Say
   what you did not check. "Tests pass" alone is not enough.
5. **Screenshots**: required when the PR changes a UI surface (web views, React components,
   CSS, layout, navigation, or the `desktop/` app). Delete the section otherwise.

The title is a short plain sentence about the result, such as
`Show the projected completion date on the Faculty tab`.

## Screenshots

- Compare the **final state of the PR** with the **target branch before the PR**. Do not show
  in-between versions.
- One table row per affected screen. Leave the Before cell empty for a new screen.
- Under the table, give the commit of each side:

  ```
  | | Before | After |
  |---|---|---|
  | Faculty tab | <img width="400" src="…" /> | <img width="400" src="…" /> |

  Before: `d4aa4917bf` · After: `1a2b3c4d5e`
  ```

  `Before` is the target-branch commit you captured from (fetch `origin/main` first).
  `After` is the PR's current head commit.
- Keep them current. After every push, update the `After` hash. If the push changed the UI,
  retake the screenshots first. The check fails while `After` is not the head commit.
- Capture from `OpenLMS.app` or `http://localhost:3939`. Upload the images to GitHub (PR
  attachment or a Gist raw URL) so they render in the PR.
