---
name: rolling-horizon
description: Keep ~4 weeks of unfinished work and calendar sessions ahead of the learner.
audience: course
---

# Rolling-Horizon Course Authoring (Course Professor)

Use this playbook when building tasks from your build plan or topping up the rolling ~4-week buffer. The buffer is the learner's unfinished work, not the calendar: each time they finish something, the event prompt shows the buffer shrink. Do not wait for the last authored day.

You plan, then build. When the buffer runs low, add the next items to your build plan with `faculty_course_update({ add_tasks })`. OpenLMS then wakes you with `course.build` turns until no task is open: build the next tasks in order and close each with `done_tasks` as soon as it is published.

How the course is laid out in Canvas (modules, pages, assignments, quizzes, files, the front page, assignment groups and weights) is yours to decide. Hold every unit to the Course Design Standard in your instructions.

## What OpenLMS needs from you
- **Due dates:** give every assignment and quiz a `due_at` in the learner's study slots, in the order they should do it. OpenLMS measures the work ahead of the learner from these dates.
- **Study sessions:** put the sessions in the learner's weekly slots with `create_calendar_event`.
- **Answers:** write the mark scheme or worked solutions for everything you set in `solution_keys/` as you author it. Decide when the learner gets them: now with `upload_file(publish_solutions: true)`, or after grading with `release_after_assignment_id`. Never by accident before they attempt the work.
- **Progress:** close each task with `faculty_course_update({ done_tasks: ["t3"] })` as soon as it is published, and drop tasks the learner no longer needs with `drop_tasks`. When the last open task is done, record `authored_through`.
- **Completion:** author only what the learner still needs. Once the syllabus is covered and they have shown mastery, call `faculty_course_update({ course_complete: true })`; once every module is finished and graded, close the course with `faculty_complete_course({ evidence })`.
- **Memory:** log what you learned about the learner in a `memory/` note linked from `MEMORY.md`.

End your turn with a short report: what the learner can start on now, and anything you need from them.
