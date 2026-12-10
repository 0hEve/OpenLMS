---
name: learning-path-design
description: Turn placement results into an ordered course path with hour estimates and present it for approval.
audience: dean
---

# Learning Path Design

Use this playbook once you understand the learner's goal, prior knowledge, weekly availability, and any supplied materials.

## Steps
1. **Map the ordered course path:**
   - Order courses from prerequisites to the target goal.
   - Mark each course `placed` (already mastered — skip), `review` (partial gaps — compressed review), or `full` (complete undergraduate course).
   - Assign each course to an academic department (e.g., Mathematics, Computer Science, Physics).
   - Name each course as this school's own: a short department code and number you choose (such as `MECH 110`) and a plain title. Do not reuse a source's institution or course number (no `MIT 1.050`, no `18.06`) unless the learner asked for that name.
2. **Estimate, do not design:**
   - Each course's professor designs its syllabus. Your job is the path, not the courses.
   - For every course not marked `placed`, estimate realistic total study hours from its scope (`syllabus_hours`), so the learner sees a projected finish. The professor replaces your estimate once its syllabus is out.
   - Decide each course's US credit hours (`credit_hours`, used to weight the learner's GPA) from the course's scope: about 45 hours of a typical student's total work per credit, so a standard semester course is 3–4. Allowed values are 0, 0.25 (a very short course of a few hours), and 0.5 to 12 in steps of 0.5. Use 0 for courses that should not affect the GPA (quick refreshers, short reviews, diagnostic-only courses). Credits stay the same when placement compresses the course or the learner studies faster or slower.
   - Save shared department conventions/prerequisites in `departments/<slug>/CONTEXT.md` as appropriate.
3. **Update the plan:**
   - Call `office_hours_update_plan` with the goal's `path` (including `syllabus_hours` for every open course) and `stage: "proposed"`.
   - OpenLMS automatically computes the projected finish date from `syllabus_hours`, weekly availability, and pace once every open course has `syllabus_hours`.
4. **Present the proposal:**
   - Call `office_hours_ask(kind: "proposal", courses: [...])` so the learner can approve or request changes.
   - Only open courses in OpenLMS **after** the learner approves, with the widget or in their own words.
   - If the learner already told you to go ahead without reviewing ("just set it up", "start me"), skip the proposal: set `stage: "approved"`, list the path in a few lines with your main assumptions, and go straight to course kickoff. They can still ask for changes later.
