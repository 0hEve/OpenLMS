import { DreamEngine, evaluateDreamTrigger } from "./dreaming.mjs";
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
  provisionCourseWorkspace,
  provisionFacultyRoot,
  sanitizeId,
  updateCourseMetadata,
} from "./workspace.mjs";

const MS_PER_DAY = 86400000;

/**
 * Evaluate the course's linear rolling authoring horizon (~`bufferDays` ahead).
 * Never imposes a hard course cutoff: if the learner moves faster or studies
 * extra hours, material keeps coming and `projectedCompletionAt` adapts.
 */
export function evaluateBufferStatus({
  authoredThroughAt = null,
  projectedCompletionAt = null,
  bufferDays = 28,
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const authoredMs = authoredThroughAt ? Date.parse(authoredThroughAt) : null;
  const targetThroughAt = new Date(nowMs + bufferDays * MS_PER_DAY).toISOString();

  if (authoredMs === null || Number.isNaN(authoredMs)) {
    return {
      needsAuthoring: true,
      reason: "unauthored",
      remainingBufferDays: 0,
      targetThroughAt,
      projectedCompletionAt,
    };
  }

  const remainingBufferDays = Math.max(0, Math.round((authoredMs - nowMs) / MS_PER_DAY));
  const needsAuthoring = authoredMs < nowMs + bufferDays * MS_PER_DAY;
  return {
    needsAuthoring,
    reason: needsAuthoring ? "below_buffer_horizon" : "buffer_healthy",
    remainingBufferDays,
    targetThroughAt,
    projectedCompletionAt,
  };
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
      return "Grade against your rubric and private `solution_keys/` via `openlms_faculty` MCP, add inline PDF annotations where helpful, and update mastery/projected pace.";
    case "quiz.completed":
      return "Inspect question-level misses via `openlms_faculty` MCP; slow down and close gaps if mastery is incomplete, or speed up and raise difficulty if strong.";
    case "module.progress_updated":
    case "module.completed":
    case "schedule.tick":
      return bufferStatus.needsAuthoring
        ? `Rolling buffer is below target (${bufferStatus.reason}). Author and publish the next unit(s) through ${bufferStatus.targetThroughAt}, adapting to dreamed mastery and class memory and updating projected completion.`
        : "Rolling buffer is healthy. Check observed pace vs. weekly availability and update projected completion if needed.";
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
    `- **Rolling buffer:** ${bufferStatus.reason} (${bufferStatus.remainingBufferDays}d remaining; target through ${bufferStatus.targetThroughAt})`,
    "",
    "## Event Payload",
    "```json",
    JSON.stringify({ ...event.payload, summary: event.summary, evidence: event.evidence, canvasRefs: event.canvasRefs }, null, 2),
    "```",
    "",
    "## Course Working Memory (`MEMORY.md`)",
    memoryBundle.courseMemory.trim(),
    "",
    "Read `class-memory.md` and `resource-map.md` as needed.",
  ];

  if (memoryBundle.studentMemory) {
    lines.push(
      "",
      `## Dreamed Mastery (\`students/${memoryBundle.studentMemory.studentId}/dreamed/mastery.md\`)`,
      memoryBundle.studentMemory.mastery.trim(),
      `See \`students/${memoryBundle.studentMemory.studentId}/dreamed/pacing.md\` for pace.`,
    );
  }
  if (memoryBundle.deanStudentProfile) {
    lines.push("", "## Faculty Dean Context (Read-Only)", memoryBundle.deanStudentProfile.trim());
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
    autoDream = true,
    minJournalsForDream = 3,
  }) {
    this.workspace = workspace;
    this.botId = workspace.botId;
    this.courseId = workspace.courseId;
    this.provider = provider;
    this.dreamEngine = dreamEngine;
    this.broker = new PermissionBroker(workspace.policy, { onApprovalRequest });
    this.autoDream = autoDream;
    this.minJournalsForDream = minJournalsForDream;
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

      if (event.type === "dream.requested") {
        const dreamResult = await this.dreamEngine.runCourseDream({
          workspace: this.workspace,
          provider: this.provider,
          broker: this.broker,
          studentIds: event.studentIds || [studentId],
          force: true,
          triggerEvent: "dream.requested",
        });
        return { botId: this.botId, courseId: this.courseId, eventType: event.type, dreamResult };
      }

      const journalEntry =
        event.recordJournal !== false && event.type !== "schedule.tick"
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

      let dreamResult = null;
      if (this.autoDream) {
        const trigger = evaluateDreamTrigger(this.workspace, studentId, {
          minPendingJournals: this.minJournalsForDream,
          eventType: event.type,
        });
        if (trigger.due) {
          dreamResult = await this.dreamEngine.runCourseDream({
            workspace: this.workspace,
            provider: this.provider,
            broker: this.broker,
            studentIds: [studentId],
            force: false,
            triggerEvent: event.type,
            minPendingJournals: this.minJournalsForDream,
          });
        }
      }

      return { botId: this.botId, courseId: this.courseId, eventType: event.type, journalEntry, bufferStatus, run, transcriptPath, dreamResult };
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
    autoDream = true,
    minJournalsForDream = 3,
  } = {}) {
    this.facultyRootInfo = provisionFacultyRoot({ facultyRoot, openlmsHome, initGit });
    this.openlmsHome = openlmsHome;
    this.mcpBinaryPath = mcpBinaryPath;
    this.defaultProvider = defaultProvider;
    this.providerFactory = providerFactory;
    this.onApprovalRequest = onApprovalRequest;
    this.initGit = initGit;
    this.autoDream = autoDream;
    this.minJournalsForDream = minJournalsForDream;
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
      autoDream: this.autoDream,
      minJournalsForDream: this.minJournalsForDream,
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

  runDeanCrossCheck(studentId, { provider = null } = {}) {
    const run = this._deanTail.then(async () =>
      this.dreamEngine.runDeanDream({
        facultyRootInfo: this.facultyRootInfo,
        courseWorkspaces: Array.from(this.bots.values()).map((b) => b.workspace),
        studentId,
        provider: provider || this._createProvider(this.defaultProvider),
        onApprovalRequest: this.onApprovalRequest,
      }),
    );
    this._deanTail = run.catch(() => {});
    return run;
  }
}
