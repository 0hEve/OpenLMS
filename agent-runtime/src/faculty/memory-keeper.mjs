// Keeps the faculty's memory usable as it grows. Every few minutes it checks
// whether a dream is due: once a night at the learner's chosen hour (Settings >
// AI Providers), or sooner when the cap moved part of an index into
// `memory/_overflow/`. Courses dream first, then the Dean, who reads what the
// courses now know. Live work comes first: an agent dreams only after it has
// been quiet for a while, and a turn that arrives mid-dream pauses it
// (professors.dream) until the agent is quiet again.
import {
  DEFAULT_DREAM_HOUR,
  evaluateCourseDreamDue,
  evaluateDeanDreamDue,
  provisionFacultyRoot,
} from "../../../faculty/src/index.mjs";
import { DEAN_LANE } from "./professors.mjs";

const MINUTE_MS = 60_000;
// How long an agent must have been idle before it dreams (or resumes a paused dream).
export const QUIET_MS = 10 * MINUTE_MS;

export function createMemoryKeeper({ config, runs, professors, missedWork = null, dreamHour = () => DEFAULT_DREAM_HOUR, quietMs = QUIET_MS, log = () => {}, now = () => new Date() }) {
  let timer = null;
  let firstTimer = null;

  // Quiet: no run on the agent's lanes is queued or running, and none of the learner's finished within `quietMs`.
  function quiet(lane) {
    const cutoff = now().getTime() - quietMs;
    return runs.list().every((r) => {
      if (r.lane !== lane && !r.lane?.startsWith(`${lane}:`)) return true;
      return Boolean(r.finishedAt) && (r.memory || Date.parse(r.finishedAt) <= cutoff);
    });
  }

  async function dream(target, label, due) {
    log(`[memory] dreaming ${label} (${due.reason})`);
    const result = await professors.dream(target).catch((error) => {
      log(`[memory] dream ${label} failed: ${error.message}`);
      return null;
    });
    const outcome = result?.dreamResult || result;
    if (outcome?.paused) log(`[memory] ${label}: dream paused for live work, resumes once quiet`);
    if (outcome?.rejected) log(`[memory] ${label}: dream undone, it lost ${outcome.factCheck.lost.length} fact(s) even after a repair turn`);
    return { target: label, result };
  }

  return {
    /** Dream for every agent that is due and quiet. Courses first: the Dean reads what they now know. */
    async tick() {
      const h = Number(dreamHour());
      const options = () => ({ now: now(), hour: Number.isInteger(h) && h >= 0 && h <= 23 ? h : DEFAULT_DREAM_HOUR });
      const results = [];
      for (const { courseId } of professors.listCourses()) {
        const ws = professors.load(courseId);
        if (!ws || !quiet(`course-${courseId}`)) continue;
        const due = evaluateCourseDreamDue(ws, options());
        if (due.due) results.push(await dream({ kind: "course", courseId }, `course-${courseId}`, due));
      }
      if (quiet(DEAN_LANE)) {
        const root = provisionFacultyRoot({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome, initGit: true });
        const due = evaluateDeanDreamDue(root, options());
        if (due.due) results.push(await dream({ kind: "dean" }, "dean", due));
      }
      return results;
    },

    start({ intervalMs = 5 * MINUTE_MS, firstCheckMs = 2 * MINUTE_MS } = {}) {
      if (timer) return;
      let ticking = false;
      // A long dream outlasts the interval: never stack checks.
      const run = () => {
        if (ticking) return;
        ticking = true;
        // Missed work first: its check runs an hour before the dream, so the professor re-plans before memory is folded.
        Promise.resolve(missedWork?.tick())
          .catch((error) => log(`[missed-work] check failed: ${error.message}`))
          .then(() => this.tick())
          .catch((error) => log(`[memory] check failed: ${error.message}`))
          .finally(() => {
            ticking = false;
          });
      };
      firstTimer = setTimeout(run, firstCheckMs);
      timer = setInterval(run, intervalMs);
      firstTimer.unref?.();
      timer.unref?.();
    },

    stop() {
      clearTimeout(firstTimer);
      clearInterval(timer);
      timer = firstTimer = null;
    },
  };
}
