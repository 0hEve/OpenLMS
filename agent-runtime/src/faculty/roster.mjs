// Server-side safe faculty roster builder (never reads solution_keys/ or transcripts/).
import fs from "node:fs";
import path from "node:path";

import { listCourseWorkspaces, listDepartments, normalizeDepartment, openBuildTasks } from "../../../faculty/src/index.mjs";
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

  const workspaces = listCourseWorkspaces({ facultyRoot });
  const closed = workspaces
    .filter((ws) => ws.closedAt)
    .map((ws) => ({ course_id: Number(ws.courseId), code: singleLine(ws.courseCode || `COURSE-${ws.courseId}`), title: singleLine(ws.title), closed_as: ws.closedAs, closed_at: ws.closedAt }));
  const courses = workspaces.filter((ws) => !ws.closedAt).map((ws) => {
    const dept = normalizeDepartment(ws.department || "General Studies");
    if (!deptMap.has(dept.slug)) deptMap.set(dept.slug, { slug: dept.slug, name: singleLine(dept.name), courses: [] });
    const bot = `course-${ws.courseId}`;
    const state = runs ? runs.laneState(bot) : "idle";
    const includeExcerpts = role === "dean" || (callerBot && callerBot === bot);
    const openTasks = openBuildTasks(ws).length;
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
      completed_at: ws.completedAt || null,
      build: { open: openTasks, closed: (ws.buildTasks || []).length - openTasks },
      status_note: ws.statusNote ? singleLine(ws.statusNote) : null,
      weekly_hours: ws.weeklyHours ?? null,
      ...(includeExcerpts
        ? {
            memory_excerpt: readExcerpt(path.join(ws.courseDir, "MEMORY.md")) || null,
          }
        : {}),
    };
    deptMap.get(dept.slug).courses.push({ course_id: entry.course_id, code: entry.code, title: entry.title, bot, state });
    return entry;
  });

  const departments = [...deptMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const assignments = ledger ? ledger.list({ rootLane: "office-hours" }).slice(-20).map((r) => ledger.publicView(r)) : [];
  const active = assignments.filter((a) => a.status === "queued" || a.status === "running");
  const waiting = assignments.filter((a) => a.status === "waiting");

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
                full?.build.open + full?.build.closed > 0 && `build=${full.build.closed}/${full.build.open + full.build.closed} tasks`,
                full?.completed_at && "complete",
                full?.status_note && `note=${full.status_note}`,
              ]
                .filter(Boolean)
                .join(", ");
            });
            return `- Department of ${d.name} (${d.slug}): ${items.join("; ")}`;
          }),
      ]
    : ["No course professors provisioned yet."];

  if (closed.length) lines.push(`Closed courses (no professor): ${closed.map((c) => `${c.code} (${c.title}, ${c.closed_as})`).join("; ")}`);
  if (active.length) {
    lines.push("Assignments currently in flight:", ...active.map((a) => `- ${a.id}: ${a.mode} -> ${a.bot_label} (${a.bot}), status=${a.status}`));
  }
  if (waiting.length) {
    lines.push("Instructions waiting for your answer (the professor wrote back):", ...waiting.map((a) => `- ${a.id}: ${a.bot_label} (${a.bot})`));
  }

  return {
    dean: { bot: "dean", name: "Dean of Faculty", state: runs ? runs.laneState("office-hours") : "idle" },
    departments,
    courses,
    closed_courses: closed,
    assignments,
    digest: escapeEnvelope(lines.join("\n")),
  };
}
