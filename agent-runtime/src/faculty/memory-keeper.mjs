// Keeps the faculty's memory usable as it grows. After a faculty run, an
// over-cap MEMORY.md gets compacted. Once an hour it checks whether a daily
// dream is due: for every course whose memory changed since its last dream,
// then for the Dean (who reads what the courses now know). Both run on the
// dreaming model chosen in Settings > AI Providers.
import path from "node:path";

import {
  evaluateCourseDreamDue,
  evaluateDeanDreamDue,
  memoryStatus,
  provisionFacultyRoot,
} from "../../../faculty/src/index.mjs";
import { DEAN_LANE } from "./professors.mjs";

const HOUR_MS = 3_600_000;
// Give the app time to start before the first check.
const FIRST_CHECK_MS = 2 * 60_000;

export function createMemoryKeeper({ config, runs, professors, log = () => {}, now = () => new Date() }) {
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

  // The learner is using an agent when any of its runs is queued or running.
  function busy(target) {
    const lane = target.kind === "dean" ? DEAN_LANE : `course-${target.courseId}`;
    return runs.list().some((r) => !r.finishedAt && (r.lane === lane || r.lane?.startsWith(`${lane}:`)));
  }

  return {
    /** A faculty run finished and may have written memory: compact it if it is over the cap. */
    afterRun(target) {
      const file = memoryPath(target);
      if (!file || !memoryStatus(file).over) return null;
      log(`[memory] ${key(target)}: MEMORY.md over the cap, compacting`);
      return once(target, "compact");
    },

    /** Dream for every agent that is due. Courses first: the Dean reads what they now know. */
    async tick() {
      const results = [];
      for (const course of professors.listCourses()) {
        const target = { kind: "course", courseId: course.courseId };
        const ws = professors.load(course.courseId);
        if (!ws || busy(target)) continue;
        const due = evaluateCourseDreamDue(ws, { now: now() });
        if (!due.due) continue;
        log(`[memory] dreaming ${key(target)} (${due.pendingCount} new journal(s))`);
        results.push({ target: key(target), result: await once(target, "dream") });
      }
      const dean = { kind: "dean" };
      if (!busy(dean)) {
        const root = provisionFacultyRoot({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome, initGit: true });
        if (evaluateDeanDreamDue(root, { now: now() }).due) {
          log("[memory] dreaming dean");
          results.push({ target: "dean", result: await once(dean, "dream") });
        }
      }
      return results;
    },

    start({ intervalMs = HOUR_MS, firstCheckMs = FIRST_CHECK_MS } = {}) {
      if (timer) return;
      const run = () => this.tick().catch((error) => log(`[memory] check failed: ${error.message}`));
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
