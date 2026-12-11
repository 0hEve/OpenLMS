// Faculty Network coordinator owned by agent-runtime:
// role-scoped sandboxes, per-run tokens, PR #12 course provisioning, and inter-bot coordination.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  enforceMemoryCap,
  formatSkillsIndex,
  listFacultySkills,
  loadCourseWorkspace,
  normalizeDepartment,
  openBuildTasks,
  provisionCourseWorkspace,
  provisionDepartment,
  provisionFacultyRoot,
  updateCourseMetadata,
} from "../../../faculty/src/index.mjs";
import { buildSandboxPolicy, canonicalPath, isInsideAny, SandboxError, validateMaterialDir } from "../sandbox.mjs";
import { facultyInstructions, openlmsMcpServer } from "../mcp.mjs";
import { AssignmentLedger, CoordinationError } from "./assignments.mjs";
import { assignmentEnvelope, consultationEnvelope, consultationReplyEnvelope, deanReplyEnvelope, escapeEnvelope } from "./envelope.mjs";
import { buildFacultyRoster } from "./roster.mjs";
import { INTERRUPTED_NOTE } from "../resumer.mjs";

const cleanLine = (s, max = 300) => String(s ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);

// A new course's first turn: the syllabus, then the plan. Building the plan comes after.
const KICKOFF_PLAN = [
  "How to start: this turn, (1) study the sources, research the subject and design the course your way, then publish its syllabus (`set_syllabus`, `faculty_course_update({ syllabus_hours })`),",
  "then (2) lay out the authoring tasks for the first rolling horizon, in the order the learner will meet them, with `faculty_course_update({ add_tasks })`.",
  "Author no module content in this turn. Once you report, OpenLMS wakes you to build the plan a few tasks at a time.",
].join(" ");

function readCapped(filePath, maxBytes = 2500) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const text = fs.readFileSync(filePath, "utf8");
    return Buffer.byteLength(text, "utf8") > maxBytes
      ? `${Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8")}\n…`
      : text;
  } catch {
    return "";
  }
}

export class FacultyNetwork {
  constructor({ config, runs, startRunCallback, getAgentsUrl, continueBuild = () => {}, whenUsageBack = (key, resume) => setTimeout(resume, 60_000).unref?.(), log = () => {} }) {
    this.config = config;
    this.whenUsageBack = whenUsageBack;
    this.runs = runs;
    this.startRunCallback = startRunCallback;
    this.continueBuild = continueBuild;
    this.getAgentsUrl = getAgentsUrl;
    this.log = log;
    this.ledger = new AssignmentLedger({ file: config.assignmentsFile, log });
    this.runTokens = new Map();
  }

  mintRunToken(ctx) {
    const token = `rt_${crypto.randomBytes(24).toString("hex")}`;
    // Keep the caller's object: it learns its runId once the run starts.
    this.runTokens.set(token, ctx);
    return token;
  }

  resolveRunToken(header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header || "");
    if (!match) return null;
    const supplied = Buffer.from(match[1]);
    for (const [stored, ctx] of this.runTokens.entries()) {
      const expected = Buffer.from(stored);
      if (supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected)) return ctx;
    }
    return null;
  }

  revokeRunToken(token) {
    if (token) this.runTokens.delete(token);
  }

  sandboxRoots() {
    const facultyRoot = canonicalPath(this.config.facultyRoot);
    return {
      home: canonicalPath(this.config.home || os.homedir()),
      facultyRoot,
      openlmsHome: canonicalPath(this.config.openlmsHome || path.dirname(facultyRoot)),
    };
  }

  validateMaterials(folders = []) {
    const roots = this.sandboxRoots();
    return [...new Set((folders || []).map((raw) => validateMaterialDir(raw, roots)))];
  }

  safeExistingMaterials(folders = []) {
    const roots = this.sandboxRoots();
    const out = [];
    for (const raw of folders || []) {
      try {
        out.push(validateMaterialDir(raw, roots));
      } catch {
        // Folder removed or disallowed since saved.
      }
    }
    return [...new Set(out)];
  }

  safeSkillsRoot(workspace) {
    const candidate = this.config.skillsRoot;
    if (!candidate || !fs.existsSync(candidate)) return null;
    try {
      buildSandboxPolicy({ workspace, internalReadRoots: [candidate] }, this.config);
      return candidate;
    } catch (err) {
      this.log(`[faculty] skipping skillsRoot ${candidate}: ${err.message}`);
      return null;
    }
  }

  prepareAgentRun(agentSpec, { materials = [], extraSystemPrompt = "", label = null, lane = null, sessionId = null, providerId = null, memory = false } = {}) {
    const root = provisionFacultyRoot({ facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome, initGit: true });
    const isConsult = agentSpec.mode === "consult";

    if (agentSpec.kind === "dean") {
      const role = isConsult ? "consult" : "dean";
      const skillsRoot = this.safeSkillsRoot(root.deanDir);
      const policy = buildSandboxPolicy(
        {
          workspace: root.deanDir,
          writeRoots: isConsult ? [] : [root.departmentsDir],
          readRoots: materials,
          internalReadRoots: skillsRoot ? [skillsRoot] : [],
          mode: isConsult ? "consult" : "work",
        },
        this.config,
      );
      const skillsIndex = formatSkillsIndex(listFacultySkills({ skillsRoot, audience: "dean" }));
      return {
        role,
        botId: "dean",
        botLabel: "Dean of Faculty",
        courseId: null,
        policy,
        lane: lane || (isConsult ? "dean:consult" : "office-hours"),
        pool: isConsult ? "consult" : "work",
        label: label || (isConsult ? "dean consultation" : "office hours"),
        systemPrompt: facultyInstructions(policy, extraSystemPrompt, { role, skillsIndex, botLabel: "Dean of Faculty" }),
        sessionId: isConsult || memory ? null : sessionId,
        scopedCourseId: null,
        onFinish: () => {
          if (!isConsult) {
            try {
              enforceMemoryCap(path.join(root.deanDir, "MEMORY.md"), root.deanPolicy);
            } catch {}
          }
        },
      };
    }

    if (agentSpec.kind === "course") {
      const courseId = String(agentSpec.courseId || "").trim();
      if (!courseId) throw new CoordinationError(422, "agent.courseId is required.");
      const ws = loadCourseWorkspace({ courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
      if (!ws) throw new CoordinationError(404, `Course workspace not provisioned for course ${courseId}.`);

      const dept = normalizeDepartment(ws.metadata.department || "General Studies");
      const deptInfo = provisionDepartment(root.facultyRoot, dept);
      const role = isConsult ? "consult" : "course";
      const skillsRoot = this.safeSkillsRoot(ws.courseDir);
      const policy = buildSandboxPolicy(
        {
          workspace: ws.courseDir,
          readRoots: this.safeExistingMaterials([...(ws.metadata.sourceFolders || []), ...(materials || [])]),
          internalReadRoots: [deptInfo.dir, ...(skillsRoot ? [skillsRoot] : [])],
          mode: isConsult ? "consult" : "work",
        },
        this.config,
      );

      const botId = `course-${ws.courseId}`;
      const botLabel = ws.courseCode ? `${ws.courseCode} Professor` : `${ws.title} Professor`;
      // Consultations author nothing, so they get the quality standard by path only.
      const skillsIndex = formatSkillsIndex(listFacultySkills({ skillsRoot, audience: "course" }), { inline: !isConsult });
      const learnerProfile = readCapped(path.join(root.deanDir, "students", "student-1.md"));
      const extra = [
        `Course: ${ws.courseCode ? `${ws.courseCode} — ` : ""}${ws.title} (Canvas course_id: ${ws.courseId}, Department of ${dept.name}).`,
        `Department context (read-only): ${deptInfo.contextPath}`,
        learnerProfile && `Learner cross-course profile (read-only):\n${escapeEnvelope(learnerProfile)}`,
        extraSystemPrompt,
      ]
        .filter(Boolean)
        .join("\n\n");

      // The learner's chat with the professor keeps its own session per thread (OpenLMS saves it),
      // apart from the course's working session, which event and build turns resume.
      const chat = !isConsult && agentSpec.chat === true;
      // Read the saved session when the run starts, not when it is queued: a run
      // ahead of it in the lane may save a new one or forget a broken one.
      let resumeSession = null;
      const resolveSession = () => {
        if (isConsult || memory) return null;
        if (chat) return sessionId;
        if (sessionId) return (resumeSession = sessionId);
        const latest = providerId
          ? loadCourseWorkspace({ courseId: ws.courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome })
          : null;
        return (resumeSession = latest?.metadata.sessions?.[providerId] || null);
      };
      return {
        role,
        botId,
        botLabel,
        courseId: ws.courseId,
        policy,
        lane: lane || (isConsult ? `${botId}:consult` : chat ? `${botId}:chat` : botId),
        pool: isConsult ? "consult" : "work",
        label: label || (isConsult ? `${botLabel} (consult)` : chat ? `${botLabel} (chat)` : botLabel),
        systemPrompt: facultyInstructions(policy, extra, { role, skillsIndex, botLabel }),
        sessionId: isConsult ? null : sessionId,
        resolveSession,
        scopedCourseId: ws.courseId,
        onFinish: (run) => {
          if (isConsult) return;
          try {
            enforceMemoryCap(ws.memoryPath, ws.policy);
          } catch {}
          // Dreams and chats leave the course's saved session alone.
          if (memory || chat) return;
          // A saved session that fails to resume would fail every later turn: forget it.
          // One cut off by a usage limit is fine, and its resumed turn carries on in it.
          const forget = run.status === "failed" && !run.usageLimit && resumeSession && run.provider;
          if (forget || (run.sessionId && run.provider)) {
            try {
              const latest = loadCourseWorkspace({ courseId: ws.courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
              if (latest) {
                const sessions = { ...(latest.metadata.sessions || {}) };
                if (forget) delete sessions[run.provider];
                else sessions[run.provider] = run.sessionId;
                updateCourseMetadata(latest, { sessions });
              }
            } catch {}
          }
        },
      };
    }

    throw new CoordinationError(422, `Unknown agent kind: ${agentSpec?.kind}`);
  }

  buildMcpForRun(policy, { role, scopedCourseId, runToken, lane = null }) {
    return openlmsMcpServer(this.config, policy, { role, scopedCourseId, runToken, lane, agentsUrl: this.getAgentsUrl() });
  }

  roster({ callerCtx = null } = {}) {
    return buildFacultyRoster({ facultyRoot: this.config.facultyRoot, runs: this.runs, ledger: this.ledger, callerBot: callerCtx?.botId || null, role: callerCtx?.role || null });
  }

  async openCourse(body, callerCtx) {
    if (callerCtx && callerCtx.role !== "dean") throw new CoordinationError(403, "Only the Dean of Faculty may open and provision courses.");
    const courseId = String(body.course_id ?? body.courseId ?? "").trim();
    const title = cleanLine(body.title || "", 200);
    const code = cleanLine(body.code || body.course_code || "", 40);
    if (!/^[1-9]\d*$/.test(courseId)) throw new CoordinationError(422, "course_id must be a positive Canvas course ID.");
    if (!title) throw new CoordinationError(422, "title is required.");

    let materials;
    if (body.materials !== undefined || body.sourceFolders !== undefined) {
      materials = this.validateMaterials(body.materials ?? body.sourceFolders ?? []);
      if (callerCtx) {
        const allowed = callerCtx.allowedReadRoots || [];
        for (const dir of materials) {
          if (!isInsideAny(dir, allowed)) throw new SandboxError(`material path is outside the learner folders and files shared with office hours: ${dir}`);
        }
      }
    }

    const rawUrls = body.source_urls ?? body.sourceUrls;
    const sourceUrls = rawUrls !== undefined ? (Array.isArray(rawUrls) ? rawUrls.map((u) => String(u).trim()).filter(Boolean) : []) : undefined;
    const syllabusHours =
      body.syllabus_hours != null && Number.isFinite(Number(body.syllabus_hours)) && Number(body.syllabus_hours) > 0
        ? Math.round(Number(body.syllabus_hours) * 10) / 10
        : undefined;

    const existing = loadCourseWorkspace({ courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
    if (existing?.metadata.closedAt) throw new CoordinationError(409, `Course ${courseId} was ${existing.metadata.closedAs}. Open a new course instead.`);

    const ws = provisionCourseWorkspace({
      courseId,
      title,
      courseCode: code || undefined,
      department: body.department !== undefined ? normalizeDepartment(cleanLine(body.department, 100)) : undefined,
      goalId: body.goal_id !== undefined || body.goalId !== undefined ? (body.goal_id ?? body.goalId ?? null) : undefined,
      syllabusHours,
      goal: body.goal !== undefined ? cleanLine(body.goal, 400) : undefined,
      weeklyAvailability: body.weekly_availability ?? body.weeklyAvailability ?? undefined,
      weeklyHours: body.weekly_hours ?? body.weeklyHours ?? undefined,
      sourceFolders: materials,
      sourceUrls,
      facultyRoot: this.config.facultyRoot,
      openlmsHome: this.config.openlmsHome,
      initGit: true,
    });

    const bot = `course-${ws.courseId}`;
    let assignment = null;
    if (typeof body.kickoff === "string" && body.kickoff.trim()) {
      const uniqueRoot = `rails_${crypto.randomUUID()}`;
      const target = cleanLine(body.done_when || "", 1000);
      const message = [body.kickoff.trim(), target && `The Dean's target for the whole build: ${target}`, KICKOFF_PLAN].filter(Boolean).join("\n\n");
      const coord = await this.coordinate(
        { bot, mode: "work", message, done_when: "Syllabus published and the first horizon's authoring tasks laid out in your build plan." },
        callerCtx || { role: "dean", botId: "dean", botLabel: "Dean of Faculty", runId: uniqueRoot, rootRunId: uniqueRoot, rootLane: "office-hours", depth: 0, ancestors: ["dean"] },
      );
      assignment = coord.assignment || null;
    }

    return { course_id: Number(ws.courseId), bot, code: ws.courseCode, title: ws.title, department: ws.metadata.department, workspace: ws.courseDir, assignment };
  }

  async coordinate(body, callerCtx) {
    const bot = String(body.bot || "").trim();
    const mode = body.mode === "work" ? "work" : "consult";
    const message = String(body.message || "").trim();
    const doneWhen = body.done_when || body.doneWhen || null;
    const rawWait = Number(body.wait_seconds ?? body.waitSeconds ?? 90);
    const waitSeconds = Number.isFinite(rawWait) ? Math.max(5, Math.min(150, rawWait)) : 90;

    if (body.answers) return this.answer(String(body.answers), message, callerCtx);

    let agentSpec;
    let botLabel;
    if (bot === "dean") {
      agentSpec = { kind: "dean", mode };
      botLabel = "Dean of Faculty";
    } else if (/^course-[1-9]\d*$/.test(bot)) {
      const courseId = bot.slice(7);
      const ws = loadCourseWorkspace({ courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
      if (!ws) throw new CoordinationError(404, `No course professor provisioned for ${bot}. Call faculty_roster to see available bots.`);
      if (ws.metadata.closedAt) throw new CoordinationError(409, `${bot} was ${ws.metadata.closedAs}; it takes no more work.`);
      agentSpec = { kind: "course", courseId, mode };
      botLabel = ws.courseCode ? `${ws.courseCode} Professor` : `${ws.title} Professor`;
    } else {
      throw new CoordinationError(422, `Unknown bot "${bot}". Use "dean" or "course-<id>" from faculty_roster.`);
    }

    const { assignment, deduped } = this.ledger.enqueue({ bot, botLabel, mode, message, doneWhen, caller: callerCtx });
    if (!deduped) {
      const prompt =
        mode === "consult"
          ? consultationEnvelope({ from: callerCtx.botLabel || callerCtx.botId, assignmentId: assignment.id, message })
          : assignmentEnvelope({ from: callerCtx.botLabel || callerCtx.botId, assignmentId: assignment.id, message, doneWhen });

      await this.startAssignmentRun(assignment, agentSpec, prompt, mode === "consult" ? `Consult ${botLabel}` : `Work: ${botLabel}`);
    }

    if (mode === "work") {
      return { assignment: assignment.id, bot, bot_label: botLabel, mode, status: assignment.status, deduped, note: "Queued. Their report will resume you automatically when done." };
    }

    const waited = await this.ledger.waitFor(assignment.id, waitSeconds * 1000);
    if (!waited || waited.timedOut) {
      return { assignment: assignment.id, bot, bot_label: botLabel, mode, status: "pending", note: "Still working; answer will arrive as a report when ready." };
    }

    const settled = waited.assignment;
    this.ledger.markInlineDelivered(settled.id);
    if (settled.status !== "completed") {
      return { assignment: settled.id, bot, bot_label: botLabel, mode, status: settled.status, error: settled.error || `Consultation ended with status ${settled.status}.` };
    }
    return {
      assignment: settled.id,
      bot,
      bot_label: botLabel,
      mode,
      status: "completed",
      reply: consultationReplyEnvelope({ from: `${botLabel} (bot)`, assignmentId: settled.id, reply: settled.summary }),
    };
  }

  /** `basePrompt`: the assignment's prompt without the interrupted note, for a later pause. */
  async startAssignmentRun(assignment, agentSpec, prompt, label, basePrompt = prompt) {
    let childRun;
    try {
      childRun = await this.startRunCallback({
        agent: agentSpec,
        prompt,
        label,
        _coordination: {
          rootRunId: assignment.rootRunId,
          rootLane: assignment.rootLane,
          parentRunId: assignment.parentRunId,
          depth: assignment.depth,
          ancestors: assignment.ancestors,
          assignmentId: assignment.id,
        },
      });
    } catch (error) {
      // A run that never started must not stay queued: a retry would be deduped onto it.
      this.ledger.complete(assignment.id, { status: "failed", error: error.message });
      throw error;
    }
    this.ledger.attachRun(assignment.id, childRun.id);

    const finishAssignment = () => {
      // Cut off by a usage limit: the assignment stays open and runs again when usage is back.
      if (childRun.status === "failed" && childRun.usageLimit && !childRun.cancelRequested) {
        const paused = this.ledger.pause(assignment.id, { agentSpec, prompt: basePrompt, label });
        if (paused) return this.resumeWhenUsageBack(paused.id);
      }
      const text =
        childRun.events.filter((e) => e.type === "message" && e.text).map((e) => String(e.text).trim()).filter(Boolean).join("\n\n") ||
        childRun.result ||
        "";
      if (assignment.mode !== "work") {
        this.ledger.complete(assignment.id, { status: childRun.status, summary: text, error: childRun.error });
        return;
      }
      const settled = this.ledger.finishTurn(assignment.id, { status: childRun.status, summary: text, error: childRun.error });
      // Finished course work (the kickoff above all) leaves a plan: keep building it. Not while it waits on the Dean.
      if (agentSpec.kind === "course" && settled?.status === "completed") this.continueBuild(agentSpec.courseId);
    };
    if (childRun.finished) finishAssignment();
    else childRun.once("finished", finishAssignment);
  }

  resumeWhenUsageBack(id) {
    this.whenUsageBack(`assignment:${id}`, async () => {
      const resume = this.ledger.unpause(id);
      if (!resume) return; // cancelled or settled meanwhile
      this.log(`[faculty] resuming assignment ${id} after the usage limit`);
      await this.startAssignmentRun(this.ledger.get(id), resume.agentSpec, `${INTERRUPTED_NOTE}\n\n${resume.prompt}`, resume.label, resume.prompt);
    });
  }

  /** At startup: assignments a usage limit paused before the last quit. */
  resumePaused() {
    for (const rec of this.ledger.list({ activeOnly: true })) if (rec.paused) this.resumeWhenUsageBack(rec.id);
  }

  /** The Dean answers a professor on an instruction: the professor resumes the same conversation. */
  async answer(assignmentId, message, callerCtx) {
    if (callerCtx?.role !== "dean") throw new CoordinationError(403, "Only the Dean answers on its instructions; write back with faculty_ask_dean.");
    const rec = this.ledger.get(assignmentId);
    const courseId = rec && /^course-[1-9]\d*$/.test(rec.bot) ? rec.bot.slice(7) : null;
    const ws = courseId && loadCourseWorkspace({ courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
    if (rec && !ws) throw new CoordinationError(404, `No course professor provisioned for ${rec.bot}.`);
    if (ws?.metadata.closedAt) throw new CoordinationError(409, `${rec.bot} was ${ws.metadata.closedAs}; it takes no more work.`);
    const reopened = this.ledger.reply(assignmentId, callerCtx, message);
    const prompt = deanReplyEnvelope({ from: callerCtx.botLabel || callerCtx.botId, assignmentId, message: String(message).trim() });
    await this.startAssignmentRun(reopened, { kind: "course", courseId, mode: "work" }, prompt, `Work: ${reopened.botLabel}`);
    return {
      assignment: assignmentId,
      bot: reopened.bot,
      bot_label: reopened.botLabel,
      mode: "work",
      status: "running",
      note: "Sent. Their reply or report will resume you automatically.",
    };
  }

  /** A professor writes back to the Dean on the instruction it is working on. */
  askDean(body, callerCtx) {
    const rec = callerCtx?.role === "course" && callerCtx.assignmentId ? this.ledger.get(callerCtx.assignmentId) : null;
    if (!rec || rec.requesterBot !== "dean" || rec.bot !== callerCtx.botId) {
      throw new CoordinationError(403, "Only a course professor working on an instruction from the Dean may write back to it.");
    }
    this.ledger.ask(rec.id, callerCtx.runId, body.message);
    return { assignment: rec.id, status: "sent", note: "Sent to the Dean. End your turn now; its reply resumes you here." };
  }

  /**
   * Retire a course's professor once the Dean drops or completes the course.
   * The workspace and its memory stay on disk; the course leaves the roster,
   * takes no events, work or dreams. Returns the bot whose work to stop.
   */
  closeCourse(courseId, body, callerCtx) {
    const id = String(courseId ?? "").trim();
    // The Dean closes any course; a professor may only mark its own course completed.
    const ownCompletion = callerCtx?.role === "course" && String(callerCtx.courseId) === id && body.outcome === "completed";
    if (callerCtx && callerCtx.role !== "dean" && !ownCompletion) {
      throw new CoordinationError(403, "Only the Dean may close courses; a professor may only mark its own course completed.");
    }
    if (!/^[1-9]\d*$/.test(id)) throw new CoordinationError(422, "course_id must be a positive Canvas course ID.");
    const outcome = body.outcome === "completed" ? "completed" : body.outcome === "dropped" ? "dropped" : null;
    if (!outcome) throw new CoordinationError(422, "outcome must be 'dropped' or 'completed'.");
    const reason = cleanLine(body.reason, 300);
    if (reason.length < 10) throw new CoordinationError(422, "reason must say why the course is closing.");
    const ws = loadCourseWorkspace({ courseId: id, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
    if (!ws) return { course_id: Number(id), bot: null, closed_as: outcome, note: "No course professor was provisioned for this course." };

    const m = ws.metadata.closedAt
      ? ws.metadata
      : updateCourseMetadata(ws, { closedAt: new Date().toISOString(), closedAs: outcome, closeReason: reason });
    return { course_id: Number(id), bot: `course-${id}`, code: ws.courseCode, title: ws.title, closed_as: m.closedAs, closed_at: m.closedAt };
  }

  /**
   * Rename a course in its professor's record (roster label, AGENTS.md).
   * The MCP tool renames the Canvas course to match. The Dean renames any
   * course; a professor renames only its own.
   */
  renameCourse(courseId, body, callerCtx) {
    const id = String(courseId ?? "").trim();
    const ownCourse = callerCtx?.role === "course" && String(callerCtx.courseId) === id;
    if (callerCtx && callerCtx.role !== "dean" && !ownCourse) {
      throw new CoordinationError(403, "Only the Dean may rename other courses; a professor may only rename its own.");
    }
    if (!/^[1-9]\d*$/.test(id)) throw new CoordinationError(422, "course_id must be a positive Canvas course ID.");
    const code = body.code !== undefined ? cleanLine(body.code, 40) : undefined;
    const title = body.title !== undefined ? cleanLine(body.title, 200) : undefined;
    if (!code && !title) throw new CoordinationError(422, "Provide a new code, title, or both.");
    const ws = loadCourseWorkspace({ courseId: id, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
    if (!ws) throw new CoordinationError(404, `Course workspace not found for ${id}.`);
    if (ws.metadata.closedAt) throw new CoordinationError(409, `Course ${id} was ${ws.metadata.closedAs}; it can no longer be renamed.`);

    const renamed = provisionCourseWorkspace({
      courseId: id,
      courseCode: code || undefined,
      title: title || undefined,
      facultyRoot: this.config.facultyRoot,
      openlmsHome: this.config.openlmsHome,
      initGit: true,
    });
    return { course_id: Number(id), bot: `course-${id}`, code: renamed.courseCode, title: renamed.title };
  }

  updateCourseState(body, callerCtx) {
    if (!callerCtx || callerCtx.role !== "course" || !callerCtx.courseId) {
      throw new CoordinationError(403, "Only a course professor work run may update course state.");
    }
    const ws = loadCourseWorkspace({ courseId: callerCtx.courseId, facultyRoot: this.config.facultyRoot, openlmsHome: this.config.openlmsHome });
    if (!ws) throw new CoordinationError(404, `Course workspace not found for ${callerCtx.courseId}.`);

    const patch = {};
    if (body.syllabus_hours !== undefined) {
      const h = Number(body.syllabus_hours);
      if (!Number.isFinite(h) || h <= 0 || h > 2000) throw new CoordinationError(422, "syllabus_hours must be between 0 and 2000.");
      patch.syllabusHours = Math.round(h * 10) / 10;
    }
    if (body.authored_through !== undefined) patch.authoredThroughAt = body.authored_through ? cleanLine(body.authored_through, 64) : null;
    if (body.projected_completion !== undefined) patch.projectedCompletionAt = body.projected_completion ? cleanLine(body.projected_completion, 64) : null;
    if (body.status_note !== undefined) patch.statusNote = body.status_note ? cleanLine(body.status_note, 300) : null;
    if (body.course_complete !== undefined) {
      if (typeof body.course_complete !== "boolean") throw new CoordinationError(422, "course_complete must be true or false.");
      patch.completedAt = body.course_complete ? ws.metadata.completedAt || new Date().toISOString() : null;
    }
    if (["add_tasks", "done_tasks", "drop_tasks"].some((key) => body[key] !== undefined)) {
      patch.buildTasks = applyTaskChanges(ws.metadata.buildTasks || [], body);
    }
    if (!Object.keys(patch).length) {
      throw new CoordinationError(422, "Provide syllabus_hours, authored_through, projected_completion, status_note, course_complete, add_tasks, done_tasks, or drop_tasks.");
    }

    const u = updateCourseMetadata(ws, patch);
    return {
      course_id: Number(u.courseId),
      syllabus_hours: u.syllabusHours ?? null,
      authored_through: u.authoredThroughAt ?? null,
      projected_completion: u.projectedCompletionAt ?? null,
      status_note: u.statusNote ?? null,
      completed_at: u.completedAt ?? null,
      open_tasks: openBuildTasks(u).map(({ id, title }) => ({ id, title })),
    };
  }
}

const MAX_TASKS = 300;
const MAX_NEW_TASKS = 40;

/** Add tasks to a build plan, or close them as done or dropped. Ids (t1, t2...) are never reused. */
export function applyTaskChanges(tasks, body) {
  const list = (key) => {
    if (body[key] === undefined) return [];
    if (!Array.isArray(body[key])) throw new CoordinationError(422, `${key} must be an array.`);
    return body[key];
  };
  const added = list("add_tasks").map((title) => cleanLine(title, 200)).filter(Boolean);
  if (added.length > MAX_NEW_TASKS) throw new CoordinationError(422, `Add at most ${MAX_NEW_TASKS} tasks at a time.`);

  const now = new Date().toISOString();
  const next = tasks.map((task) => ({ ...task }));
  const byId = new Map(next.map((task) => [task.id, task]));
  for (const [key, status] of [["done_tasks", "done"], ["drop_tasks", "dropped"]]) {
    for (const id of list(key)) {
      const task = byId.get(String(id));
      if (!task) throw new CoordinationError(422, `Your build plan has no task ${id}.`);
      if (task.status === "open") Object.assign(task, { status, closedAt: now });
    }
  }
  let seq = next.reduce((max, task) => Math.max(max, Number(String(task.id).slice(1)) || 0), 0);
  for (const title of added) next.push({ id: `t${(seq += 1)}`, title, status: "open", addedAt: now });
  // Keep the plan bounded: forget the oldest finished tasks first.
  while (next.length > MAX_TASKS) {
    const finished = next.findIndex((task) => task.status !== "open");
    if (finished < 0) throw new CoordinationError(422, `A build plan holds at most ${MAX_TASKS} open tasks.`);
    next.splice(finished, 1);
  }
  return next;
}
