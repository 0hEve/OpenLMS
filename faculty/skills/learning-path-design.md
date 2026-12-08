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
   - Save shared department conventions/prerequisites in `departments/<slug>/CONTEXT.md` as appropriate.
3. **Update the plan:**
   - Call `office_hours_update_plan` with the goal's `path` (including `syllabus_hours` for every open course) and `stage: "proposed"`.
   - OpenLMS automatically computes the projected finish date from `syllabus_hours`, weekly availability, and pace once every open course has `syllabus_hours`.
4. **Present the proposal:**
   - Call `office_hours_ask(kind: "proposal", courses: [...])` so the learner can approve or request changes.
   - Only open courses in OpenLMS **after** the learner approves.
