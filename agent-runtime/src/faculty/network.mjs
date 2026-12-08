// Faculty Network coordinator owned by agent-runtime.
// - Resolves agent specs ({ kind: "dean" } | { kind: "course", courseId, mode })
//   into role-scoped SandboxPolicies, PR #12 workspaces, and MCP env options.
// - Mints/revokes per-run tokens (OPENLMS_RUN_TOKEN) so MCP faculty_* tools
//   authenticate with harness-known identity and never see agents.token.
// - Provisions courses & departments via PR #12's faculty/ library.
// - Routes inter-bot consultation (bounded wait, read-only leaf) and work
//   delegation (async return, report-resume via AssignmentLedger).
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
  provisionCourseWorkspace,
  provisionDepartment,
  provisionFacultyRoot,
  updateCourseMetadata,
} from "../../../faculty/src/index.mjs";
import { buildSandboxPolicy, canonicalPath, isInside, isInsideAny, SandboxError, tooBroad } from "../sandbox.mjs";
import { facultyInstructions, openlmsMcpServer } from "../mcp.mjs";
import { AssignmentLedger, CoordinationError } from "./assignments.mjs";
import {
  assignmentEnvelope,
  consultationEnvelope,
  consultationReplyEnvelope,
  escapeEnvelope,
} from "./envelope.mjs";
import { buildFacultyRoster } from "./roster.mjs";

const DEFAULT_CONSULT_WAIT_S = 90;
const MAX_CONSULT_WAIT_S = 150;
const MIN_CONSULT_WAIT_S = 5;

function readTextCapped(filePath, maxBytes = 4000) {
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

function cleanLine(text, max = 300) {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, max);
}

export class FacultyNetwork {
  constructor({ config, runs, startRunCallback, getAgentsUrl, log = () => {} }) {
    this.config = config;
    this.runs = runs;
    this.startRunCallback = startRunCallback;
    this.getAgentsUrl = getAgentsUrl;
    this.log = log;
    this.ledger = new AssignmentLedger({ file: config.assignmentsFile, log });
    this.runTokens = new Map(); // token -> context
  }

  /** Mint an ephemeral per-run bearer token for MCP faculty_* calls. */
  mintRunToken(context) {
    const token = `rt_${crypto.randomBytes(24).toString("hex")}`;
    this.runTokens.set(token, { ...context });
    return token;
  }

  resolveRunToken(header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header || "");
    if (!match) return null;
    const supplied = match[1];
    for (const [stored, ctx] of this.runTokens.entries()) {
      const a = Buffer.from(supplied);
      const b = Buffer.from(stored);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return ctx;
    }
    return null;
  }

  revokeRunToken(token) {
    if (token) this.runTokens.delete(token);
  }

  /** Validate material folders with runtime's sandbox rules before mounting. */
  validateMaterials(folders = []) {
    const home = canonicalPath(this.config.home || os.homedir());
    const facultyRoot = canonicalPath(this.config.facultyRoot);
    const openlmsHome = canonicalPath(this.config.openlmsHome || path.dirname(facultyRoot));
    const valid = [];
    for (const raw of folders || []) {
      if (typeof raw !== "string" || !path.isAbsolute(raw)) {
        throw new SandboxError(`material folder must be an absolute path: ${raw}`);
      }
      const dir = canonicalPath(raw);
      let stat;
      try {
        stat = fs.statSync(dir);
      } catch {
        throw new SandboxError(`material folder does not exist: ${raw}`);
      }
      if (!stat.isDirectory()) throw new SandboxError(`material path is not a folder: ${raw}`);
      if (
        tooBroad(dir, home) ||
        isInside(facultyRoot, dir) ||
        isInside(dir, facultyRoot) ||
        isInside(openlmsHome, dir) ||
        isInside(dir, openlmsHome)
      ) {
        throw new SandboxError(`material folder is too broad to share with an agent: ${raw}`);
      }
      if (!valid.includes(dir)) valid.push(dir);
    }
    return valid;
  }

  /** Filter previously saved source folders safely, dropping missing or disallowed paths. */
  safeExistingMaterials(folders = []) {
    const out = [];
    for (const raw of folders || []) {
      try {
        out.push(...this.validateMaterials([raw]));
      } catch {
        // Folder was deleted or became disallowed; skip rather than breaking the run.
      }
    }
    return [...new Set(out)];
  }

  /** Return skillsRoot only if the sandbox accepts it (avoids failing runs when repo is under a restricted prefix). */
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

  /**
   * Prepare policy, instructions, lane, MCP config, and post-finish hooks for
   * an agent run ({ kind: "dean" } or { kind: "course", courseId, mode? }).
   */
  prepareAgentRun(agentSpec, { materials = [], extraSystemPrompt = "", label = null, lane = null, sessionId = null, providerId = null } = {}) {
    const root = provisionFacultyRoot({
      facultyRoot: this.config.facultyRoot,
      openlmsHome: this.config.openlmsHome,
      initGit: true,
    });
    const isConsult = agentSpec.mode === "consult";

    if (agentSpec.kind === "dean") {
      const role = isConsult ? "consult" : "dean";
      const skillsRoot = this.safeSkillsRoot(root.deanDir);
      const internalReadRoots = skillsRoot ? [skillsRoot] : [];
      const policy = buildSandboxPolicy(
        {
          workspace: root.deanDir,
          writeRoots: isConsult ? [] : [root.departmentsDir],
          readRoots: materials,
          internalReadRoots,
          mode: isConsult ? "consult" : "work",
        },
        this.config,
      );
      const skills = listFacultySkills({ skillsRoot, audience: "dean" });
      const skillsIndex = formatSkillsIndex(skills);
      const systemPrompt = facultyInstructions(policy, extraSystemPrompt, {
        role,
        skillsIndex,
        botLabel: "Dean of Faculty",
      });
      return {
        role,
        botId: "dean",
        botLabel: "Dean of Faculty",
        courseId: null,
        policy,
        lane: lane || (isConsult ? "dean:consult" : "office-hours"),
        pool: isConsult ? "consult" : "work",
        label: label || (isConsult ? "dean consultation" : "office hours"),
        systemPrompt,
        sessionId: isConsult ? null : sessionId,
        scopedCourseId: null,
        onFinish: () => {
          if (!isConsult) {
            try {
              enforceMemoryCap(path.join(root.deanDir, "MEMORY.md"), root.deanPolicy);
            } catch {
              // Best effort memory cap enforcement.
            }
          }
        },
      };
    }

    if (agentSpec.kind === "course") {
      const courseId = String(agentSpec.courseId || "").trim();
      if (!courseId) throw new CoordinationError(422, "agent.courseId is required.");
      const ws = loadCourseWorkspace({
        courseId,
        facultyRoot: this.config.facultyRoot,
        openlmsHome: this.config.openlmsHome,
      });
      if (!ws) throw new CoordinationError(404, `Course workspace not provisioned for course ${courseId}.`);

      const dept = normalizeDepartment(ws.metadata.department || "General Studies");
      const deptInfo = provisionDepartment(root.facultyRoot, dept);
      const role = isConsult ? "consult" : "course";
      const skillsRoot = this.safeSkillsRoot(ws.courseDir);
      const internalReadRoots = [deptInfo.dir, ...(skillsRoot ? [skillsRoot] : [])];
      const readRoots = this.safeExistingMaterials([
        ...(ws.metadata.sourceFolders || []),
        ...(materials || []),
      ]);
      const policy = buildSandboxPolicy(
        {
          workspace: ws.courseDir,
          readRoots,
          internalReadRoots,
          mode: isConsult ? "consult" : "work",
        },
        this.config,
      );

      const botId = `course-${ws.courseId}`;
      const botLabel = ws.courseCode ? `${ws.courseCode} Professor` : `${ws.title} Professor`;
      const skills = listFacultySkills({ skillsRoot, audience: "course" });
      const skillsIndex = formatSkillsIndex(skills);

      // Inject learner profile from Dean's folder as read-only prompt context (never mount dean/).
      const learnerProfile = readTextCapped(path.join(root.deanDir, "students", "student-1.md"), 2500);
      const extraParts = [
        `Course: ${ws.courseCode ? `${ws.courseCode} — ` : ""}${ws.title} (Canvas course_id: ${ws.courseId}, Department of ${dept.name}).`,
        `Department context (read-only): ${deptInfo.contextPath}`,
        learnerProfile ? `Learner cross-course profile (read-only):\n${escapeEnvelope(learnerProfile)}` : "",
        extraSystemPrompt,
      ].filter(Boolean);

      const systemPrompt = facultyInstructions(policy, extraParts.join("\n\n"), {
        role,
        skillsIndex,
        botLabel,
      });

      const savedSession = !isConsult && providerId ? ws.metadata.sessions?.[providerId] || null : null;

      return {
        role,
        botId,
        botLabel,
        courseId: ws.courseId,
        policy,
        lane: lane || (isConsult ? `${botId}:consult` : botId),
        pool: isConsult ? "consult" : "work",
        label: label || (isConsult ? `${botLabel} (consult)` : botLabel),
        systemPrompt,
        sessionId: isConsult ? null : (sessionId ?? savedSession),
        scopedCourseId: ws.courseId,
        onFinish: (run) => {
          if (isConsult) return;
          try {
            enforceMemoryCap(ws.memoryPath, ws.policy);
          } catch {
            // Best effort.
          }
          if (run.sessionId && run.provider) {
            try {
              const latest = loadCourseWorkspace({
                courseId: ws.courseId,
                facultyRoot: this.config.facultyRoot,
                openlmsHome: this.config.openlmsHome,
              });
              if (latest) {
                const sessions = { ...(latest.metadata.sessions || {}), [run.provider]: run.sessionId };
                updateCourseMetadata(latest, { sessions });
              }
            } catch {
              // Best effort session persistence.
            }
          }
        },
      };
    }

    throw new CoordinationError(422, `Unknown agent kind: ${agentSpec?.kind}`);
  }

  buildMcpForRun(policy, { role, scopedCourseId, runToken }) {
    return openlmsMcpServer(this.config, policy, {
      role,
      scopedCourseId,
      runToken,
      agentsUrl: this.getAgentsUrl(),
    });
  }

  roster({ callerCtx = null } = {}) {
    return buildFacultyRoster({
      facultyRoot: this.config.facultyRoot,
      runs: this.runs,
      ledger: this.ledger,
      callerBot: callerCtx?.botId || null,
      role: callerCtx?.role || null,
    });
  }

  /** Provision a PR #12 course workspace + department, optionally kicking off initial work. */
  async openCourse(body, callerCtx) {
    if (callerCtx && callerCtx.role !== "dean") {
      throw new CoordinationError(403, "Only the Dean of Faculty may open and provision courses.");
    }
    const courseId = String(body.course_id ?? body.courseId ?? "").trim();
    const title = cleanLine(body.title || "", 200);
    const code = cleanLine(body.code || body.course_code || "", 40);
    if (!courseId || !/^[1-9]\d*$/.test(courseId)) {
      throw new CoordinationError(422, "course_id must be a positive Canvas course ID.");
    }
    if (!title) throw new CoordinationError(422, "title is required.");

    const hasMaterials = body.materials !== undefined || body.sourceFolders !== undefined;
    let materials;
    if (hasMaterials) {
      materials = this.validateMaterials(body.materials ?? body.sourceFolders ?? []);
      // Prevent the Dean from widening a course's sandbox beyond folders the learner shared with the Dean.
      if (callerCtx) {
        const allowed = callerCtx.allowedReadRoots || [];
        for (const dir of materials) {
          if (!isInsideAny(dir, allowed)) {
            throw new SandboxError(`material folder is outside the learner folders shared with office hours: ${dir}`);
          }
        }
      }
    }

    const hasUrls = body.source_urls !== undefined || body.sourceUrls !== undefined;
    const sourceUrls = hasUrls
      ? (Array.isArray(body.source_urls ?? body.sourceUrls)
          ? (body.source_urls ?? body.sourceUrls).map((u) => String(u).trim()).filter(Boolean)
          : [])
      : undefined;

    const department = body.department !== undefined ? normalizeDepartment(cleanLine(body.department, 100)) : undefined;
    const hasGoalId = body.goal_id !== undefined || body.goalId !== undefined;
    const goalId = hasGoalId ? (body.goal_id ?? body.goalId ?? null) : undefined;
    const goal = body.goal !== undefined ? cleanLine(body.goal, 400) : undefined;
    const syllabusHours =
      body.syllabus_hours != null && Number.isFinite(Number(body.syllabus_hours)) && Number(body.syllabus_hours) > 0
        ? Math.round(Number(body.syllabus_hours) * 10) / 10
        : undefined;

    const ws = provisionCourseWorkspace({
      courseId,
      title,
      courseCode: code || undefined,
      department,
      goalId,
      syllabusHours,
      goal,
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
      const coord = await this.coordinate(
        {
          bot,
          mode: "work",
          message: body.kickoff.trim(),
          done_when: body.done_when || "Initial syllabus and rolling 4-week modules published, with syllabus_hours and authored_through updated.",
        },
        callerCtx || {
          role: "dean",
          botId: "dean",
          botLabel: "Dean of Faculty",
          runId: uniqueRoot,
          rootRunId: uniqueRoot,
          rootLane: "office-hours",
          depth: 0,
          ancestors: ["dean"],
        },
      );
      assignment = coord.assignment || null;
    }

    return {
      course_id: Number(ws.courseId),
      bot,
      code: ws.courseCode,
      title: ws.title,
      department: ws.metadata.department,
      workspace: ws.courseDir,
      assignment,
    };
  }

  /** Coordinate another faculty bot: read-only consult (bounded wait) or async work assignment. */
  async coordinate(body, callerCtx) {
    const bot = String(body.bot || "").trim();
    const mode = body.mode === "work" ? "work" : "consult";
    const message = String(body.message || "").trim();
    const doneWhen = body.done_when || body.doneWhen || null;
    const rawWait = Number(body.wait_seconds ?? body.waitSeconds ?? DEFAULT_CONSULT_WAIT_S);
    const waitSeconds = Number.isFinite(rawWait)
      ? Math.max(MIN_CONSULT_WAIT_S, Math.min(MAX_CONSULT_WAIT_S, rawWait))
      : DEFAULT_CONSULT_WAIT_S;

    // Resolve target bot before enqueueing.
    let agentSpec;
    let botLabel;
    if (bot === "dean") {
      agentSpec = { kind: "dean", mode };
      botLabel = "Dean of Faculty";
    } else if (/^course-[1-9]\d*$/.test(bot)) {
      const courseId = bot.slice("course-".length);
      const ws = loadCourseWorkspace({
        courseId,
        facultyRoot: this.config.facultyRoot,
        openlmsHome: this.config.openlmsHome,
      });
      if (!ws) {
        throw new CoordinationError(404, `No course professor provisioned for ${bot}. Call faculty_roster to see available bots.`);
      }
      agentSpec = { kind: "course", courseId, mode };
      botLabel = ws.courseCode ? `${ws.courseCode} Professor` : `${ws.title} Professor`;
    } else {
      throw new CoordinationError(422, `Unknown bot "${bot}". Use "dean" or "course-<id>" from faculty_roster.`);
    }

    const { assignment, deduped } = this.ledger.enqueue({
      bot,
      botLabel,
      mode,
      message,
      doneWhen,
      caller: callerCtx,
    });

    if (!deduped) {
      const prompt =
        mode === "consult"
          ? consultationEnvelope({ from: callerCtx.botLabel || callerCtx.botId, assignmentId: assignment.id, message })
          : assignmentEnvelope({
              from: callerCtx.botLabel || callerCtx.botId,
              assignmentId: assignment.id,
              message,
              doneWhen,
            });

      const childRun = await this.startRunCallback({
        agent: agentSpec,
        prompt,
        label: mode === "consult" ? `Consult ${botLabel}` : `Work: ${botLabel}`,
        _coordination: {
          rootRunId: assignment.rootRunId,
          rootLane: assignment.rootLane,
          parentRunId: assignment.parentRunId,
          depth: assignment.depth,
          ancestors: assignment.ancestors,
          assignmentId: assignment.id,
        },
      });
      this.ledger.attachRun(assignment.id, childRun.id);

      const onFinished = () => {
        const text =
          childRun.events
            .filter((e) => e.type === "message" && e.text)
            .map((e) => String(e.text).trim())
            .filter(Boolean)
            .join("\n\n") ||
          childRun.result ||
          "";
        this.ledger.complete(assignment.id, {
          status: childRun.status,
          summary: text,
          error: childRun.error,
        });
      };
      if (childRun.finished) onFinished();
      else childRun.once("finished", onFinished);
    }

    if (mode === "work") {
      return {
        assignment: assignment.id,
        bot,
        bot_label: botLabel,
        mode,
        status: assignment.status,
        deduped,
        note: "Queued. Tell the learner you handed this off; their report will resume you automatically when done.",
      };
    }

    // Consult: long-poll event-driven up to waitSeconds.
    const waited = await this.ledger.waitFor(assignment.id, waitSeconds * 1000);
    if (!waited || waited.timedOut) {
      return {
        assignment: assignment.id,
        bot,
        bot_label: botLabel,
        mode,
        status: "pending",
        note: "Still working on your consultation; their answer will arrive as a report when ready.",
      };
    }

    const settled = waited.assignment;
    this.ledger.markInlineDelivered(settled.id);
    if (settled.status !== "completed") {
      return {
        assignment: settled.id,
        bot,
        bot_label: botLabel,
        mode,
        status: settled.status,
        error: settled.error || `Consultation ended with status ${settled.status}.`,
      };
    }

    return {
      assignment: settled.id,
      bot,
      bot_label: botLabel,
      mode,
      status: "completed",
      reply: consultationReplyEnvelope({
        from: `${botLabel} (bot)`,
        assignmentId: settled.id,
        reply: settled.summary,
      }),
    };
  }

  /** Course agent updates whitelisted metadata fields in its own host-owned state/<id>.json. */
  updateCourseState(body, callerCtx) {
    if (!callerCtx || callerCtx.role !== "course" || !callerCtx.courseId) {
      throw new CoordinationError(403, "Only a course professor work run may update course state.");
    }
    const ws = loadCourseWorkspace({
      courseId: callerCtx.courseId,
      facultyRoot: this.config.facultyRoot,
      openlmsHome: this.config.openlmsHome,
    });
    if (!ws) throw new CoordinationError(404, `Course workspace not found for ${callerCtx.courseId}.`);

    const patch = {};
    if (body.syllabus_hours !== undefined) {
      const h = Number(body.syllabus_hours);
      if (!Number.isFinite(h) || h <= 0 || h > 2000) {
        throw new CoordinationError(422, "syllabus_hours must be a number between 0 and 2000.");
      }
      patch.syllabusHours = Math.round(h * 10) / 10;
    }
    if (body.authored_through !== undefined) {
      patch.authoredThroughAt = body.authored_through ? String(body.authored_through).trim().slice(0, 64) : null;
    }
    if (body.projected_completion !== undefined) {
      patch.projectedCompletionAt = body.projected_completion ? String(body.projected_completion).trim().slice(0, 64) : null;
    }
    if (body.status_note !== undefined) {
      patch.statusNote = body.status_note ? cleanLine(body.status_note, 300) : null;
    }
    if (Object.keys(patch).length === 0) {
      throw new CoordinationError(422, "Provide at least one field: syllabus_hours, authored_through, projected_completion, or status_note.");
    }

    const updated = updateCourseMetadata(ws, patch);
    return {
      course_id: Number(updated.courseId),
      syllabus_hours: updated.syllabusHours ?? null,
      authored_through: updated.authoredThroughAt ?? null,
      projected_completion: updated.projectedCompletionAt ?? null,
      status_note: updated.statusNote ?? null,
    };
  }
}
