// Keeps the faculty's memory usable as it grows. After a faculty run, an
// over-cap MEMORY.md gets compacted. Every few minutes it checks whether a
// dream is due: once a night at the learner's chosen hour (Settings > AI
// Providers), for every course whose memory changed since its last dream, then
// for the Dean (who reads what the courses now know). Live work always comes
// first: a dream only starts once the agent has been quiet for a while, and a
// turn that arrives mid-dream pauses it (professors.memoryTask) until the agent
// is quiet again.
import path from "node:path";

import {
  DEFAULT_DREAM_HOUR,
  evaluateCourseDreamDue,
  evaluateDeanDreamDue,
  memoryStatus,
  provisionFacultyRoot,
} from "../../../faculty/src/index.mjs";
import { DEAN_LANE } from "./professors.mjs";

const MINUTE_MS = 60_000;
const CHECK_MS = 5 * MINUTE_MS;
// Give the app time to start before the first check.
const FIRST_CHECK_MS = 2 * MINUTE_MS;
// How long an agent must have been idle before it dreams (or resumes a paused dream).
export const QUIET_MS = 10 * MINUTE_MS;

export function createMemoryKeeper({
  config,
  runs,
  professors,
  dreamHour = () => DEFAULT_DREAM_HOUR,
  quietMs = QUIET_MS,
  log = () => {},
  now = () => new Date(),
}) {
  const inFlight = new Map();
  let timer = null;
  let firstTimer = null;

  const key = ({ kind, courseId }) => (kind === "dean" ? "dean" : `course-${courseId}`);

  /** One task per agent at a time; a second request while one runs joins it. */
  function once(target, task) {
    const id = `${key(target)}:${task}`;
    if (inFlight.has(id)) return inFlight.get(id);
    const job = professors
      .memoryTask(target, task)
      .catch((error) => {
        log(`[memory] ${task} ${key(target)} failed: ${error.message}`);
        return null;
      })
      .finally(() => inFlight.delete(id));
    inFlight.set(id, job);
    return job;
  }

  function memoryPath(target) {
    if (target.kind === "dean") return path.join(config.facultyRoot, "dean", "MEMORY.md");
    return professors.load(target.courseId)?.memoryPath || null;
  }

  const laneOf = (target) => (target.kind === "dean" ? DEAN_LANE : `course-${target.courseId}`);
  const onLane = (run, lane) => run.lane === lane || run.lane?.startsWith(`${lane}:`);

  // Ready to dream: no run queued or running, and none of the learner's finished within `quietMs`.
  function quiet(target) {
    const lane = laneOf(target);
    const cutoff = now().getTime() - quietMs;
    return runs.list().every((r) => {
      if (!onLane(r, lane)) return true;
      if (!r.finishedAt) return false;
      return r.memory || Date.parse(r.finishedAt) <= cutoff;
    });
  }

  function hour() {
    const h = Number(dreamHour());
    return Number.isInteger(h) && h >= 0 && h <= 23 ? h : DEFAULT_DREAM_HOUR;
  }

  function describe(target, result) {
    const dream = result?.dreamResult || result?.dream || result;
    if (dream?.paused) log(`[memory] ${key(target)}: dream paused for live work, resumes once quiet`);
    return result;
  }

  return {
    /** A faculty run finished and may have written memory: compact it if it is over the cap. */
    afterRun(target) {
      const file = memoryPath(target);
      if (!file || !memoryStatus(file).over) return null;
      log(`[memory] ${key(target)}: MEMORY.md over the cap, compacting`);
      return once(target, "compact");
    },

    /** Dream for every agent that is due and quiet. Courses first: the Dean reads what they now know. */
    async tick() {
      const results = [];
      const options = () => ({ now: now(), hour: hour() });
      for (const course of professors.listCourses()) {
        const target = { kind: "course", courseId: course.courseId };
        const ws = professors.load(course.courseId);
        if (!ws || !quiet(target)) continue;
        const due = evaluateCourseDreamDue(ws, options());
        if (!due.due) continue;
        log(`[memory] dreaming ${key(target)} (${due.reason}, ${due.pendingCount} new journal(s))`);
        results.push({ target: key(target), result: describe(target, await once(target, "dream")) });
      }
      const dean = { kind: "dean" };
      if (quiet(dean)) {
        const root = provisionFacultyRoot({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome, initGit: true });
        const due = evaluateDeanDreamDue(root, options());
        if (due.due) {
          log(`[memory] dreaming dean (${due.reason})`);
          results.push({ target: "dean", result: describe(dean, await once(dean, "dream")) });
        }
      }
      return results;
    },

    start({ intervalMs = CHECK_MS, firstCheckMs = FIRST_CHECK_MS } = {}) {
      if (timer) return;
      let ticking = false;
      const run = () => {
        // A long dream outlasts the interval: never stack checks.
        if (ticking) return;
        ticking = true;
        this.tick()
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
      timer = null;
      firstTimer = null;
    },
  };
}
