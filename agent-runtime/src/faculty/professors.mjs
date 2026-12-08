// The faculty/ course bots (PR #12), driven by this runtime. A bot turns a course
// event into a wake prompt (event, memory, dreamed mastery, rolling buffer),
// journals it, and consolidates memory ("dreaming") every few events. Each of
// those turns runs here as an ordinary course-professor run: same lane, sandbox,
// scoped MCP tools and saved session as the work the Dean assigns.
import {
  createProviderAdapter,
  FacultyOrchestrator,
  loadCourseWorkspace,
} from "../../../faculty/src/index.mjs";

export class ProfessorError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EVENT_TYPE = /^[a-z]+(?:\.[a-z_]+)+$/;
const text = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

const settled = (run) => (run.finished ? Promise.resolve() : new Promise((resolve) => run.once("finished", resolve)));

/**
 * @param {object} deps
 * @param {object} deps.config   resolveConfig() output
 * @param {(body: object) => Promise<import("../runs.mjs").Run>} deps.startRun  the runtime's POST /runs
 */
export function createProfessors({ config, startRun, log = () => {} }) {
  let orchestrator = null;

  async function executor({ phase, spec, policy, metadata }) {
    // Dean dreams use a different sandbox; they do not run through course professors.
    if (policy.role !== "course") throw new Error("Only course professors run through the agent runtime");
    const run = await startRun({
      agent: { kind: "course", courseId: policy.courseId, mode: "work" },
      prompt: spec.prompt,
      // The course's AGENTS.md (Claude does not load it from the workspace by itself).
      systemPrompt: spec.systemPrompt,
      label: [phase, metadata?.eventType].filter(Boolean).join(" "),
    });
    await settled(run);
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

  return {
    /** Wake a course's professor with an event (submission, finished quiz, module progress...). */
    dispatch(courseId, body) {
      if (!/^[1-9]\d*$/.test(String(courseId))) throw new ProfessorError(422, "course id must be a Canvas course ID");
      const type = typeof body.type === "string" ? body.type : "";
      if (!EVENT_TYPE.test(type)) throw new ProfessorError(422, "type must look like submission.submitted");
      const b = bot(String(courseId));
      if (!b) throw new ProfessorError(404, `course ${courseId} has no professor yet`);

      // The Dean and the professor itself change saved state between events
      // (availability, folders, authored_through): read it fresh when the turn starts.
      b.enqueue(async () => {
        const fresh = load(b.courseId);
        if (fresh) b.workspace = fresh;
      });
      b.handleEvent({
        type,
        studentId: text(body.studentId, 64),
        title: text(body.title, 200),
        summary: text(body.summary, 4000),
        payload: body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {},
      }).catch((error) => log(`[professors] course ${courseId} ${type} failed: ${error.message}`));
      return { course_id: Number(courseId), bot: b.botId, type, lane: b.botId, queued: true };
    },
  };
}
