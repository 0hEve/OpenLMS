import { DreamEngine } from "./dreaming.mjs";
import {
  appendStudentJournal,
  enforceMemoryCap,
  readWorkingMemoryBundle,
  writeTranscript,
} from "./memory.mjs";
import { createProviderAdapter } from "./providers.mjs";
import { PermissionBroker } from "./sandbox.mjs";
import {
  DEFAULT_MCP_BINARY,
  ensureStudentWorkspace,
  openBuildTasks,
  provisionCourseWorkspace,
  provisionFacultyRoot,
  sanitizeId,
  updateCourseMetadata,
} from "./workspace.mjs";

const MS_PER_DAY = 86400000;
// Open tasks listed in a wake prompt; the rest are counted.
const MAX_PROMPT_TASKS = 25;

/**
 * Evaluate the course's rolling authoring buffer: how much unfinished work sits
 * ahead of the learner (`workAhead`, measured by OpenLMS when the learner acts),
 * against ~`bufferDays` of the plan. Finishing work shrinks it, so the professor
 * tops up as the learner goes, however fast. A course the professor marked
 * complete needs nothing more. Without a measurement (the Dean's course.created)
 * it falls back to how far the calendar is authored.
 */
export function evaluateBufferStatus({
  authoredThroughAt = null,
  projectedCompletionAt = null,
  completedAt = null,
  workAhead = null,
  bufferDays = 28,
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const authoredMs = authoredThroughAt ? Date.parse(authoredThroughAt) : null;
  const targetThroughAt = new Date(nowMs + bufferDays * MS_PER_DAY).toISOString();
  const base = { bufferDays, targetThroughAt, projectedCompletionAt };

  if (completedAt) {
    return { ...base, needsAuthoring: false, reason: "course_complete", remainingBufferDays: workAhead?.days ?? 0, unfinishedItems: workAhead?.items ?? null };
  }

  if (workAhead) {
    const needsAuthoring = workAhead.days < bufferDays;
    return {
      ...base,
      needsAuthoring,
      reason: needsAuthoring ? "below_buffer_horizon" : "buffer_healthy",
      remainingBufferDays: workAhead.days,
      unfinishedItems: workAhead.items,
    };
  }

  if (authoredMs === null || Number.isNaN(authoredMs)) {
    return { ...base, needsAuthoring: true, reason: "unauthored", remainingBufferDays: 0, unfinishedItems: null };
  }

  const remainingBufferDays = Math.max(0, Math.round((authoredMs - nowMs) / MS_PER_DAY));
  const needsAuthoring = authoredMs < nowMs + bufferDays * MS_PER_DAY;
  return {
    ...base,
    needsAuthoring,
    reason: needsAuthoring ? "below_buffer_horizon" : "buffer_healthy",
    remainingBufferDays,
    unfinishedItems: null,
  };
}

function describeBuffer(s) {
  if (s.reason === "course_complete") return "course_complete";
  if (s.unfinishedItems === null) return `${s.reason} (${s.remainingBufferDays}d remaining; target through ${s.targetThroughAt})`;
  return `${s.reason} (${s.remainingBufferDays}d of unfinished work in ${s.unfinishedItems} item(s) ahead of the learner; target ${s.bufferDays}d)`;
}

function bufferDirective(s) {
  if (s.reason === "course_complete") {
    return "The course is marked complete: author no new material. Reopen it with `faculty_course_update({ course_complete: false })` only if the learner asks for more or a check shows a gap.";
  }
  if (!s.needsAuthoring) {
    return "Enough unfinished work is ahead of the learner. Check observed pace vs. weekly availability and update projected completion if needed.";
  }
  const ahead = s.unfinishedItems === null ? "" : ` Only ${s.remainingBufferDays}d of unfinished work is ahead of the learner.`;
  return [
    `Rolling buffer is below target (${s.reason}).${ahead} Lay out the next item(s) in your build plan with \`faculty_course_update({ add_tasks })\`, in the order the learner should do them, until they cover about ${s.bufferDays}d of unfinished work; OpenLMS wakes you to build them right after this turn. Adapt to what \`memory/\` says about the learner's mastery and update projected completion.`,
    "Author only what the learner still needs: skip practice on what they have already shown they have mastered. If the syllabus is covered and they have shown mastery, author nothing and mark the course done with `faculty_course_update({ course_complete: true })`.",
  ].join(" ");
}

function actionDirective(eventType, bufferStatus) {
  switch (eventType) {
    case "course.created":
      return [
        "1. Inspect mounted local sources in `sources/` (and any reference URLs) and update `resource-map.md`.",
        "2. Run a short diagnostic placement check if prior mastery is unknown, and ask for any missing textbooks/papers.",
        `3. Author canonical syllabus source in \`artifacts/\` -> compile to PDF -> upload to Canvas, then author the first rolling horizon through ${bufferStatus.targetThroughAt} and record an initial projected completion date.`,
      ].join("\n");
    case "submission.submitted":
      return `Grade against your rubric and private \`solution_keys/\` via \`openlms\` MCP, add inline PDF annotations where helpful, and update mastery/projected pace. Then: ${bufferDirective(bufferStatus)}`;
    case "quiz.completed":
      return `Inspect question-level misses via \`openlms\` MCP; slow down and close gaps if mastery is incomplete, or speed up and raise difficulty if strong. Then: ${bufferDirective(bufferStatus)}`;
    case "course.build":
      return [
        "Build the next open task(s) in your build plan, in order, to the Course Design Standard: author, self-review and publish each one (with a due date in the learner's study slots), and mark it done with `faculty_course_update({ done_tasks: [...] })` as soon as it is published.",
        "Finish as many as you can do well in this turn; OpenLMS wakes you again for the rest. Drop a task that is no longer needed (`drop_tasks`) and add any the plan is missing (`add_tasks`).",
        "When the last task is done, record `authored_through` and the projected completion date.",
      ].join(" ");
    case "module.progress_updated":
    case "module.completed":
      return bufferDirective(bufferStatus);
    case "assignments.missed":
      return [
        "The learner let the work in the payload pass its due date without handing it in. Re-plan; do not pile on.",
        "1. If `memory/` says why (illness, travel, a change of plan), act on that. Otherwise move the missed work, and the work after it, into the learner's next study slots in the same order (`bulk_update_dates`), and update projected completion.",
        "2. Check in once: one short, warm course announcement that names what slipped and the new dates. No guilt and no reminders; the learner hears from you again only if they miss more.",
        "3. Author no new material for this event.",
        "4. If `days_since_activity` shows a long gap, put a short review of what they last studied ahead of the next new item.",
      ].join("\n");
    case "student.message":
    case "annotation.created":
      return "Respond pedagogically (Socratic guidance, targeted clarification, or schedule/availability update via `shift_course_dates`).";
    default:
      return "Handle the event inside your course sandbox and scoped Canvas MCP tools.";
  }
}

function buildWakePrompt(workspace, event, memoryBundle, bufferStatus) {
  const { goal, learningPath, weeklyHours, weeklyAvailability, projectedCompletionAt } = workspace.metadata;
  const avail = weeklyAvailability
    ? `${weeklyHours} hrs/week (${Object.entries(weeklyAvailability).map(([d, h]) => `${d} ${h}h`).join(", ")})`
    : `${weeklyHours} hrs/week`;

  const lines = [
    `# Course Event: \`${event.type}\``,
    `- **Course:** ${workspace.courseCode ? `${workspace.courseCode} — ` : ""}${workspace.title} (Canvas ID: \`${workspace.courseId}\`)`,
    `- **Student:** \`${event.studentId}\``,
    `- **Goal:** ${goal || "Teach the course to mastery"}${learningPath ? ` (Path: ${learningPath})` : ""}`,
    `- **Weekly availability:** ${avail} | **Projected completion:** ${projectedCompletionAt || "adaptive"}`,
    `- **Rolling buffer:** ${describeBuffer(bufferStatus)}`,
    "",
    "## Event Payload",
    "```json",
    JSON.stringify({ ...event.payload, summary: event.summary, evidence: event.evidence, canvasRefs: event.canvasRefs }, null, 2),
    "```",
    "",
    "## Course Working Memory (`MEMORY.md`)",
    memoryBundle.courseMemory.trim(),
    "",
    "Open the notes it links to, or grep `memory/`, for the detail this event needs. Read `resource-map.md` as needed.",
  ];

  if (memoryBundle.deanStudentProfile) {
    lines.push("", "## Faculty Dean Context (Read-Only)", memoryBundle.deanStudentProfile.trim());
  }
  const tasks = workspace.metadata.buildTasks || [];
  const open = openBuildTasks(workspace.metadata);
  if (tasks.length) {
    lines.push("", `## Build Plan (${tasks.length - open.length} of ${tasks.length} closed)`);
    if (open.length) lines.push(...open.slice(0, MAX_PROMPT_TASKS).map((t) => `- [ ] \`${t.id}\` ${t.title}`));
    if (open.length > MAX_PROMPT_TASKS) lines.push(`- …and ${open.length - MAX_PROMPT_TASKS} more open task(s)`);
    if (!open.length) lines.push("Every task is built.");
  }
  lines.push("", "## Required Action", actionDirective(event.type, bufferStatus));
  return lines.join("\n");
}

/**
 * Independent per-course AI Professor bot: owns its workspace, SandboxPolicy,
 * PermissionBroker, provider adapter, and serialized FIFO event lane.
 */
export class CourseBot {
  constructor({
    workspace,
    provider,
    dreamEngine = new DreamEngine(),
    onApprovalRequest = null,
  }) {
    this.workspace = workspace;
    this.botId = workspace.botId;
    this.courseId = workspace.courseId;
    this.provider = provider;
    this.dreamEngine = dreamEngine;
    this.broker = new PermissionBroker(workspace.policy, { onApprovalRequest });
    this.studentSessions = new Map();
    this._tail = Promise.resolve();
    this.runCount = 0;
  }

  enqueue(taskFn) {
    const run = this._tail.then(taskFn, taskFn);
    this._tail = run.catch(() => {});
    return run;
  }

  updateAuthoredThrough(isoTimestamp) {
    return updateCourseMetadata(this.workspace, { authoredThroughAt: isoTimestamp });
  }

  updateProjectedCompletion(isoTimestamp) {
    return updateCourseMetadata(this.workspace, { projectedCompletionAt: isoTimestamp });
  }

  handleEvent(event) {
    return this.enqueue(async () => {
      const studentId = event.studentId || Object.keys(this.workspace.students)[0] || "student-1";
      if (!this.workspace.students[studentId]) ensureStudentWorkspace(this.workspace, studentId);

      // The host decides when to dream (memory-keeper).
      if (event.type === "dream.requested") {
        const dreamResult = await this.dreamEngine.runCourseDream({ workspace: this.workspace, provider: this.provider, broker: this.broker });
        return { botId: this.botId, courseId: this.courseId, eventType: event.type, dreamResult };
      }

      const journalEntry =
        event.recordJournal !== false
          ? appendStudentJournal(this.workspace, studentId, {
              eventType: event.type,
              title: event.title || `${event.type} event`,
              summary: event.summary || JSON.stringify(event.payload || {}),
              evidence: event.evidence || [],
              canvasRefs: event.canvasRefs || {},
              timestamp: event.timestamp || new Date(),
            })
          : null;

      const bufferStatus = evaluateBufferStatus({
        authoredThroughAt: this.workspace.metadata?.authoredThroughAt,
        projectedCompletionAt: this.workspace.metadata?.projectedCompletionAt,
        completedAt: this.workspace.metadata?.completedAt,
        workAhead: event.workAhead,
        bufferDays: this.workspace.metadata?.bufferDays ?? 28,
        now: event.timestamp ? new Date(event.timestamp) : new Date(),
      });

      const memoryBundle = readWorkingMemoryBundle(this.workspace, studentId);
      const prompt = buildWakePrompt(this.workspace, { ...event, studentId }, memoryBundle, bufferStatus);

      const run = await this.provider.runTurn({
        botId: this.botId,
        phase: "awake",
        workspace: this.workspace,
        policy: this.workspace.policy,
        broker: this.broker,
        prompt,
        resumeSessionId: this.studentSessions.get(studentId),
        metadata: { courseId: this.courseId, studentId, eventType: event.type, bufferStatus },
      });

      this.runCount += 1;
      if (!run.placeholder && run.sessionId) this.studentSessions.set(studentId, run.sessionId);

      const transcriptPath = writeTranscript(this.workspace, {
        runId: run.runId,
        trigger: event.type,
        prompt,
        response: run.output,
        metadata: { studentId, provider: this.provider.name },
      });

      if (!run.placeholder) enforceMemoryCap(this.workspace.memoryPath, this.workspace.policy);

      return { botId: this.botId, courseId: this.courseId, eventType: event.type, journalEntry, bufferStatus, run, transcriptPath };
    });
  }
}

/**
 * Orchestrates independent per-course bots (concurrent across classes,
 * serialized within each class) plus the Dean cross-course consolidation layer.
 */
export class FacultyOrchestrator {
  constructor({
    facultyRoot = null,
    openlmsHome = null,
    mcpBinaryPath = DEFAULT_MCP_BINARY,
    defaultProvider = "claude-code",
    providerFactory = null,
    onApprovalRequest = null,
    initGit = true,
    commitSnapshots = true,
  } = {}) {
    this.facultyRootInfo = provisionFacultyRoot({ facultyRoot, openlmsHome, initGit });
    this.openlmsHome = openlmsHome;
    this.mcpBinaryPath = mcpBinaryPath;
    this.defaultProvider = defaultProvider;
    this.providerFactory = providerFactory;
    this.onApprovalRequest = onApprovalRequest;
    this.initGit = initGit;
    this.dreamEngine = new DreamEngine({ commitSnapshots });
    this.bots = new Map();
    this._deanTail = Promise.resolve();
  }

  _createProvider(providerName) {
    const chosen = providerName || this.defaultProvider;
    return typeof this.providerFactory === "function"
      ? this.providerFactory(chosen)
      : createProviderAdapter(chosen, { mcpBinaryPath: this.mcpBinaryPath });
  }

  registerCourse(config) {
    const courseId = sanitizeId(config.courseId, "courseId");
    if (this.bots.has(courseId)) throw new Error(`Course bot already registered: ${courseId}`);
    const workspace = provisionCourseWorkspace({
      ...config,
      courseId,
      defaultProvider: this.defaultProvider,
      facultyRoot: this.facultyRootInfo.facultyRoot,
      openlmsHome: this.openlmsHome,
      initGit: this.initGit,
    });
    const bot = new CourseBot({
      workspace,
      provider: this._createProvider(workspace.metadata.provider),
      dreamEngine: this.dreamEngine,
      onApprovalRequest: this.onApprovalRequest,
    });
    this.bots.set(workspace.courseId, bot);
    return bot;
  }

  getBot(courseId) {
    return this.bots.get(String(courseId)) || null;
  }

  listBots() {
    return Array.from(this.bots.values()).map((bot) => ({
      botId: bot.botId,
      courseId: bot.courseId,
      title: bot.workspace.title,
      courseCode: bot.workspace.courseCode,
      provider: bot.provider.name,
      courseDir: bot.workspace.courseDir,
      weeklyHours: bot.workspace.metadata.weeklyHours,
      projectedCompletionAt: bot.workspace.metadata.projectedCompletionAt,
      runCount: bot.runCount,
    }));
  }

  dispatchEvent(event) {
    const courseId = String(event?.courseId ?? "");
    const bot = this.bots.get(courseId);
    if (!bot) throw new Error(`No registered CourseBot for courseId="${courseId}"`);
    return bot.handleEvent(event);
  }

  /** Dream over the Dean's memory, cross-checked against every registered course. */
  runDeanDream({ provider = null } = {}) {
    const run = this._deanTail.then(() =>
      this.dreamEngine.runDeanDream({
        facultyRootInfo: this.facultyRootInfo,
        courseWorkspaces: Array.from(this.bots.values()).map((b) => b.workspace),
        provider: provider || this._createProvider(this.defaultProvider),
        onApprovalRequest: this.onApprovalRequest,
      }),
    );
    this._deanTail = run.catch(() => {});
    return run;
  }
}
