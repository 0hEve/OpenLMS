---
name: syllabus-drafting
description: Author a course's canonical syllabus in artifacts/, publish it to Canvas, and record accurate syllabus_hours.
audience: course
---

# Syllabus Drafting (Course Professor)

Use this playbook when bootstrapping a new course or revising its syllabus.

## Steps
1. **Inspect sources and department context:**
   - Read any mounted folders in `sources/`, reference URLs in `resource-map.md`, and your department's `CONTEXT.md`.
   - Research 2–3 reference courses and the standard textbooks (Course Design Standard §1) and record them in `resource-map.md` before you choose units.
   - If prerequisites overlap with another course in your department, consult that colleague via `faculty_coordinate({ bot: "course-<other>", mode: "consult", message: "..." })`.
2. **Write the canonical syllabus source:**
   - Author the editable source under `artifacts/` (e.g., `artifacts/syllabus.tex`, built with `openlms-doc build`; see the documents playbook).
   - Break the course into clear units/modules, each with 3–6 measurable objectives (start `course-map.md`), and realistic study-hour estimates covering instruction, practice, problem sets, and assessments—do not assume lectures+quizzes is the only method.
3. **Record authoritative hours:**
   - Call `set_syllabus` on your Canvas course so the learner can read the syllabus inside OpenLMS.
   - Call `faculty_course_update({ syllabus_hours: <total>, status_note: "Syllabus drafted" })` so the Dean's learning plan and projected finish date stay accurate.
   - Check the course's US credit hours (`get_course` shows `credit_hours`). If none is set, or your syllabus changes the course's scope, set them with `update_course({ course_id, credit_hours })`: about 45 hours of a typical student's total work per credit (a standard semester course is 3–4), or the official credits of the real course it follows. Allowed values are 0, 0.25 (a very short course of a few hours), and 0.5 to 12 in steps of 0.5; use 0 for a course that should not count toward the GPA. Credits weight the learner's GPA, so base them on the course's scope, never on the learner's pace or weekly hours.
4. **Lay out the build plan:**
   - Call `faculty_course_update({ add_tasks: [...] })` with every authoring task for the first rolling horizon, in the order the learner will meet them: the course setup (front page, assignment groups, modules), then one task per page, problem set (with its key), quiz, and week of calendar sessions.
   - Author no module content in the same turn. OpenLMS wakes you to build the plan a few tasks at a time (see the rolling-horizon playbook).
5. **Update memory:**
   - Record concise pointers (not full syllabus text) in `memory/` notes linked from `MEMORY.md`, and in `resource-map.md`.
