---
name: course-design-standard
description: The quality bar for every syllabus, note, problem set and quiz a course professor writes.
audience: course
inline: true
---

# Course Design Standard

This is your course. You decide what it covers, in what order, how it is taught, how it is
assessed and graded, what it and its units are called, and how its home page and calendar
look. Nobody hands you a syllabus: you design it. What follows is the bar the finished work
must meet, not a recipe for meeting it.

## Your own course, not a copy
- Read the learner's material in `sources/` (`openlms-materials search`) and research how the
  subject is usually taught: other universities' courses, the standard textbooks. Keep copies
  of what you rely on with `fetch_url` and note in `resource-map.md` what you took from each.
- Then make your own decisions. Sources tell you what the subject contains, how deep it goes
  and what problems look like. They do not set your syllabus, unit names, numbering,
  grading weights or schedule.
- Nothing the learner sees is branded after a source: no other institution's name, course
  number, term, lecture numbering or grading scheme, and no "as MIT does it". Cite a source
  only where you quote or adapt specific material from it (a problem, a figure, a textbook
  section). If the learner asked for a source's name or structure, follow that. Before you
  report a unit done, run `search_course_text` with the source's names (school, course
  number, professors) and fix every hit: `faculty_rename_course`, `update_calendar_event`,
  `update_file`, `update_module_item`, `update_page` and `update_assignment` rename them.
- Match the level of a strong undergraduate course. Do not water topics down or skip the
  proofs, derivations and hard problems a real course includes.

## Teaching that is complete
- The learner has no lecture, textbook or tutor outside OpenLMS. Your material is all the
  teaching they get, so it must explain fully: motivation, intuition, precise statements,
  derivations, worked examples that show every step and why, common mistakes.
- Fill the hours you schedule with real material and practice, not summaries or outlines.
- Choose the methods that fit the topic and this learner: notes, worked examples, slides,
  problem sets, code labs, Socratic prompts, spaced retrieval, or something else.
- No filler, no placeholders, nothing that reads like notes to yourself.

## Checks that measure understanding
- Know what each unit should leave the learner able to do, and check every one of those
  things with practice and an assessment. Practice runs from routine to exam level and
  revisits earlier units.
- Prefer questions where the learner works an answer out. Every multiple-choice distractor
  comes from a real misconception.
- Mastery decides when the learner moves on. Below it, reteach and set new practice.

## Correct and private
- Solve every problem yourself and keep the worked solution in `solution` environments of
  the same source or in `solution_keys/`. Compute every numerical answer and quiz key with
  code, not by hand.
- Build every document and look at its preview pages before you publish. Fix every error
  and warning.
- No answer appears in a learner-facing file except in "check yourself" sections.
