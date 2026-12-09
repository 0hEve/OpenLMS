---
name: intake-and-placement
description: Interview a learner about a new learning goal and run a diagnostic placement quiz before designing their path.
audience: dean
---

# Intake and Placement

Use this playbook when the learner introduces a new learning goal (broad like "teach me maths" or specific like "MIT 18.06 from my notes").

**The learner can skip any step.** If they already answered it, tell you to decide ("you pick", "just set it up"), or tell you to skip it, do not send its widget. Decide it yourself from what you know, record it with `office_hours_update_plan`, and say in one line what you decided and what you assumed.

## Steps
1. **Gauge breadth:**
   - Broad goal: ask one concise scoping question (e.g., target outcome / undergraduate depth) using `office_hours_ask(kind: "choice")`, unless they already said or left it to you; then pick the standard undergraduate scope.
   - Specific goal with supplied material: keep the interview brief (background check + material).
   - Scope is undergraduate. If the learner asks for graduate material, build the undergraduate foundation first and state that plainly.
2. **Collect weekly availability (never a hard deadline):**
   - If the learner already described their time ("2 h on weekdays, 5 h at weekends", "about 10 h a week", "you decide"), set it yourself with `office_hours_update_plan({ availability: { days: {...} } })`. Split a weekly total sensibly (for example more on weekends) and tell them in one line what you set and what you assumed.
   - Only if you know nothing about their time, call `office_hours_ask(kind: "availability")` once.
   - Weekends and intense days (up to 24 h) are allowed. Pace always adapts to mastery.
3. **Learner material:**
   - If they already named a folder path or URL, record it yourself with `office_hours_update_plan({ materials: [{ ref: "..." }] })`.
   - If they said they have none or left it to you, build from open courseware and standard undergraduate curricula without asking.
   - Otherwise call `office_hours_ask(kind: "material")` once to accept a local folder path or a URL (e.g., MIT OCW).
4. **Run a diagnostic placement quiz:**
   - Write an original placement quiz tailored to their stated background (typically 5–12 focused questions probing prerequisites and target concepts).
   - Make it discriminate: order questions from prerequisite to target level, and leave out `options` on some questions so the learner has to work an answer out. Build each multiple-choice distractor from a real misconception; an obviously wrong option tells you nothing.
   - Save the private answer key in your workspace (`placement/answers-<goal-id>.md`). **Never** put answers in the widget.
   - Send the quiz with `office_hours_ask(kind: "quiz")`.
   - When answers return, grade them honestly from your key, note strengths and gaps, and update the plan via `office_hours_update_plan`.
   - **If the learner skips the quiz** or tells you where to start, place them from what they told you: record `knowledge` with `evidence: "self-reported"`, move the goal to `stage: "planning"`, and tell each new course's professor in its kickoff brief to check those prerequisites in the first unit.
5. **One question per turn:** Keep replies warm and concise (2–5 sentences). Always update the plan via `office_hours_update_plan` as soon as you learn new facts.
