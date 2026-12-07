<!--
Read CONTRIBUTING.md before opening a PR.
- Keep one problem or cohesive feature per PR.
- Use a plain-language conventional title, e.g. `feat(openlms): ...` or `fix(desktop): ...`.
- Delete any section or checklist item that does not apply.
-->

## Summary

<!-- Explain the concrete problem and what changes for the user after this PR.
If stacked on an unmerged PR, name the base PR/branch here. If closing an issue, include `Fixes #<number>`. -->

## What Changed

<!-- Short bullet list of the key files and components touched and why. -->

-

## Visual Proof

<!-- Required for UI, theming, layout, or Electron desktop changes.
Upload screenshots/recordings to GitHub (PR attachment or Gist raw URL) and embed them in a table.
NEVER commit PR-only screenshots or recordings into the branch.
For non-UI changes, replace this table with one line explaining why (e.g. "N/A — docs/tooling only"). -->

| Before | After |
| --- | --- |
| ![Before](<!-- uploaded-image-url -->) | ![After](<!-- uploaded-image-url -->) |

## Verification

<!-- State the exact commands/checks you ran and what you observed ("Tests pass" alone is insufficient).
Keep tests added vs. executed and static checks vs. live runtime checks separate. -->

- **Static / lint checks**:
- **Tests run**:
- **Live local check** (`OpenLMS.app` or `http://localhost:3939`):
- **Not run / limitations**:

## Changelog

<!-- One present-tense user-facing line starting with `Added:`, `Changed:`, `Fixed:`, or `Removed:`,
or `none` for internal-only changes (docs, CI, tests, refactors). -->

## Checklist

- [ ] Scoped to one problem or cohesive feature
- [ ] Focused tests added/updated (or `Verification` explains why not)
- [ ] UI changes include before/after screenshots in a Markdown table (uploaded, not committed)
- [ ] No local runtime/config artifacts (`config/*.yml`, `.bundle/`, `public/dist/`, logs) staged
- [ ] Relevant docs (`OPENLMS.md`, `CONTRIBUTING.md`, `AGENTS.md`) updated if behavior or workflow changed

<!-- If an AI agent wrote or assisted with this PR, end with the model and harness, e.g.:
Created with <Model> in <Harness>. -->
