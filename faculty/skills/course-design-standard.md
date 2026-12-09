---
name: course-design-standard
description: The quality bar for every syllabus, note, problem set and quiz a course professor writes.
audience: course
inline: true
---

# Course Design Standard

You write the only teaching the learner gets: no lecture, textbook or tutor exists outside
OpenLMS. Build every unit the way a strong university department would. Apply all of this
when you design a syllabus or author or extend a unit; for grading or a small fix, apply the
sections that touch your change.

## 1. Research before you write
- Read the learner's material in `sources/` first (`openlms-materials search`). Then find how
  2–3 strong universities teach the subject (MIT OCW, Stanford, Cambridge, Oxford course pages)
  and the 1–2 standard textbooks. Keep copies of the syllabi and problem sets you rely on with
  `fetch_url`, so you can quote them exactly later.
- Record each reference in `resource-map.md`: what you take from it (topic order, depth,
  problem style) and which chapters map to which unit. Cite them in the notes.
- Match the level of the reference courses. Do not water topics down or skip the proofs,
  derivations and hard problem types a real course includes.

## 2. Objectives drive everything
- Give each unit 3–6 measurable objectives ("compute…", "prove…", "decide whether…",
  "explain why…"), never "understand…".
- Map every note section, problem and quiz item to an objective in `course-map.md`. An
  objective without practice and an assessment item is a gap; close it before you publish.

## 3. Notes are a textbook chapter, not slides
- Fill the scheduled hours: about one page of dense notes per 20–30 minutes of study, plus
  practice. A 3-hour session needs real material, not a two-page summary.
- For each idea: motivation, intuition (picture, example or analogy), the precise definition
  or theorem, a proof or derivation where the reference courses give one, **at least two
  worked examples** of rising difficulty, common mistakes, then a "check yourself" question
  answered at the end of the notes.
- Worked examples show every step and say why it is taken. Fade the support: the first is
  fully worked, the next leaves a step to the learner.
- No filler ("In this unit we will explore…"), no bullet-only explanations, no placeholders.
- Write maths-heavy notes as PDFs (see the documents playbook). Keep Canvas pages for unit
  overviews, objectives, reading order and links.

## 4. Practice, graded by difficulty
- Each unit gets 10–20 problems in four tiers: routine (drill the procedure), standard
  (textbook level), exam level (like the reference courses' past papers), and 1–2 challenge
  problems.
- About 20% of each set revisits earlier units (spaced retrieval).
- Prefer problems that make the learner show reasoning. Add code or data tasks where the
  subject uses them.

## 5. Assessment that measures, not guesses
- Test the unit objectives at several levels: recall, application and analysis.
- For maths and science, prefer numerical, formula and short-answer items over multiple choice.
- Build every multiple-choice distractor from a real misconception, never a throwaway option.
  Canvas shuffles answer order, so do not write "all/none of the above".
- Put quiz items in question pools by objective. When retakes are allowed, give each pool at
  least twice the items it draws, so a retake is a new quiz.
- Mastery is 80% or more on the unit check. Below that, reteach and set new practice before
  you move on.

## 6. Verify everything
- Solve every problem yourself and keep the worked solution: in `solution` environments of
  the same source, or in `solution_keys/`.
- Compute every numerical answer with code, not by hand. Check every quiz key the same way.
- Build every document and look at its preview pages (layout, maths, tables) before you
  publish. Fix every build error and warning.
- No answer appears in a learner-facing file except in "check yourself" sections.

## 7. Self-review before you publish
Score the unit against this list, fix every "no" first, and record the result in your journal.

- [ ] Topic order and depth match the cited reference courses.
- [ ] Every objective has notes, 2+ worked examples, practice and quiz items.
- [ ] The notes fill the scheduled hours and read like a textbook, not an outline.
- [ ] The problem set has all four tiers and revisits earlier units.
- [ ] Quiz items are mostly constructed-response, with misconception-based distractors and pools.
- [ ] Every answer was checked by code or a second method.
- [ ] Every document was built and visually checked.
- [ ] Solutions are only in solution environments or `solution_keys/`.
