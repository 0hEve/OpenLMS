// The faculty/ course bots (PR #12), driven by this runtime. A bot turns a course
// event into a wake prompt (event, memory index, rolling buffer) and journals it.
// Each turn runs here as an ordinary course-professor run: same lane, sandbox,
// scoped MCP tools and saved session as the work the Dean assigns. Dreams (for
// courses and the Dean) run through the same bots on the dreaming model, in fresh
// sessions; the memory keeper decides when.
import crypto from "node:crypto";
import path from "node:path";

import {
  createProviderAdapter,
  FacultyOrchestrator,
  listCourseWorkspaces,
  loadCourseWorkspace,
} from "../../../faculty/src/index.mjs";
import { createInbox } from "./inbox.mjs";

// The Dean's main office-hours lane. Its memory upkeep holds it like a course event.
export const DEAN_LANE = "office-hours";

export class ProfessorError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const EVENT_TYPE = /^[a-z]+(?:\.[a-z_]+)+$/;
const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
// A failed event runs again after 1, 2, 4... minutes, at most an hour apart. Failures
// before the turn did anything (provider signed out) cost nothing and never run out;
// a turn that failed after doing work is tried this many times, then parked.
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const MAX_WORK_ATTEMPTS = 3;
const RETRY_NOTE =
  "An earlier turn on this event stopped before it finished. Check what it already did (grades, comments, published items) before doing any of it again.";
// Any sign a turn got going: then retrying it could do the same work twice.
const WORK_EVENTS = new Set(["tool.started", "tool.completed", "files.changed", "message", "sandbox.denied"]);
const text = (value, max) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
// OpenLMS's count of the learner's unfinished work ({ days, items }), which sets the rolling buffer.
function workAhead(value) {
  const days = Number(value?.days);
  const items = Number(value?.items);
  return Number.isFinite(days) && days >= 0 && Number.isInteger(items) && items >= 0 ? { days, items } : undefined;
}

const settled = (run) => (run.finished ? Promise.resolve() : new Promise((resolve) => run.once("finished", resolve)));

/**
 * @param {object} deps
 * @param {object} deps.config   resolveConfig() output
 * @param {(body: object) => Promise<import("../runs.mjs").Run>} deps.startRun  the runtime's POST /runs
 */
export function createProfessors({ config, runs, startRun, cancelRun = async () => {}, log = () => {}, retryBaseMs = RETRY_BASE_MS }) {
  let orchestrator = null;
  const inbox = createInbox(path.join(config.agentsHome, "inbox"));
  // Whether the course's last turn got going (see WORK_EVENTS). Turns in a course run one at a time.
  const turnDidWork = new Map();
  let stopped = false;
  const retryTimers = new Set();

  const savedSessions = (courseId) => load(courseId)?.metadata.sessions || {};

  async function executor({ phase, spec, policy, metadata }) {
    const memory = Boolean(metadata?.memory);
    const dean = policy.role === "dean";
    if (policy.role !== "course" && !dean) throw new Error(`Unsupported faculty role: ${policy.role}`);
    if (dean && !memory) throw new Error("The Dean's live turns come from office hours, not the faculty bots");
    const label = memory ? "Dreaming" : [phase, metadata?.eventType].filter(Boolean).join(" ");
    const start = () =>
      startRun({
        agent: dean ? { kind: "dean", mode: "work" } : { kind: "course", courseId: policy.courseId, mode: "work" },
        prompt: spec.prompt,
        // The workspace's AGENTS.md (Claude does not load it from the workspace by itself).
        systemPrompt: spec.systemPrompt,
        label,
        // The caller holds the lane (see dispatch and dream); its turns run beside it.
        lane: dean ? `${DEAN_LANE}:events` : `course-${policy.courseId}:events`,
        memory,
      });
    const before = dean ? {} : savedSessions(policy.courseId);
    let run = await start();
    await settled(run);
    if (!dean) turnDidWork.set(policy.courseId, run.events.some((e) => WORK_EVENTS.has(e.type)));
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
      turnDidWork.set(policy.courseId, run.events.some((e) => WORK_EVENTS.has(e.type)));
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

  // Open courses only: a dropped or completed course's professor is retired.
  const listCourses = () => listCourseWorkspaces({ facultyRoot: config.facultyRoot, openlmsHome: config.openlmsHome }).filter((ws) => !ws.closedAt);

  /**
   * Dream for a course or the Dean, holding its lane so no other turn edits the
   * same memory meanwhile. Live work comes first: a turn queued on the lane (or
   * a Dean side thread) cancels the dream run, waits while memory is put back,
   * then starts; the memory keeper dreams again once the agent is quiet.
   */
  function dream({ kind, courseId = null }) {
    const b = kind === "dean" ? null : bot(String(courseId));
    if (kind !== "dean" && !b) return Promise.reject(new ProfessorError(404, `course ${courseId} has no professor yet`));
    const lane = b ? b.botId : DEAN_LANE;
    return runs.hold(
      lane,
      async () => {
        const stopYielding = runs.yieldTo(lane, () => {
          log(`[professors] ${lane}: live work arrived, pausing the dream`);
          for (const r of runs.list()) {
            if (r.memory && !r.finishedAt && r.lane === `${lane}:events`) cancelRun(r.id).catch((error) => log(`[professors] cancel ${r.id} failed: ${error.message}`));
          }
        });
        try {
          if (!b) {
            // The Dean's dream reads every course's index, as saved now.
            for (const { courseId: id } of listCourses()) {
              try {
                const course = bot(id);
                if (course) course.workspace = load(id) || course.workspace;
              } catch (error) {
                log(`[professors] course ${id}: ${error.message}`);
              }
            }
            return await faculty().runDeanDream();
          }
          b.workspace = load(b.courseId) || b.workspace;
          return await b.handleEvent({ type: "dream.requested" });
        } finally {
          stopYielding();
        }
      },
      { memory: true },
    );
  }

  /**
   * Run an inbox event. The whole event (turn, dreams, memory and git writes) holds the
   * course lane, so work the Dean assigns never runs in between. It starts after work
   * already queued and reads saved state then: the Dean and the professor change it
   * between events. The event leaves the inbox only once its turn completes.
   */
  function deliver(entry) {
    const { courseId } = entry;
    let b;
    try {
      const ws = load(courseId);
      b = ws && !ws.metadata.closedAt ? bot(courseId) : null;
    } catch (error) {
      // Retries come from a timer: a bad workspace must not take the runtime down.
      log(`[professors] course ${courseId} inbox: ${error.message}`);
      return;
    }
    if (!b) {
      inbox.done(entry); // the course closed or is gone: nobody to teach it
      return;
    }
    runs
      .hold(b.botId, async () => {
        const fresh = load(courseId);
        if (!fresh || fresh.metadata.closedAt) return null; // closed while this event waited
        b.workspace = fresh;
        // A retry journals nothing new: the first try wrote the entry before its turn.
        const retry = entry.started;
        entry.started = true;
        inbox.save(entry);
        turnDidWork.delete(courseId);
        const event = retry ? { ...entry.event, recordJournal: false, summary: [entry.event.summary, RETRY_NOTE].filter(Boolean).join("\n\n") } : entry.event;
        return b.handleEvent(event);
      })
      .then(
        () => inbox.done(entry),
        (error) => {
          // Runtime is shutting down: leave the event in the inbox for the next start.
          if (stopped) return;
          // Cancelled on purpose: the course closed, or the learner stopped the turn.
          if (error.status === "cancelled") return inbox.done(entry);
          entry.attempts += 1;
          if (turnDidWork.get(courseId)) entry.workAttempts += 1;
          entry.lastError = error.message;
          if (entry.workAttempts >= MAX_WORK_ATTEMPTS) {
            log(`[professors] course ${courseId} ${entry.event.type} failed ${entry.attempts} times, parked in the inbox: ${error.message}`);
            return inbox.park(entry);
          }
          inbox.save(entry);
          const wait = Math.min(retryBaseMs * 2 ** (entry.attempts - 1), RETRY_MAX_MS);
          log(`[professors] course ${courseId} ${entry.event.type} failed (${error.message}), retrying in ${Math.round(wait / 1000)}s`);
          const timer = setTimeout(() => {
            retryTimers.delete(timer);
            deliver(entry);
          }, wait);
          timer.unref?.();
          retryTimers.add(timer);
        },
      )
      .catch((error) => log(`[professors] course ${courseId} inbox: ${error.message}`));
  }

  return {
    dream,
    listCourses,
    load,
    /** Wake a course's professor with an event (submission, finished quiz, module progress...). */
    dispatch(courseId, body) {
      if (!/^[1-9]\d*$/.test(String(courseId))) throw new ProfessorError(422, "course id must be a Canvas course ID");
      const type = typeof body.type === "string" ? body.type : "";
      if (!EVENT_TYPE.test(type)) throw new ProfessorError(422, "type must look like submission.submitted");
      if (load(String(courseId))?.metadata.closedAt) throw new ProfessorError(409, `course ${courseId} is closed`);
      const b = bot(String(courseId));
      if (!b) throw new ProfessorError(404, `course ${courseId} has no professor yet`);

      let id = body.id;
      if (id === undefined || id === null) id = `evt_${crypto.randomUUID()}`;
      else if (typeof id !== "string" || !EVENT_ID.test(id)) throw new ProfessorError(422, "id must be 8-64 letters, digits, - or _");
      const event = {
        type,
        studentId: text(body.studentId, 64),
        title: text(body.title, 200),
        summary: text(body.summary, 4000),
        payload: body.payload && typeof body.payload === "object" && !Array.isArray(body.payload) ? body.payload : {},
        workAhead: workAhead(body.work_ahead),
      };
      // On disk before we answer, so Rails can stop retrying. A resent id is already here.
      const entry = inbox.add(b.courseId, id, event);
      if (entry) deliver(entry);
      return { id, course_id: Number(courseId), bot: b.botId, type, lane: b.botId, queued: true, duplicate: !entry };
    },

    /** At startup: run the events a failed turn or a quit app left in the inbox. */
    replayInbox() {
      const pending = inbox.pending();
      if (pending.length) log(`[professors] replaying ${pending.length} course event(s) from the inbox`);
      for (const entry of pending) deliver(entry);
      return pending.length;
    },

    /** At shutdown: stop retrying and keep any in-flight event in the inbox for next start. */
    stop() {
      stopped = true;
      for (const timer of retryTimers) clearTimeout(timer);
      retryTimers.clear();
    },
  };
}
