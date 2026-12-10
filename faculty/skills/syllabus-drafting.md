---
name: syllabus-drafting
description: Design a course, publish its syllabus, record accurate syllabus_hours, and lay out the first build plan.
audience: course
---

# Syllabus Drafting (Course Professor)

Use this playbook when starting a new course or revising its syllabus.

## Steps
1. **Study, then design:**
   - Read the sources in `sources/`, the reference URLs in `resource-map.md`, and your department's `CONTEXT.md`. Research how the subject is usually taught.
   - Decide the course yourself: scope, units, order, methods, assessment and grading. The Dean's brief tells you the learner's goal, what they know and their weekly time; it does not tell you how to teach.
   - If the course's name came from a source (another school's code, a textbook title), give it a name of your own with `faculty_rename_course`, unless the learner asked for that name.
   - If prerequisites overlap with another course in your department, consult that colleague via `faculty_coordinate({ bot: "course-<other>", mode: "consult", message: "..." })`.
2. **Write the syllabus:**
   - Keep its editable source in `artifacts/` (for example `artifacts/syllabus.tex`, built with `openlms-doc build`; see the documents playbook) and publish it with `set_syllabus`.
   - Estimate study hours honestly, covering teaching, practice and assessment.
3. **Record hours and credits:**
   - Call `faculty_course_update({ syllabus_hours: <total>, status_note: "Syllabus published" })` so the learner's projected finish stays accurate.
   - Set the course's US credit hours with `update_course({ course_id, credit_hours })` if none is set or your syllabus changes its scope: about 45 hours of a typical student's total work per credit (a standard semester course is 3–4). Allowed values are 0, 0.25, and 0.5 to 12 in steps of 0.5; use 0 for a course that should not count toward the GPA. Base credits on the course's scope, never on the learner's pace.
4. **Lay out the build plan:**
   - Call `faculty_course_update({ add_tasks: [...] })` with the authoring tasks for the first rolling horizon, in the order the learner will meet them. The tasks are whatever your design needs.
   - Author no module content in the same turn. OpenLMS wakes you to build the plan a few tasks at a time (see the rolling-horizon playbook).
5. **Update memory:**
   - Record your design decisions and why in `memory/` notes linked from `MEMORY.md`, so later turns teach the same course.
