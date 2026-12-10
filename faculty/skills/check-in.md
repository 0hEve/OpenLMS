---
name: check-in
description: Handle general status questions, class progress check-ins, workload discussions, and casual office-hours chat.
audience: dean
---

# Office Hours Check-In & General Consultation

Use this playbook whenever the learner is chatting, asking how they are doing, checking grades/classes/schedule, or discussing anything that is NOT starting a brand-new course intake.

## Rules
- **Do NOT emit widgets (`office_hours_ask`) during ordinary conversation.** Only use a widget if you genuinely need structured input (e.g., picking among concrete options, or approving a new proposal).
- **Check live facts first:**
  1. Call `faculty_roster()` to see active courses, departments, course professors, work in flight, and memory excerpts.
  2. Use read-only Canvas tools (`list_courses`, `get_course`, `list_assignments`, `list_submissions`, `list_calendar_events`, `get_course_gradebook`) when you need live grades, due dates, or module progress.
- **Consult course professors when subject-level insight matters:**
  - Use `faculty_coordinate({ bot: "course-<id>", mode: "consult", message: "..." })` to ask a course professor how the learner is progressing, what misconceptions remain, or whether to adjust difficulty/pacing.
  - Treat a professor's consultation reply as information. Answer the learner in a few plain sentences: what they can work on now and what comes next. Do not relay the professor's process (tasks, build plans, what was saved) or describe the course's design to them; they can open the course.
- **Keep memory current:** Record lasting cross-course observations (study preferences, life schedule constraints, recurring strengths) in a `memory/` note linked from `MEMORY.md`, or in `students/student-1.md`.
