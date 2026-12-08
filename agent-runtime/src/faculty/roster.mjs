// Server-side safe faculty roster builder.
// Reads host-owned state/<id>.json, department CONTEXT.md headings, and bounded
// excerpts of MEMORY.md and class-memory.md. Never opens solution_keys/ or
// transcripts/, so the Dean can see course status without filesystem access
// into sibling courses.
import fs from "node:fs";
import path from "node:path";

import { listCourseWorkspaces, listDepartments, normalizeDepartment } from "../../../faculty/src/index.mjs";
import { escapeEnvelope } from "./envelope.mjs";

const EXCERPT_BYTES = 1500;

function singleLine(text) {
  return String(text ?? "").replace(/[\r\n]+/g, " ").trim();
}

function readExcerpt(filePath, maxBytes = EXCERPT_BYTES) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile()) return "";
    const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
    const fd = fs.openSync(filePath, "r");
    try {
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const text = buf.subarray(0, n).toString("utf8").trim();
      return stat.size > maxBytes ? `${text}\n…` : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

/**
 * Build the faculty roster for the Dean, course agents, and UI.
 * @param {{ facultyRoot: string, runs: import("../runs.mjs").RunRegistry, ledger: import("./assignments.mjs").AssignmentLedger, callerBot?: string|null, role?: string|null }} opts
 */
export function buildFacultyRoster({ facultyRoot, runs, ledger, callerBot = null, role = null }) {
  const workspaces = listCourseWorkspaces({ facultyRoot });
  const diskDepts = listDepartments({ facultyRoot });

  const deptMap = new Map();
  for (const d of diskDepts) {
    deptMap.set(d.slug, {
      slug: d.slug,
      name: d.name,
      courses: [],
    });
  }

  const courses = workspaces.map((ws) => {
    const dept = normalizeDepartment(ws.department || "General Studies");
    if (!deptMap.has(dept.slug)) {
      deptMap.set(dept.slug, { slug: dept.slug, name: dept.name, courses: [] });
    }
    const bot = `course-${ws.courseId}`;
    const state = runs ? runs.laneState(bot) : "idle";
    // Only the Dean (role === "dean") or the course itself may read memory excerpts;
    // admin/browser callers and consult/colleague bots receive metadata only.
    const includeExcerpts = role === "dean" || (callerBot && callerBot === bot);
    const memoryExcerpt = includeExcerpts ? readExcerpt(path.join(ws.courseDir, "MEMORY.md")) : "";
    const classMemoryExcerpt = includeExcerpts ? readExcerpt(path.join(ws.courseDir, "class-memory.md")) : "";
    const entry = {
      course_id: Number.isFinite(Number(ws.courseId)) ? Number(ws.courseId) : ws.courseId,
      code: singleLine(ws.courseCode || `COURSE-${ws.courseId}`),
      title: singleLine(ws.title),
      department: dept.slug,
      department_name: singleLine(dept.name),
      goal_id: ws.goalId || null,
      bot,
      state,
      syllabus_hours: ws.syllabusHours ?? null,
      authored_through: ws.authoredThroughAt || null,
      projected_completion: ws.projectedCompletionAt || null,
      status_note: ws.statusNote ? singleLine(ws.statusNote) : null,
      weekly_hours: ws.weeklyHours ?? null,
      ...(includeExcerpts
        ? {
            memory_excerpt: memoryExcerpt || null,
            class_memory_excerpt: classMemoryExcerpt || null,
          }
        : {}),
    };
    deptMap.get(dept.slug).courses.push({
      course_id: entry.course_id,
      code: entry.code,
      title: entry.title,
      bot: entry.bot,
      state: entry.state,
    });
    return entry;
  });

  const departments = [...deptMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const assignments = ledger
    ? ledger
        .list({ rootLane: "office-hours" })
        .slice(-20)
        .map((r) => ledger.publicView(r))
    : [];
  const activeAssignments = assignments.filter((a) => a.status === "queued" || a.status === "running");

  const digestLines = [];
  if (courses.length === 0) {
    digestLines.push("No course professors provisioned yet.");
  } else {
    digestLines.push("Departments and active Course Professors:");
    for (const d of departments) {
      if (!d.courses.length) continue;
      const list = d.courses
        .map((c) => {
          const full = courses.find((x) => x.bot === c.bot);
          const bits = [`${c.code} (${c.title})`, `bot=${c.bot}`, `state=${c.state}`];
          if (full?.syllabus_hours) bits.push(`syllabus=${full.syllabus_hours}h`);
          if (full?.authored_through) bits.push(`authored_through=${full.authored_through}`);
          if (full?.status_note) bits.push(`note=${full.status_note}`);
          return bits.join(", ");
        })
        .join("; ");
      digestLines.push(`- Department of ${d.name} (${d.slug}): ${list}`);
    }
  }
  if (activeAssignments.length) {
    digestLines.push("Assignments currently in flight:");
    for (const a of activeAssignments) {
      digestLines.push(`- ${a.id}: ${a.mode} -> ${a.bot_label} (${a.bot}), status=${a.status}`);
    }
  }

  return {
    dean: {
      bot: "dean",
      name: "Dean of Faculty",
      state: runs ? runs.laneState("office-hours") : "idle",
    },
    departments,
    courses,
    assignments,
    digest: escapeEnvelope(digestLines.join("\n")),
  };
}
