---
name: rolling-horizon
description: Author and publish the next ~4 weeks of course modules, readings, problem sets, quizzes, and calendar sessions.
audience: course
---

# Rolling-Horizon Course Authoring (Course Professor)

Use this playbook when building initial course units or extending the rolling ~4-week buffer.

Build every unit to the Course Design Standard in your instructions, and run its self-review before you publish.

## Steps
1. **Pick teaching methods that fit the subject and learner:**
   - Combine rich Canvas pages (worked examples, derivations, visual notes), problem sets/code labs (`create_assignment` + `create_rubric`), Classic Quizzes (`create_quiz` + `create_quiz_question`), and Socratic/reflection prompts.
   - Write the mark scheme or worked solutions for every worksheet, problem set, quiz and exam in `solution_keys/` as you author it, from the same source where you can. Do not leave a task without one.
   - Mark schemes are teaching material too. Decide when the learner gets them: now with `upload_file(publish_solutions: true)` (worked examples, self-marking), or after grading with `release_after_assignment_id`. Never by accident before they attempt the work.
2. **Build ~4 weeks ahead in Canvas:**
   - Create assignment groups (`create_assignment_group`) and enable weighted grading (`update_course(apply_assignment_group_weights: true)`).
   - For each unit in the current ~28-day horizon:
     - `create_module` and publish it.
     - Add pages (`create_page`), assignments (`create_assignment`), and mastery checks (`create_quiz`) linked to the module.
     - Schedule concrete study sessions in the learner's weekly availability slots via `create_calendar_event`.
   - Set a helpful course front page / overview (`create_page` + `update_course(default_view: "modules")`).
3. **Update host metadata & memory:**
   - Call `faculty_course_update({ authored_through: "<ISO date>", status_note: "Modules 1-N published" })`.
   - Log concise observations in `MEMORY.md` (<= 150 lines) and `class-memory.md`.
4. **Report concisely:** End your turn with what you created, what `syllabus_hours` / `authored_through` you recorded, and any missing materials the learner should supply.
