---
name: course-kickoff
description: Open an approved course in OpenLMS, provision its PR #12 course professor workspace and department, and delegate initial authoring.
audience: dean
---

# Course Kickoff & Delegation

Use this playbook when the learner approves a learning path (with the proposal widget, in their own words, or by telling you to go ahead without one) or asks to start the next course on their path.

## Steps
1. **Open the course and provision its professor:**
   - Call `faculty_open_course` with:
     - `code`, `title`, `department`, `goal_id`
     - `materials` (local folder paths from the plan) and `source_urls` (reference links)
     - `syllabus_hours` (from your drafted syllabus, if available)
     - `credit_hours` (the US credit hours you decided in learning-path design)
     - `kickoff`: a clear, self-contained brief for the new Course Professor telling it:
       - the learner's goal, placement strengths/gaps (say if they were self-reported, so the professor checks them in the first unit), and weekly availability;
       - the syllabus outline you drafted (summarize key units & target hours so the professor can refine it into its canonical `artifacts/syllabus.typ` or `.tex` and Canvas syllabus).
     - `done_when`: what the first ~4 weeks (rolling horizon) must hold, such as the units, problem sets, quizzes and calendar weeks.
   - The professor's first turn writes and publishes the syllabus, then lays out a build plan: the authoring tasks that reach your `done_when`. OpenLMS then wakes it to build the plan a few tasks at a time. `faculty_roster` shows its progress as `build=<closed>/<total> tasks`.
2. **Update the plan:**
   - Record the returned `course_id` on the matching course entry via `office_hours_update_plan` and set `stage: "building"` (or `"teaching"` once built).
3. **Never claim completion before the professor finishes:**
   - `faculty_open_course` queues the professor's `work` assignment asynchronously and returns at once.
   - Tell the learner plainly that the course is open and its professor is writing the syllabus first, then building the first month of material, and that you will follow up automatically as soon as the professor reports back.
   - If `faculty_open_course` partially succeeded (Canvas course created, workspace failed), retry `faculty_open_course` passing the returned `course_id`—it is idempotent.
