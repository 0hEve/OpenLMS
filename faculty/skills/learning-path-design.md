---
name: learning-path-design
description: Turn placement results into a syllabus-backed course sequence and present a proposal for approval.
audience: dean
---

# Learning Path Design

Use this playbook once you understand the learner's goal, prior knowledge, weekly availability, and any supplied materials.

## Steps
1. **Map the ordered course path:**
   - Order courses from prerequisites to the target goal.
   - Mark each course `placed` (already mastered — skip), `review` (partial gaps — compressed review), or `full` (complete undergraduate course).
   - Assign each course to an academic department (e.g., Mathematics, Computer Science, Physics).
2. **Draft syllabi before estimating hours:**
   - Never guess a completion date or total hours from thin air.
   - For every course not marked `placed`, draft a realistic undergraduate syllabus in your workspace (`syllabi/<course-code>.md`) grounded in standard curricula and any learner materials, and sum realistic study hours (`syllabus_hours`).
   - Decide each course's US credit hours (`credit_hours`, used to weight the learner's GPA) from the course's scope, not from the learner: about 45 hours of a typical student's total work per credit, so a standard semester course is 3–4. If the course follows a real one, use its official credits (for example, MIT units ÷ 3). Allowed values are 0, 0.25 (a very short course of a few hours), and 0.5 to 12 in steps of 0.5. Use 0 for courses that should not affect the GPA (quick refreshers, short reviews, diagnostic-only courses). Credits stay the same when placement compresses the course or the learner studies faster or slower. Keep credits consistent across the path, and record them in the syllabus draft.
   - Save shared department conventions/prerequisites in `departments/<slug>/CONTEXT.md` as appropriate.
3. **Update the plan:**
   - Call `office_hours_update_plan` with the goal's `path` (including `syllabus_hours` for every open course) and `stage: "proposed"`.
   - OpenLMS automatically computes the projected finish date from `syllabus_hours`, weekly availability, and pace once every open course has `syllabus_hours`.
4. **Present the proposal:**
   - Call `office_hours_ask(kind: "proposal", courses: [...])` so the learner can approve or request changes.
   - Only open courses in OpenLMS **after** the learner approves, with the widget or in their own words.
   - If the learner already told you to go ahead without reviewing ("just set it up", "start me"), skip the proposal: set `stage: "approved"`, list the path in a few lines with your main assumptions, and go straight to course kickoff. They can still ask for changes later.
