// The faculty/ course bots (PR #12), driven by this runtime. A bot turns a course
// event into a wake prompt (event, memory index, rolling buffer) and journals it.
// Each turn runs here as an ordinary course-professor run: same lane, sandbox,
// scoped MCP tools and saved session as the work the Dean assigns. Memory upkeep
// (dreams and compaction, for courses and the Dean) runs through the same bots on
// the dreaming model, in fresh sessions; the memory keeper decides when.
import {
  createProviderAdapter,
  FacultyOrchestrator,
  listCourseWorkspaces,
  loadCourseWorkspace,
} from "../../../faculty/src/index.mjs";

// The Dean's main office-hours lane. Its memory upkeep holds it like a course event.
export const DEAN_LANE = "office-hours";

export class ProfessorError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EVENT_TYPE = /^[a-z]+(?:\.[a-z_]+)+$/;
// Any sign a turn got going: then retrying it could do the same work twice.
const WORK_EVENTS = new Set(["tool.started", "tool.completed", "files.changed", "message", "sandbox.denied"]);
const text = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

const settled = (run) => (run.finished ? Promise.resolve() : new Promise((resolve) => run.once("finished", resolve)));

/**
 * @param {object} deps
 * @param {object} deps.config   resolveConfig() output
 * @param {(body: object) => Promise<import("../runs.mjs").Run>} deps.startRun  the runtime's POST /runs
 */
export function createProfessors({ config, runs, startRun, cancelRun = async () => {}, log = () => {} }) {
  let orchestrator = null;

  const savedSessions = (courseId) => load(courseId)?.metadata.sessions || {};

  async function executor({ phase, spec, policy, metadata }) {
    const memory = Boolean(metadata?.memory);
    const dean = policy.role === "dean";
    if (policy.role !== "course" && !dean) throw new Error(`Unsupported faculty role: ${policy.role}`);
    if (dean && !memory) throw new Error("The Dean's live turns come from office hours, not the faculty bots");
    const label = memory ? `${phase === "dream" ? "Dreaming" : "Compacting memory"}` : [phase, metadata?.eventType].filter(Boolean).join(" ");
    const start = () =>
      startRun({
        agent: dean ? { kind: "dean", mode: "work" } : { kind: "course", courseId: policy.courseId, mode: "work" },
        prompt: spec.prompt,
        // The workspace's AGENTS.md (Claude does not load it from the workspace by itself).
        systemPrompt: spec.systemPrompt,
        label,
        // The caller holds the lane (see dispatch and memoryTask); its turns run beside it.
        lane: dean ? `${DEAN_LANE}:events` : `course-${policy.courseId}:events`,
        memory,
      });
    const before = dean ? {} : savedSessions(policy.courseId);
    let run = await start();
    await settled(run);
    // Memory runs start fresh and save no session, so there is nothing to retry.
    if (dean || memory) return { status: run.status, error: run.error, output: run.result || "", sessionId: null };
    // A saved session that no longer resumes fails the turn before it does anything, and is
    // forgotten (network.mjs). Run the event once more on a fresh session so it is not lost.
    const didWork = run.events.some((e) => WORK_EVENTS.has(e.type));
    const resumeFailed =
      run.status === "failed" &&
      !run.cancelRequested &&
      before[run.provider] &&
      !savedSessions(policy.courseId)[run.provider] &&
      !didWork;
    if (resumeFailed) {
      log(`[professors] course ${policy.courseId}: saved session did not resume, retrying fresh`);
      run = await start();
      await settled(run);
    }
    return { status: run.status, error: run.error, output: run.result || "", sessionId: run.sessionId };
  }

  function faculty() {
    orchestrator ||= new FacultyOrchestrator({
      facultyRoot: config.facultyRoot,
      openlmsHome: config.openlmsHome,
      defaultProvider: "runtime",
      providerFactory: () => createProviderAdapter("runtime", { executor }),
    });
    return orchestrator;
  }

  function load(courseId) {
    return loadCourseWorkspace({ courseId, facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome });
  }

  /** The course's bot, registered from the workspace the Dean provisioned (faculty_open_course). */
  function bot(courseId) {
    const existing = faculty().getBot(courseId);
    if (existing) return existing;
    if (!load(courseId)) return null;
    return faculty().registerCourse({ courseId });
  }

  /** Every provisioned course, registered as a bot (the Dean dream reads all of them). */
  function allBots() {
    return listCourseWorkspaces({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome })
      .map((c) => {
        try {
          return bot(c.courseId);
        } catch (error) {
          log(`[professors] course ${c.courseId}: ${error.message}`);
          return null;
        }
      })
      .filter(Boolean);
  }

  /**
   * Run one memory task ("dream" or "compact") for a course or the Dean, holding
   * its lane so no other turn edits the same memory meanwhile. Live work comes
   * first: a turn queued on the lane (or a Dean side thread) cancels the task's
   * run and starts right after. A cut-short dream resumes later (memory-keeper);
   * a cut-short compaction still spills the index under its cap. Resolves with
   * the faculty result.
   */
  function memoryTask({ kind, courseId = null }, task) {
    const b = kind === "dean" ? null : bot(String(courseId));
    if (kind !== "dean" && !b) return Promise.reject(new ProfessorError(404, `course ${courseId} has no professor yet`));
    const lane = b ? b.botId : DEAN_LANE;
    const work = async () => {
      if (!b) {
        for (const course of allBots()) {
          const fresh = load(course.courseId);
          if (fresh) course.workspace = fresh;
        }
        return task === "dream" ? faculty().runDeanDream() : faculty().runDeanCompaction();
      }
      const fresh = load(b.courseId);
      if (!fresh) throw new Error("the course workspace is gone");
      b.workspace = fresh;
      return b.handleEvent({ type: task === "dream" ? "dream.requested" : "memory.compact" });
    };
    return runs.hold(
      lane,
      async () => {
        const stopYielding = runs.yieldTo(lane, () => {
          log(`[professors] ${lane}: live work arrived, pausing ${task}`);
          for (const r of runs.list()) {
            if (r.memory && !r.finishedAt && r.lane === `${lane}:events`) {
              cancelRun(r.id).catch((error) => log(`[professors] cancel ${r.id} failed: ${error.message}`));
            }
          }
        });
        try {
          return await work();
        } finally {
          stopYielding();
        }
      },
      { memory: true },
    );
  }

  return {
    memoryTask,
    listCourses: () => listCourseWorkspaces({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome }),
    load,
    /** Wake a course's professor with an event (submission, finished quiz, module progress...). */
    dispatch(courseId, body) {
      if (!/^[1-9]\d*$/.test(String(courseId))) throw new ProfessorError(422, "course id must be a Canvas course ID");
      const type = typeof body.type === "string" ? body.type : "";
      if (!EVENT_TYPE.test(type)) throw new ProfessorError(422, "type must look like submission.submitted");
      const b = bot(String(courseId));
      if (!b) throw new ProfessorError(404, `course ${courseId} has no professor yet`);

      const event = {
        type,
        studentId: text(body.studentId, 64),
        title: text(body.title, 200),
        summary: text(body.summary, 4000),
        payload: body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {},
      };
      // The whole event (turn, dreams, memory and git writes) holds the course lane, so
      // work the Dean assigns never runs in between. It starts after work already queued
      // and reads saved state then: the Dean and the professor change it between events.
      runs
        .hold(b.botId, async () => {
          const fresh = load(b.courseId);
          if (!fresh) throw new Error("the course workspace is gone");
          b.workspace = fresh;
          return b.handleEvent(event);
        })
        .catch((error) => log(`[professors] course ${courseId} ${type} failed: ${error.message}`));
      return { course_id: Number(courseId), bot: b.botId, type, lane: b.botId, queued: true };
    },
  };
}
