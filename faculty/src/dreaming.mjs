import fs from "node:fs";
import path from "node:path";
import {
  MAX_MEMORY_BYTES,
  MAX_MEMORY_LINES,
  commitMemorySnapshot,
  enforceMemoryCap,
  listStudentJournals,
  writeTranscript,
} from "./memory.mjs";
import { PermissionBroker, assertPathAccess } from "./sandbox.mjs";
import { ensureStudentWorkspace, sanitizeId } from "./workspace.mjs";

const DREAM_STATE_FILENAME = ".dream-state.json";

function readDreamState(courseDir) {
  const statePath = path.join(courseDir, DREAM_STATE_FILENAME);
  if (!fs.existsSync(statePath)) {
    return {
      students: {},
      lastClassDreamAt: null,
      lastDeanDreamAt: null,
    };
  }
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {
      students: {},
      lastClassDreamAt: null,
      lastDeanDreamAt: null,
    };
  }
}

function writeDreamState(workspace, state) {
  const statePath = path.join(workspace.courseDir, DREAM_STATE_FILENAME);
  assertPathAccess(workspace.policy, statePath, "write");
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/**
 * Determine whether a student's episodic journal queue warrants a sleep-time
 * consolidation ("dreaming") pass.
 */
export function evaluateDreamTrigger(
  workspace,
  studentId,
  {
    minPendingJournals = 3,
    maxHoursSinceDream = 24,
    eventType = null,
    now = new Date(),
  } = {},
) {
  const sid = sanitizeId(studentId, "studentId");
  const state = readDreamState(workspace.courseDir);
  const previous = Object.hasOwn(state.students ?? {}, sid) ? state.students[sid] : null;
  const lastStudentDreamAt = previous?.lastDreamAt || null;
  const consolidatedFiles = new Set(previous?.consolidatedFiles ?? []);
  const legacyWatermark = previous?.legacyWatermark ?? (previous?.consolidatedFiles ? null : lastStudentDreamAt);
  const pending = listStudentJournals(workspace, sid, { sinceTimestamp: legacyWatermark })
    .filter((journal) => !consolidatedFiles.has(journal.fileName));

  if (eventType === "dream.requested") {
    return { due: true, reason: "explicit_request", pendingCount: pending.length, pending, legacyWatermark };
  }
  if (eventType === "module.completed" && pending.length > 0) {
    return { due: true, reason: "module_completed", pendingCount: pending.length, pending, legacyWatermark };
  }
  if (pending.length >= minPendingJournals) {
    return { due: true, reason: "journal_threshold", pendingCount: pending.length, pending, legacyWatermark };
  }
  if (pending.length > 0 && lastStudentDreamAt) {
    const elapsedHours = (now.getTime() - Date.parse(lastStudentDreamAt)) / (1000 * 60 * 60);
    if (elapsedHours >= maxHoursSinceDream) {
      return { due: true, reason: "time_threshold", pendingCount: pending.length, pending, legacyWatermark };
    }
  }
  return { due: false, reason: "below_threshold", pendingCount: pending.length, pending, legacyWatermark };
}

/**
 * Stage 1 Prompt: Per-Student Dreaming (Episodic Journal -> Consolidated Student Profile).
 */
export function buildStudentDreamPrompt(workspace, studentId, pendingJournals) {
  const sid = sanitizeId(studentId, "studentId");
  const journalList =
    pendingJournals.length > 0
      ? pendingJournals.map((j) => `- \`${j.relativePath}\` (${j.timestamp})`).join("\n")
      : "- _(No new journal files; audit existing dreamed profile for staleness.)_";

  return [
    `# Sleep-Time Consolidation — Stage 1: Student Dream (${workspace.courseCode || workspace.title}, student \`${sid}\`)`,
    "",
    "Perform an offline memory consolidation pass for this student:",
    "1. Read all newly accumulated episodic journal entries:",
    journalList,
    `2. Optionally cross-check recent grades, quiz responses, and annotations in Canvas (course_id=${workspace.courseId}) via \`openlms_faculty\` MCP.`,
    `3. Update \`students/${sid}/dreamed/mastery.md\`:`,
    "   - Distill recurring conceptual/procedural error patterns with concrete evidence.",
    "   - **Retire** any previously listed weak spots that have now been proven mastered across subsequent assessments.",
    `4. Update \`students/${sid}/dreamed/pacing.md\` with observed study velocity vs. the ${workspace.metadata?.weeklyHours ?? 6} hrs/week budget and preferred explanation formats.`,
    `5. Keep \`MEMORY.md\` strictly under ${MAX_MEMORY_LINES} lines (pointers only; never duplicate syllabus PDFs or lecture notes).`,
  ].join("\n");
}

/**
 * Stage 2 Prompt: Course/Class Dreaming (Cross-checking ALL students' dreamed
 * memories into `class-memory.md`, sitting above the students).
 */
export function buildClassDreamPrompt(workspace, studentIds) {
  const dreamedFiles = studentIds.map((sid) => `- \`students/${sid}/dreamed/mastery.md\` & \`students/${sid}/dreamed/pacing.md\``);

  return [
    `# Sleep-Time Consolidation — Stage 2: Class Memory Cross-Check (${workspace.courseCode || workspace.title})`,
    "",
    "Cross-check the student body's dreamed memories against course-level execution:",
    "1. Read every enrolled student's dreamed files:",
    ...dreamedFiles,
    "2. Inspect `class-memory.md` and the course materials under `artifacts/` as needed.",
    "3. Update `class-memory.md` with:",
    "   - Which lectures, problem sets, or quiz items are working vs. causing systematic friction.",
    "   - Concrete curriculum adjustments to weave into the next linear rolling-buffer authoring window",
    `     (buffer target: ${workspace.metadata?.bufferDays ?? 28} days ahead; final deadline: ${workspace.metadata?.deadlineAt || "TBD"}).`,
    `4. Trim \`MEMORY.md\` so it remains <= ${MAX_MEMORY_LINES} lines.`,
  ].join("\n");
}

/**
 * Stage 3 Prompt: Faculty Dean Cross-Check Dream (runs under the Dean sandbox:
 * writable ONLY to `dean/`, read-only across `courses/*`).
 */
export function buildDeanCrossCheckPrompt(courseWorkspaces, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const courseRefs = courseWorkspaces.map((ws) => {
    const folder = path.basename(ws.courseDir);
    return `- \`../courses/${folder}/class-memory.md\` & \`../courses/${folder}/students/${sid}/dreamed/*.md\``;
  });

  return [
    `# Sleep-Time Consolidation — Stage 3: Faculty Dean Cross-Check (student \`${sid}\`)`,
    "",
    "You are updating the faculty-wide memory layer above all courses:",
    "1. Read (read-only) each course's class memory and dreamed student files:",
    ...(courseRefs.length > 0 ? courseRefs : ["- _(No active courses yet.)_"]),
    `2. Update \`students/${sid}.md\` with cross-course workload pressure, approaching exam clusters, and transferable learning preferences.`,
    `3. Update \`MEMORY.md\` (strictly <= ${MAX_MEMORY_LINES} lines) so every individual course professor inherits accurate cross-course awareness on its next turn.`,
  ].join("\n");
}

/**
 * Coordinates two-tier (Student -> Class -> Dean) dreaming passes, enforcing
 * sandbox boundaries, MEMORY.md caps, watermarks, and git snapshots.
 */
export class DreamEngine {
  constructor({ commitSnapshots = true, maxMemoryLines = MAX_MEMORY_LINES, maxMemoryBytes = MAX_MEMORY_BYTES } = {}) {
    this.commitSnapshots = commitSnapshots;
    this.maxMemoryLines = maxMemoryLines;
    this.maxMemoryBytes = maxMemoryBytes;
  }

  /**
   * Run Stage 1 (per-student dream) and Stage 2 (class-level cross-check dream)
   * inside a course bot's sandbox via its configured provider adapter.
   */
  async runCourseDream({
    workspace,
    provider,
    broker = null,
    studentIds = null,
    force = false,
    triggerEvent = "dream.requested",
    minPendingJournals = 3,
    maxHoursSinceDream = 24,
  }) {
    const targetStudents = (
      studentIds && studentIds.length > 0
        ? studentIds
        : Object.keys(workspace.students || {})
    ).map((sid) => {
      ensureStudentWorkspace(workspace, sid);
      return sanitizeId(sid, "studentId");
    });

    const state = readDreamState(workspace.courseDir);
    state.students = Object.assign(Object.create(null), state.students);
    const stage1Results = [];

    for (const sid of targetStudents) {
      const check = evaluateDreamTrigger(workspace, sid, {
        minPendingJournals,
        maxHoursSinceDream,
        eventType: force ? "dream.requested" : triggerEvent,
      });
      if (!force && !check.due) {
        stage1Results.push({ studentId: sid, skipped: true, reason: check.reason });
        continue;
      }

      const prompt = buildStudentDreamPrompt(workspace, sid, check.pending);
      const run = await provider.runTurn({
        botId: workspace.botId,
        phase: "dream.student",
        workspace,
        policy: workspace.policy,
        broker,
        prompt,
        metadata: {
          courseId: workspace.courseId,
          studentId: sid,
          journalCount: check.pendingCount,
        },
      });

      writeTranscript(workspace, {
        runId: run.runId || `dream-student-${sid}`,
        trigger: "dream.student",
        prompt,
        response: run.output || "",
        metadata: {
          studentId: sid,
          provider: provider.name,
          placeholder: Boolean(run.placeholder),
        },
      });

      // Do NOT advance consolidation watermarks for placeholder/dry-run turns;
      // keep journals pending so a live executor can consolidate them later.
      if (run.placeholder) {
        stage1Results.push({
          studentId: sid,
          skipped: false,
          placeholder: true,
          watermarkAdvanced: false,
          pendingJournalsKept: check.pendingCount,
          run,
        });
        continue;
      }

      const previous = Object.hasOwn(state.students, sid) ? state.students[sid] : null;
      const watermark = new Date().toISOString();
      state.students[sid] = {
        lastDreamAt: watermark,
        legacyWatermark: check.legacyWatermark,
        consolidatedFiles: [
          ...(previous?.consolidatedFiles ?? []),
          ...check.pending.map((journal) => journal.fileName),
        ],
      };
      stage1Results.push({
        studentId: sid,
        skipped: false,
        placeholder: false,
        watermarkAdvanced: true,
        consolidatedJournals: check.pendingCount,
        watermark,
        run,
      });
    }

    // Stage 2: Class-level memory cross-check above all students in the course.
    const anyRealDreamed = stage1Results.some((r) => !r.skipped && !r.placeholder);
    const anyPlaceholder = stage1Results.some((r) => r.placeholder);
    let stage2Result = { skipped: true, reason: "no_student_updates" };

    if (force || anyRealDreamed || anyPlaceholder) {
      const classStudents = Object.keys(workspace.students);
      const classPrompt = buildClassDreamPrompt(workspace, classStudents);
      const classRun = await provider.runTurn({
        botId: workspace.botId,
        phase: "dream.class",
        workspace,
        policy: workspace.policy,
        broker,
        prompt: classPrompt,
        metadata: {
          courseId: workspace.courseId,
          studentIds: classStudents,
        },
      });

      writeTranscript(workspace, {
        runId: classRun.runId || "dream-class",
        trigger: "dream.class",
        prompt: classPrompt,
        response: classRun.output || "",
        metadata: {
          studentIds: classStudents,
          provider: provider.name,
          placeholder: Boolean(classRun.placeholder),
        },
      });

      if (!classRun.placeholder) {
        state.lastClassDreamAt = new Date().toISOString();
      }
      stage2Result = {
        skipped: false,
        placeholder: Boolean(classRun.placeholder),
        studentIds: classStudents,
        run: classRun,
      };
    }

    // Enforce bounded MEMORY.md cap after dreaming.
    const shouldPersistState = anyRealDreamed || (!stage2Result.skipped && !stage2Result.placeholder);
    const capStatus = shouldPersistState ? enforceMemoryCap(workspace.memoryPath, workspace.policy, {
      maxLines: this.maxMemoryLines,
      maxBytes: this.maxMemoryBytes,
    }) : null;
    if (shouldPersistState) {
      writeDreamState(workspace, state);
    }

    const snapshot =
      this.commitSnapshots && shouldPersistState
        ? commitMemorySnapshot(
            workspace.facultyRoot,
            workspace.courseDir,
            `dream(${workspace.botId}): consolidate student & class memory`,
          )
        : { committed: false, reason: shouldPersistState ? "disabled" : "placeholder_run" };

    return {
      courseId: workspace.courseId,
      botId: workspace.botId,
      stage1: stage1Results,
      stage2: stage2Result,
      memoryCap: capStatus,
      snapshot,
    };
  }

  /**
   * Stage 3: Cross-course Dean consolidation pass under the Dean sandbox policy.
   */
  async runDeanDream({ facultyRootInfo, courseWorkspaces, studentId, provider, onApprovalRequest }) {
    const sid = sanitizeId(studentId, "studentId");
    const enrolled = courseWorkspaces.filter((workspace) => workspace.students[sid]);
    const readOnlyRoots = enrolled.flatMap((workspace) => [
      workspace.classMemoryPath, workspace.students[sid].masteryPath, workspace.students[sid].pacingPath,
    ].map((file) => assertPathAccess(workspace.policy, file, "read")));
    const policy = Object.freeze({ ...facultyRootInfo.deanPolicy, readOnlyRoots: Object.freeze(readOnlyRoots) });
    const prompt = buildDeanCrossCheckPrompt(enrolled, sid);

    const deanWorkspaceProxy = {
      botId: facultyRootInfo.deanPolicy.botId,
      courseId: null,
      facultyRoot: facultyRootInfo.facultyRoot,
      deanDir: facultyRootInfo.deanDir,
      courseDir: facultyRootInfo.deanDir,
      policy,
    };

    const run = await provider.runTurn({
      botId: facultyRootInfo.deanPolicy.botId,
      phase: "dream.dean",
      workspace: deanWorkspaceProxy,
      policy,
      broker: new PermissionBroker(policy, { onApprovalRequest }),
      prompt,
      metadata: {
        studentId: sid,
        courseIds: enrolled.map((w) => w.courseId),
      },
    });

    const deanMemoryPath = path.join(facultyRootInfo.deanDir, "MEMORY.md");
    const capStatus = run.placeholder ? null : enforceMemoryCap(deanMemoryPath, policy, {
      maxLines: this.maxMemoryLines,
      maxBytes: this.maxMemoryBytes,
    });

    const snapshot = this.commitSnapshots && !run.placeholder
      ? commitMemorySnapshot(
          facultyRootInfo.facultyRoot,
          facultyRootInfo.deanDir,
          `dream(dean): cross-check student ${sid} across ${enrolled.length} course(s)`,
        )
      : { committed: false, reason: run.placeholder ? "placeholder_run" : "disabled" };

    return {
      studentId: sid,
      courseIds: enrolled.map((w) => w.courseId),
      run,
      memoryCap: capStatus,
      snapshot,
    };
  }
}
