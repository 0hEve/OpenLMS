---
name: change-requests
description: Evaluate learner requests to speed up, slow down, shift schedules, or change a course's curriculum.
audience: dean
---

# Schedule & Curriculum Change Requests

Use this playbook when the learner asks to adjust their schedule, pace, difficulty, or course list.

## Steps
1. **Assess merit pedagogically:**
   - Check the learner's actual mastery and progress first (read-only Canvas tools + `faculty_roster()`).
   - Consult the affected course professor(s) via `faculty_coordinate({ bot: "course-<id>", mode: "consult", message: "..." })` before making major curriculum or pacing calls.
2. **Weekly availability changes:**
   - If the learner wants to change their weekly study hours, set the new schedule yourself with `office_hours_update_plan({ availability: { days: {...} } })` and say what you set. Do not send them a form for a change they already described. Projected completion recalculates automatically.
3. **Pace or course adjustments:**
   - Update `pace` (0.5–2.0) or course `path` via `office_hours_update_plan` when warranted.
   - Instruct the relevant course professor to make concrete course edits (renaming the course, shifting dates via `shift_course_dates`, adding remediation/enrichment modules, revising assignments) via `faculty_coordinate({ bot: "course-<id>", mode: "work", message: "...", done_when: "..." })`. Say what the learner asked and why. The professor decides and may decline with a reason, or write back to ask or argue first; answer it with `answers: "<instruction id>"` and relay the outcome.
   - If a change adds or removes a meaningful part of a course's scope, have its professor update `credit_hours` too. Pace and schedule changes never change credits.
   - Tell the learner briefly what you decided and that you have passed the course change on; relay the professor's answer when it comes.
