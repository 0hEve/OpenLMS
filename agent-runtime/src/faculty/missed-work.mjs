// Wakes a course's professor when the learner misses work: an assignment whose
// due date passed with nothing handed in (Canvas's `missing` flag, so excused
// and graded work never counts). It checks once a night, an hour before the
// dream, so the professor re-plans first and the dream then folds that into
// memory. A check missed while the Mac was off or asleep runs on the next
// check, at startup included. Nothing missed, or nothing new since the last
// check, wakes no one.
import { DEFAULT_DREAM_HOUR, dreamSlot, updateCourseMetadata } from "../../../faculty/src/index.mjs";

export const CHECK_LEAD_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** The latest check time at or before `now`: CHECK_LEAD_MS before the dream hour (local time). */
export function checkSlot(now, hour) {
  return new Date(dreamSlot(new Date(now.getTime() + CHECK_LEAD_MS), hour).getTime() - CHECK_LEAD_MS);
}

/**
 * @param {object} deps
 * @param {{ paginate(path: string, query?: object): Promise<object[]> }} deps.canvas  Canvas API as the AI professor
 */
export function createMissedWorkCheck({ professors, canvas, dreamHour, log = () => {}, now = () => new Date() }) {
  async function missedIn(courseId) {
    const [submissions, enrollments] = await Promise.all([
      canvas.paginate(`/courses/${courseId}/students/submissions`, { student_ids: ["all"], include: ["assignment"] }),
      canvas.paginate(`/courses/${courseId}/enrollments`, { type: ["StudentEnrollment"] }),
    ]);
    const missed = submissions
      .filter((s) => s.missing && !s.excused)
      .map((s) => ({ assignment_id: s.assignment_id, name: s.assignment?.name, due_at: s.assignment?.due_at }))
      .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)));
    const lastActivity = Math.max(0, ...enrollments.map((e) => Date.parse(e.last_activity_at) || 0));
    return { missed, lastActivityAt: lastActivity ? new Date(lastActivity) : null };
  }

  async function checkCourse(ws, at) {
    const courseId = String(ws.courseId);
    const { missed, lastActivityAt } = await missedIn(courseId);
    const reported = new Set(ws.missedWork?.reported || []);
    const fresh = missed.filter((m) => !reported.has(m.assignment_id));
    // Remember what is missing now: work the professor reschedules and the learner misses again wakes it again.
    const saved = professors.load(courseId);
    if (saved) updateCourseMetadata(saved, { missedWork: { checkedAt: at.toISOString(), reported: missed.map((m) => m.assignment_id) } });
    if (!fresh.length) return null;

    const daysAway = lastActivityAt ? Math.floor((at - lastActivityAt) / DAY_MS) : null;
    const names = fresh.map((m) => `"${m.name}"`).join(", ");
    log(`[missed-work] course ${courseId}: ${fresh.length} newly missed`);
    professors.dispatch(courseId, {
      type: "assignments.missed",
      title: `Missed ${fresh.length === 1 ? fresh[0].name : `${fresh.length} assignments`}`,
      summary: `Missed ${names}: the due date passed with nothing handed in.${missed.length > fresh.length ? ` ${missed.length} assignments are missing in all.` : ""}`,
      payload: { missed, newly_missed: fresh.map((m) => m.assignment_id), days_since_activity: daysAway },
    });
    return { courseId, missed: fresh.map((m) => m.assignment_id) };
  }

  return {
    /** Check each open course whose nightly check is due; wake its professor only for newly missed work. */
    async tick() {
      const at = now();
      const h = Number(dreamHour());
      const slot = checkSlot(at, Number.isInteger(h) && h >= 0 && h <= 23 ? h : DEFAULT_DREAM_HOUR);
      const woken = [];
      for (const ws of professors.listCourses()) {
        if (Date.parse(ws.missedWork?.checkedAt) >= slot.getTime()) continue;
        try {
          const result = await checkCourse(ws, at);
          if (result) woken.push(result);
        } catch (error) {
          // Canvas down or restarting: the course stays due and the next check retries.
          log(`[missed-work] course ${ws.courseId}: ${error.message}`);
        }
      }
      return woken;
    },
  };
}
