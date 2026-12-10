---
name: documents
description: Write notes, problem sets, exams, slides and Word worksheets as LaTeX or Markdown, build them offline with openlms-doc, check them, and search the learner's materials with openlms-materials.
audience: course
---

# Course Documents (Course Professor)

Your shell has no network. Everything below works offline from a TeX cache, Pandoc and a Python with numpy, scipy, sympy and matplotlib.

## Write
- One editable source per deliverable in `artifacts/`: `.tex` for notes, problem sets, exams and slides; `.md` for worksheets the learner should edit in Word.
- Notes, problem sets and exams: `\documentclass{openlms}`. It gives `\course{...}`, theorem/definition/example environments, a `keyidea` box, `\begin{problem}[4]` (shows "(4 marks)") and `\begin{solution}`.
- Put worked answers in `solution` environments in the same file. The learner copy drops them, and the answer key shows them. Use the `openlms` class for anything that has answers: other classes (such as `exam` with `\printanswers`) are not checked for leaks.
- Slides: `\documentclass[aspectratio=169]{beamer}` with `\usetheme{openlms}`. Add the `handout` class option for a printable copy.
- Figures: TikZ, pgfplots, circuitikz or chemfig. For data plots, run `python3` with matplotlib, save a PDF or PNG next to the source and `\includegraphics` it.
- Packages that are cached include amsmath, mathtools, physics, siunitx, bm, cancel, tikz, pgfplots, circuitikz, chemfig, listings, algorithm2e, tcolorbox, booktabs and beamer. A package that is not cached fails with `missingFiles`. Use another package; do not try to download one.

## Build and check
```
openlms-doc build artifacts/week3-notes.tex              # learner copy -> artifacts/build/week3-notes.pdf
openlms-doc build artifacts/week3-notes.tex --solutions  # answer key  -> solution_keys/build/week3-notes-solutions.pdf
openlms-doc build artifacts/worksheet.md --docx          # PDF + Word (Markdown only; equations stay real Word equations)
pdftoppm -png -r 110 -f 4 -l 5 artifacts/build/week3-notes.pdf artifacts/build/preview/p   # zoom into pages 4-5
```
- The report is JSON. Fix every item in `errors`. Fix `warnings` too: `undefined` means a broken `\ref` or citation, and `overfull` means content runs past the margin at that source line.
- Look at the `preview` contact sheet with your image tool before you publish. Check for clipped figures, empty pages and tables that run off the page. Zoom into single pages with `pdftoppm`.
- Answer keys are stamped OPENLMS-PRIVATE-SOLUTIONS and go to `solution_keys/build/`. Never copy them into `artifacts/`, and release them only after the assignment is graded.
- Publish only files from `artifacts/build/`. Give Word files a PDF beside them, because PDF is what the learner reads and annotates in OpenLMS.

## Search the learner's materials
```
openlms-materials search 'eigen(value|vector)' -i        # all of ./sources: PDF, Word, slides, EPUB, notebooks, text
openlms-materials search 'Stokes' sources/calc -C 2      # one folder, with context
openlms-materials show sources/calc/stewart.pdf --pages 412-414
```
- Hits read `file#page=N` for PDFs and `file:line` for text, so cite the page you used.
- Use this, not plain `rg`/Grep, on `sources/`: those folders are links, and plain search tools skip them in the sandbox.
- A file listed as having no text layer is a scan. Render its pages with `pdftoppm -png -r 110 -f N -l N file out` and read the images.

## Design the course home page
- The home page is the first thing the learner sees in your course. Design it with `set_course_home`: a laid-out HTML page (inline styles, flex and grid, tables, images), not a list of links. A week calendar, unit cards, what to do next: your call.
- Draw diagrams and illustrations as PNG or SVG files (TikZ, matplotlib), upload them with `upload_file` and show them with `<img>`.
- Call it again when the schedule moves on, so the page stays current.
