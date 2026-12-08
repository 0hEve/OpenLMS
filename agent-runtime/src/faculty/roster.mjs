// Server-side safe faculty roster builder (never reads solution_keys/ or transcripts/).
import fs from "node:fs";
import path from "node:path";

import { listCourseWorkspaces, listDepartments, normalizeDepartment } from "../../../faculty/src/index.mjs";
import { escapeEnvelope } from "./envelope.mjs";

const singleLine = (s) => String(s ?? "").replace(/[\r\n]+/g, " ").trim();

function readExcerpt(filePath, maxBytes = 1500) {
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

export function buildFacultyRoster({ facultyRoot, runs, ledger, callerBot = null, role = null }) {
  const deptMap = new Map(
    listDepartments({ facultyRoot }).map((d) => [d.slug, { slug: d.slug, name: singleLine(d.name), courses: [] }]),
  );

  const courses = listCourseWorkspaces({ facultyRoot }).map((ws) => {
    const dept = normalizeDepartment(ws.department || "General Studies");
    if (!deptMap.has(dept.slug)) deptMap.set(dept.slug, { slug: dept.slug, name: singleLine(dept.name), courses: [] });
    const bot = `course-${ws.courseId}`;
    const state = runs ? runs.laneState(bot) : "idle";
    const includeExcerpts = role === "dean" || (callerBot && callerBot === bot);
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
            memory_excerpt: readExcerpt(path.join(ws.courseDir, "MEMORY.md")) || null,
            class_memory_excerpt: readExcerpt(path.join(ws.courseDir, "class-memory.md")) || null,
          }
        : {}),
    };
    deptMap.get(dept.slug).courses.push({ course_id: entry.course_id, code: entry.code, title: entry.title, bot, state });
    return entry;
  });

  const departments = [...deptMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const assignments = ledger ? ledger.list({ rootLane: "office-hours" }).slice(-20).map((r) => ledger.publicView(r)) : [];
  const active = assignments.filter((a) => a.status === "queued" || a.status === "running");

  const lines = courses.length
    ? [
        "Departments and active Course Professors:",
        ...departments
          .filter((d) => d.courses.length)
          .map((d) => {
            const items = d.courses.map((c) => {
              const full = courses.find((x) => x.bot === c.bot);
              return [
                `${c.code} (${c.title})`,
                `bot=${c.bot}`,
                `state=${c.state}`,
                full?.syllabus_hours && `syllabus=${full.syllabus_hours}h`,
                full?.authored_through && `authored_through=${full.authored_through}`,
                full?.status_note && `note=${full.status_note}`,
              ]
                .filter(Boolean)
                .join(", ");
            });
            return `- Department of ${d.name} (${d.slug}): ${items.join("; ")}`;
          }),
      ]
    : ["No course professors provisioned yet."];

  if (active.length) {
    lines.push("Assignments currently in flight:", ...active.map((a) => `- ${a.id}: ${a.mode} -> ${a.bot_label} (${a.bot}), status=${a.status}`));
  }

  return {
    dean: { bot: "dean", name: "Dean of Faculty", state: runs ? runs.laneState("office-hours") : "idle" },
    departments,
    courses,
    assignments,
    digest: escapeEnvelope(lines.join("\n")),
  };
}
