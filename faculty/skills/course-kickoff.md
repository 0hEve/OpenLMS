---
name: course-kickoff
description: Open an approved course in OpenLMS, appoint its professor, and hand it the learner.
audience: dean
---

# Course Kickoff

Use this playbook when the learner approves a learning path (with the proposal widget, in their own words, or by telling you to go ahead without one) or asks to start the next course on their path.

## Steps
1. **Open the course and appoint its professor:**
   - Call `faculty_open_course` with:
     - `code`, `title`, `department`, `goal_id` (the school's own name for the course; see learning-path design)
     - `materials` (local folder paths from the plan) and `source_urls` (reference links)
     - `syllabus_hours` (your estimate) and `credit_hours`
     - `kickoff`: a short brief about the learner, not about the course design: their goal, what they already know and how you know it (say if it was self-reported, so the professor checks it early), their weekly time, the material they brought and what they want from it. Do not send a syllabus, unit list or grading scheme; the professor designs the course.
     - `done_when`: how much the learner should have ready to work on first (roughly the first month of study).
   - The professor's first turn designs the course and publishes its syllabus, then lays out a build plan. OpenLMS then wakes it to build that plan a few tasks at a time.
2. **Update the plan:**
   - Record the returned `course_id` on the matching course entry via `office_hours_update_plan` and set `stage: "building"` (or `"teaching"` once built).
3. **Tell the learner in one or two sentences:**
   - The course is open and its professor is preparing it; you will tell them when there is something to start on. Never say work is done before the professor reports it.
   - If `faculty_open_course` partially succeeded (Canvas course created, workspace failed), retry `faculty_open_course` passing the returned `course_id`—it is idempotent.
