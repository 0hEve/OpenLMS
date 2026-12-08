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
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return { students: {}, lastClassDreamAt: null };
  }
}

function writeDreamState(workspace, state) {
  const statePath = path.join(workspace.courseDir, DREAM_STATE_FILENAME);
  assertPathAccess(workspace.policy, statePath, "write");
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export function evaluateDreamTrigger(
  workspace,
  studentId,
  { minPendingJournals = 3, maxHoursSinceDream = 24, eventType = null, now = new Date() } = {},
) {
  const sid = sanitizeId(studentId, "studentId");
  const state = readDreamState(workspace.courseDir);
  const previous = Object.hasOwn(state.students ?? {}, sid) ? state.students[sid] : null;
  const consolidated = new Set(previous?.consolidatedFiles ?? []);
  const pending = listStudentJournals(workspace, sid).filter((j) => !consolidated.has(j.fileName));

  if (eventType === "dream.requested") return { due: true, reason: "explicit_request", pendingCount: pending.length, pending };
  if (eventType === "module.completed" && pending.length > 0) return { due: true, reason: "module_completed", pendingCount: pending.length, pending };
  if (pending.length >= minPendingJournals) return { due: true, reason: "journal_threshold", pendingCount: pending.length, pending };
  if (pending.length > 0 && previous?.lastDreamAt) {
    const elapsedHours = (now.getTime() - Date.parse(previous.lastDreamAt)) / 3600000;
    if (elapsedHours >= maxHoursSinceDream) return { due: true, reason: "time_threshold", pendingCount: pending.length, pending };
  }
  return { due: false, reason: "below_threshold", pendingCount: pending.length, pending };
}

export function buildStudentDreamPrompt(workspace, studentId, pendingJournals) {
  const sid = sanitizeId(studentId, "studentId");
  const list = pendingJournals.length
    ? pendingJournals.map((j) => `- \`${j.relativePath}\` (${j.timestamp})`).join("\n")
    : "- _(No new journals; audit existing dreamed profile for staleness.)_";

  return [
    `# Student Dream — ${workspace.courseCode || workspace.title} (\`${sid}\`)`,
    "",
    "1. Read pending journals:\n" + list,
    `2. Cross-check recent Canvas grades/quizzes/annotations (course_id=${workspace.courseId}) via \`openlms_faculty\` MCP if needed.`,
    `3. Update \`students/${sid}/dreamed/mastery.md\`: distill recurring gaps with evidence and **retire** resolved weaknesses.`,
    `4. Update \`students/${sid}/dreamed/pacing.md\`: compare actual pace to the ${workspace.metadata?.weeklyHours ?? 6} hrs/week availability and note whether to speed up, slow down, or adjust projected completion.`,
    `5. Keep \`MEMORY.md\` <= ${MAX_MEMORY_LINES} lines (pointers only).`,
  ].join("\n");
}

export function buildClassDreamPrompt(workspace, studentIds) {
  const files = studentIds.map((sid) => `- \`students/${sid}/dreamed/mastery.md\` & \`students/${sid}/dreamed/pacing.md\``);
  return [
    `# Class Dream — ${workspace.courseCode || workspace.title}`,
    "",
    "1. Read all enrolled students' dreamed profiles:\n" + files.join("\n"),
    "2. Inspect `class-memory.md` and canonical sources under `artifacts/` as needed.",
    `3. Update \`class-memory.md\` with what works vs. causes friction and concrete adaptations for the next ~${workspace.metadata?.bufferDays ?? 28}-day rolling window (projected completion: ${workspace.metadata?.projectedCompletionAt || "adaptive"}).`,
    `4. Keep \`MEMORY.md\` <= ${MAX_MEMORY_LINES} lines.`,
  ].join("\n");
}

export function buildDeanCrossCheckPrompt(courseWorkspaces, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const refs = courseWorkspaces.map((ws) => {
    const dir = path.basename(ws.courseDir);
    return `- \`../courses/${dir}/class-memory.md\` & \`../courses/${dir}/students/${sid}/dreamed/*.md\``;
  });
  return [
    `# Dean Cross-Check Dream — \`${sid}\``,
    "",
    "1. Read (read-only) each enrolled course's class memory and dreamed profiles:\n" + (refs.length ? refs.join("\n") : "- _(No active courses.)_"),
    `2. Update \`students/${sid}.md\` with cross-course weekly load, projected timelines, and transferable learning preferences.`,
    `3. Keep \`MEMORY.md\` <= ${MAX_MEMORY_LINES} lines.`,
  ].join("\n");
}

export class DreamEngine {
  constructor({ commitSnapshots = true, maxMemoryLines = MAX_MEMORY_LINES, maxMemoryBytes = MAX_MEMORY_BYTES } = {}) {
    this.commitSnapshots = commitSnapshots;
    this.maxMemoryLines = maxMemoryLines;
    this.maxMemoryBytes = maxMemoryBytes;
  }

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
    const targets = (studentIds?.length ? studentIds : Object.keys(workspace.students || {})).map((sid) => {
      ensureStudentWorkspace(workspace, sid);
      return sanitizeId(sid, "studentId");
    });

    const state = readDreamState(workspace.courseDir);
    state.students = Object.assign(Object.create(null), state.students);
    const stage1 = [];

    for (const sid of targets) {
      const check = evaluateDreamTrigger(workspace, sid, {
        minPendingJournals,
        maxHoursSinceDream,
        eventType: force ? "dream.requested" : triggerEvent,
      });
      if (!force && !check.due) {
        stage1.push({ studentId: sid, skipped: true, reason: check.reason });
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
        metadata: { courseId: workspace.courseId, studentId: sid, journalCount: check.pendingCount },
      });
      writeTranscript(workspace, {
        runId: run.runId || `dream-student-${sid}`,
        trigger: "dream.student",
        prompt,
        response: run.output || "",
        metadata: { studentId: sid, provider: provider.name, placeholder: Boolean(run.placeholder) },
      });

      if (run.placeholder) {
        stage1.push({ studentId: sid, skipped: false, placeholder: true, watermarkAdvanced: false, pendingJournalsKept: check.pendingCount, run });
        continue;
      }

      const prev = Object.hasOwn(state.students, sid) ? state.students[sid] : null;
      const watermark = new Date().toISOString();
      state.students[sid] = {
        lastDreamAt: watermark,
        consolidatedFiles: [...(prev?.consolidatedFiles ?? []), ...check.pending.map((j) => j.fileName)],
      };
      stage1.push({ studentId: sid, skipped: false, placeholder: false, watermarkAdvanced: true, consolidatedJournals: check.pendingCount, watermark, run });
    }

    const anyReal = stage1.some((r) => !r.skipped && !r.placeholder);
    const anyPlaceholder = stage1.some((r) => r.placeholder);
    let stage2 = { skipped: true, reason: "no_student_updates" };

    if (force || anyReal || anyPlaceholder) {
      const classStudents = Object.keys(workspace.students);
      const prompt = buildClassDreamPrompt(workspace, classStudents);
      const run = await provider.runTurn({
        botId: workspace.botId,
        phase: "dream.class",
        workspace,
        policy: workspace.policy,
        broker,
        prompt,
        metadata: { courseId: workspace.courseId, studentIds: classStudents },
      });
      writeTranscript(workspace, {
        runId: run.runId || "dream-class",
        trigger: "dream.class",
        prompt,
        response: run.output || "",
        metadata: { studentIds: classStudents, provider: provider.name, placeholder: Boolean(run.placeholder) },
      });
      if (!run.placeholder) state.lastClassDreamAt = new Date().toISOString();
      stage2 = { skipped: false, placeholder: Boolean(run.placeholder), studentIds: classStudents, run };
    }

    const persist = anyReal || (!stage2.skipped && !stage2.placeholder);
    const memoryCap = persist
      ? enforceMemoryCap(workspace.memoryPath, workspace.policy, { maxLines: this.maxMemoryLines, maxBytes: this.maxMemoryBytes })
      : null;
    if (persist) writeDreamState(workspace, state);

    const snapshot = this.commitSnapshots && persist
      ? commitMemorySnapshot(workspace.facultyRoot, workspace.courseDir, `dream(${workspace.botId}): consolidate student & class memory`)
      : { committed: false, reason: persist ? "disabled" : "placeholder_run" };

    return { courseId: workspace.courseId, botId: workspace.botId, stage1, stage2, memoryCap, snapshot };
  }

  async runDeanDream({ facultyRootInfo, courseWorkspaces, studentId, provider, onApprovalRequest }) {
    const sid = sanitizeId(studentId, "studentId");
    const enrolled = courseWorkspaces.filter((ws) => ws.students[sid]);
    const readOnlyRoots = enrolled.flatMap((ws) =>
      [ws.classMemoryPath, ws.students[sid].masteryPath, ws.students[sid].pacingPath].map((f) =>
        assertPathAccess(ws.policy, f, "read"),
      ),
    );
    const policy = Object.freeze({ ...facultyRootInfo.deanPolicy, readOnlyRoots: Object.freeze(readOnlyRoots) });
    const prompt = buildDeanCrossCheckPrompt(enrolled, sid);
    const deanProxy = {
      botId: policy.botId,
      courseId: null,
      facultyRoot: facultyRootInfo.facultyRoot,
      deanDir: facultyRootInfo.deanDir,
      courseDir: facultyRootInfo.deanDir,
      policy,
    };

    const run = await provider.runTurn({
      botId: policy.botId,
      phase: "dream.dean",
      workspace: deanProxy,
      policy,
      broker: new PermissionBroker(policy, { onApprovalRequest }),
      prompt,
      metadata: { studentId: sid, courseIds: enrolled.map((w) => w.courseId) },
    });

    const deanMemory = path.join(facultyRootInfo.deanDir, "MEMORY.md");
    const memoryCap = run.placeholder
      ? null
      : enforceMemoryCap(deanMemory, policy, { maxLines: this.maxMemoryLines, maxBytes: this.maxMemoryBytes });
    const snapshot = this.commitSnapshots && !run.placeholder
      ? commitMemorySnapshot(facultyRootInfo.facultyRoot, facultyRootInfo.deanDir, `dream(dean): cross-check student ${sid} across ${enrolled.length} course(s)`)
      : { committed: false, reason: run.placeholder ? "placeholder_run" : "disabled" };

    return { studentId: sid, courseIds: enrolled.map((w) => w.courseId), run, memoryCap, snapshot };
  }
}
