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

const MS_PER_DAY = 1000 * 60 * 60 * 24;

/**
 * Compute whether the course's linear rolling authoring horizon needs replenishment.
 * Keeps ~`bufferDays` (default 28 days) authored ahead of the student without
 * over-generating months of rigid material upfront, while always clamping to
 * the course's hard `deadlineAt`.
 */
export function evaluateBufferStatus({
  authoredThroughAt = null,
  deadlineAt = null,
  bufferDays = 28,
  now = new Date(),
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const deadlineMs = deadlineAt ? Date.parse(deadlineAt) : null;
  const authoredMs = authoredThroughAt ? Date.parse(authoredThroughAt) : null;

  if (deadlineMs !== null && !Number.isNaN(deadlineMs) && nowMs >= deadlineMs) {
    return {
      needsAuthoring: false,
      reason: "past_deadline",
      remainingBufferDays: 0,
      targetThroughAt: new Date(deadlineMs).toISOString(),
    };
  }

  const desiredTargetMs = nowMs + bufferDays * MS_PER_DAY;
  const clampedTargetMs =
    deadlineMs !== null && !Number.isNaN(deadlineMs)
      ? Math.min(desiredTargetMs, deadlineMs)
      : desiredTargetMs;

  if (authoredMs === null || Number.isNaN(authoredMs)) {
    return {
      needsAuthoring: true,
      reason: "unauthored",
      remainingBufferDays: 0,
      targetThroughAt: new Date(clampedTargetMs).toISOString(),
    };
  }

  const remainingBufferDays = Math.max(0, Math.round((authoredMs - nowMs) / MS_PER_DAY));
  const atFinalDeadline =
    deadlineMs !== null && !Number.isNaN(deadlineMs) && authoredMs >= deadlineMs;

  if (atFinalDeadline) {
    return {
      needsAuthoring: false,
      reason: "authored_to_deadline",
      remainingBufferDays,
      targetThroughAt: new Date(deadlineMs).toISOString(),
    };
  }

  const needsAuthoring = authoredMs < clampedTargetMs;
  return {
    needsAuthoring,
    reason: needsAuthoring ? "below_buffer_horizon" : "buffer_healthy",
    remainingBufferDays,
    targetThroughAt: new Date(clampedTargetMs).toISOString(),
  };
}

function buildWakePrompt(workspace, event, memoryBundle, bufferStatus) {
  const sections = [
    `# Incoming Course Event: \`${event.type}\``,
    `- **Course:** ${workspace.courseCode ? `${workspace.courseCode} — ` : ""}${workspace.title} (Canvas ID: \`${workspace.courseId}\`)`,
    `- **Student:** \`${event.studentId || "student-1"}\``,
    `- **Goal:** ${workspace.metadata.goal || "Teach the course"}`,
    `- **Study budget:** ${workspace.metadata.weeklyHours} hours/week. Final deadline: ${workspace.metadata.deadlineAt || "unscheduled"}.`,
    `- **Rolling Buffer:** ${bufferStatus.reason} (${bufferStatus.remainingBufferDays}d remaining; target through ${bufferStatus.targetThroughAt})`,
    "",
    "## Event Payload",
    "```json",
    JSON.stringify({ ...event.payload, summary: event.summary, evidence: event.evidence, canvasRefs: event.canvasRefs }, null, 2),
    "```",
    "",
    "## Course Working Memory (`MEMORY.md`)",
    memoryBundle.courseMemory.trim(),
    "",
    "Read `class-memory.md` for previous course-level adjustments and `resource-map.md` for references.",
  ];

  if (memoryBundle.studentMemory) {
    sections.push(
      "",
      `## Dreamed Student Mastery (\`students/${memoryBundle.studentMemory.studentId}/dreamed/mastery.md\`)`,
      memoryBundle.studentMemory.mastery.trim(),
      `See \`students/${memoryBundle.studentMemory.studentId}/dreamed/pacing.md\` for pacing.`,
    );
  }

  if (memoryBundle.deanStudentProfile) {
    sections.push(
      "",
      "## Faculty Dean Cross-Course Context (Read-Only)",
      memoryBundle.deanStudentProfile.trim(),
    );
  }

  sections.push(
    "",
    "## Required Action",
    actionDirectiveForEvent(event.type, bufferStatus),
  );

  return sections.join("\n");
}

function actionDirectiveForEvent(eventType, bufferStatus) {
  switch (eventType) {
    case "course.created":
      return [
        "1. Inspect mounted read-only local files in `sources/` and update `resource-map.md`.",
        "2. Research syllabus structure and list any clarifying questions or missing books to ask the student.",
        "3. Author the canonical syllabus source in `artifacts/syllabus.tex` (or `.typ`), compile to PDF, upload to Canvas, and linearly author Module 1 first while building out the initial buffer through " +
          bufferStatus.targetThroughAt +
          ".",
      ].join("\n");
    case "submission.submitted":
      return [
        "1. Inspect the student's submission via `openlms_faculty` MCP against your rubric and private `solution_keys/`.",
        "2. Leave inline document annotations (if PDF) and record a real grade + actionable feedback via `grade_submission`.",
        "3. Do NOT duplicate full assignment text into memory; your episodic journal entry has already been recorded for dreaming.",
      ].join("\n");
    case "quiz.completed":
      return [
        "1. Inspect question-level quiz results via `openlms_faculty` MCP and identify exact conceptual or procedural misses.",
        "2. Note targeted remediation priorities for the next authored module/practice paper.",
      ].join("\n");
    case "module.progress_updated":
    case "module.completed":
    case "schedule.tick":
      if (bufferStatus.needsAuthoring) {
        return `Rolling buffer is below target (${bufferStatus.reason}). Linearly author and publish the next unit(s) through ${bufferStatus.targetThroughAt}, adapting to dreamed student mastery and class memory while respecting the final deadline and weekly hour budget.`;
      }
      return "Rolling buffer is healthy. Verify pacing and upcoming deadlines; no premature bulk authoring needed.";
    case "student.message":
    case "annotation.created":
      return "Respond helpfully and pedagogically (Socratic guidance or schedule adjustment via `shift_course_dates` if warranted against the final deadline).";
    default:
      return "Handle the event within your course sandbox and Canvas MCP scope.";
  }
}

/**
 * An independent per-course AI Professor bot (OpenMausBot-inspired isolation).
 * Each CourseBot owns:
 * - its isolated filesystem workspace & SandboxPolicy
 * - its own PermissionBroker
 * - its own provider adapter instance (Claude Code or Codex App-Server)
 * - its own serialized FIFO execution lane (so intra-course events never race
 *   while separate courses execute concurrently!)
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

  /**
   * Serialize work strictly within this course's lane without blocking other courses.
   */
  enqueue(taskFn) {
    const run = this._tail.then(taskFn, taskFn);
    this._tail = run.catch(() => {});
    return run;
  }

  updateAuthoredThrough(isoTimestamp) {
    return updateCourseMetadata(this.workspace, { authoredThroughAt: isoTimestamp });
  }

  /**
   * Handle a push event routed to this course bot.
   */
  handleEvent(event) {
    return this.enqueue(async () => {
      const studentId = event.studentId || Object.keys(this.workspace.students)[0] || "student-1";
      if (!this.workspace.students[studentId]) ensureStudentWorkspace(this.workspace, studentId);

      // Explicit dream request bypasses awake turn and runs two-stage dreaming directly.
      if (event.type === "dream.requested") {
        const dreamResult = await this.dreamEngine.runCourseDream({
          workspace: this.workspace,
          provider: this.provider,
          broker: this.broker,
          studentIds: event.studentIds || [studentId],
          force: true,
          triggerEvent: "dream.requested",
        });
        return {
          botId: this.botId,
          courseId: this.courseId,
          eventType: event.type,
          dreamResult,
        };
      }

      // Layer 2 (Awake): Record episodic journal entry for student-facing events.
      let journalEntry = null;
      if (event.recordJournal !== false && event.type !== "schedule.tick") {
        journalEntry = appendStudentJournal(this.workspace, studentId, {
          eventType: event.type,
          title: event.title || `${event.type} event`,
          summary: event.summary || JSON.stringify(event.payload || {}),
          evidence: event.evidence || [],
          canvasRefs: event.canvasRefs || {},
          timestamp: event.timestamp || new Date(),
        });
      }

      const bufferStatus = evaluateBufferStatus({
        authoredThroughAt: this.workspace.metadata?.authoredThroughAt,
        deadlineAt: this.workspace.metadata?.deadlineAt,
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
        metadata: {
          courseId: this.courseId,
          studentId,
          eventType: event.type,
          bufferStatus,
        },
      });

      this.runCount += 1;
      if (!run.placeholder && run.sessionId) {
        this.studentSessions.set(studentId, run.sessionId);
      }

      const transcriptPath = writeTranscript(this.workspace, {
        runId: run.runId,
        trigger: event.type,
        prompt,
        response: run.output,
        metadata: { studentId, provider: this.provider.name },
      });

      if (!run.placeholder) enforceMemoryCap(this.workspace.memoryPath, this.workspace.policy);

      // Check whether this event pushed the student over the sleep-time dreaming threshold.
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

      return {
        botId: this.botId,
        courseId: this.courseId,
        eventType: event.type,
        journalEntry,
        bufferStatus,
        run,
        transcriptPath,
        dreamResult,
      };
    });
  }
}

/**
 * Multi-course orchestrator managing independent per-course bots + the Dean
 * cross-course memory consolidation layer.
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
    this.facultyRootInfo = provisionFacultyRoot({
      facultyRoot,
      openlmsHome,
      initGit,
    });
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
    if (typeof this.providerFactory === "function") {
      return this.providerFactory(chosen);
    }
    return createProviderAdapter(chosen, { mcpBinaryPath: this.mcpBinaryPath });
  }

  /**
   * Incept a new isolated course professor bot and automatically create its
   * dual-provider sandboxed workspace on disk.
   */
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
      runCount: bot.runCount,
    }));
  }

  /**
   * Route an incoming event to the owning CourseBot. Events targeting different
   * courses execute concurrently and independently; events for the same course
   * serialize cleanly through that bot's lane.
   */
  dispatchEvent(event) {
    const courseId = String(event?.courseId ?? "");
    const bot = this.bots.get(courseId);
    if (!bot) {
      throw new Error(`No registered CourseBot for courseId="${courseId}"`);
    }
    return bot.handleEvent(event);
  }

  /**
   * Run Stage 3 Faculty Dean cross-check dreaming across all registered courses
   * for a given student, strictly inside the Dean sandbox.
   */
  runDeanCrossCheck(studentId, { provider = null } = {}) {
    const run = this._deanTail.then(async () => {
      const courseWorkspaces = Array.from(this.bots.values()).map((b) => b.workspace);
      const deanProvider = provider || this._createProvider(this.defaultProvider);
      return this.dreamEngine.runDeanDream({
        facultyRootInfo: this.facultyRootInfo,
        courseWorkspaces,
        studentId,
        provider: deanProvider,
        onApprovalRequest: this.onApprovalRequest,
      });
    });
    this._deanTail = run.catch(() => {});
    return run;
  }
}
