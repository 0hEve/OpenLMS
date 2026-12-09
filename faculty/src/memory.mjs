import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertPathAccess } from "./sandbox.mjs";
import { ensureStudentWorkspace, sanitizeId, slugify } from "./workspace.mjs";

// MEMORY.md is the master index every run loads. Details live in `memory/`
// notes below it; compaction keeps the index under these caps.
export const MAX_MEMORY_LINES = 300;
export const MAX_MEMORY_BYTES = 48 * 1024;
export const MEMORY_DIRNAME = "memory";

function fileStamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function readIfExists(filePath, policy = null) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  if (policy) assertPathAccess(policy, filePath, "read");
  return fs.readFileSync(filePath, "utf8");
}

export function appendStudentJournal(
  workspace,
  studentId,
  { eventType = "observation", title = "Event Note", summary = "", evidence = [], canvasRefs = {}, timestamp = new Date() } = {},
) {
  const sid = sanitizeId(studentId, "studentId");
  const student = workspace.students?.[sid] || ensureStudentWorkspace(workspace, sid);
  const ts = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const base = `${fileStamp(ts)}-${slugify(`${eventType}-${title}`, "event")}`;

  let filePath = path.join(student.journalDir, `${base}.md`);
  for (let n = 2; fs.existsSync(filePath); n += 1) {
    filePath = path.join(student.journalDir, `${base}-${n}.md`);
  }
  assertPathAccess(workspace.policy, filePath, "write");

  const refLines = Object.entries(canvasRefs || {})
    .filter(([, v]) => v != null)
    .map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`);
  const evidenceLines = (Array.isArray(evidence) ? evidence : [evidence]).filter(Boolean).map((x) => `- ${x}`);

  const body = [
    "---",
    `timestamp: ${ts.toISOString()}`,
    `event_type: ${eventType}`,
    `course_id: ${JSON.stringify(workspace.courseId)}`,
    `student_id: ${JSON.stringify(sid)}`,
    ...(refLines.length ? ["canvas_refs:", ...refLines] : []),
    "---",
    "",
    `# ${title}`,
    "",
    summary.trim() || "_(No summary provided.)_",
    ...(evidenceLines.length ? ["", "## Observed Evidence", ...evidenceLines] : []),
    "",
  ].join("\n");

  fs.writeFileSync(filePath, body, { flag: "wx", mode: 0o600 });
  return { studentId: sid, filePath, fileName: path.basename(filePath), timestamp: ts.toISOString(), eventType, title };
}

function parseTimestamp(markdown, fallbackMs) {
  const match = markdown.match(/^---\n[\s\S]*?^timestamp:\s*(.+)$/m);
  const parsed = match ? Date.parse(match[1].trim()) : Number.NaN;
  return new Date(Number.isNaN(parsed) ? fallbackMs : parsed).toISOString();
}

export function listStudentJournals(workspace, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const journalDir = path.join(workspace.courseDir, "students", sid, "journal");
  if (!fs.existsSync(journalDir)) return [];
  assertPathAccess(workspace.policy, journalDir, "read");

  const entries = [];
  for (const entry of fs.readdirSync(journalDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const filePath = path.join(journalDir, entry.name);
    assertPathAccess(workspace.policy, filePath, "read");
    const content = fs.readFileSync(filePath, "utf8");
    entries.push({
      fileName: entry.name,
      filePath,
      relativePath: path.relative(workspace.courseDir, filePath),
      timestamp: parseTimestamp(content, fs.statSync(filePath).mtimeMs),
      content,
    });
  }
  return entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.fileName.localeCompare(b.fileName));
}

/** Size of a MEMORY.md index and whether it is over the caps. */
export function memoryStatus(filePath, { maxLines = MAX_MEMORY_LINES, maxBytes = MAX_MEMORY_BYTES } = {}) {
  if (!filePath || !fs.existsSync(filePath)) return { exists: false, lineCount: 0, byteLength: 0, over: false };
  const text = fs.readFileSync(filePath, "utf8");
  const lineCount = text.split("\n").length;
  const byteLength = Buffer.byteLength(text, "utf8");
  return { exists: true, lineCount, byteLength, over: lineCount > maxLines || byteLength > maxBytes };
}

/**
 * Last-resort cap for MEMORY.md, used only when compaction did not bring it
 * under the caps. Nothing is deleted: the tail moves into
 * `memory/_overflow/<stamp>.md` and the index keeps a pointer to it, so the
 * next dream can fold it back in.
 */
export function enforceMemoryCap(filePath, policy, { maxLines = MAX_MEMORY_LINES, maxBytes = MAX_MEMORY_BYTES } = {}) {
  assertPathAccess(policy, filePath, "write");
  const status = memoryStatus(filePath, { maxLines, maxBytes });
  if (!status.over) return { trimmed: false, lineCount: status.lineCount, byteLength: status.byteLength, overflowPath: null };

  const relOverflow = path.posix.join(MEMORY_DIRNAME, "_overflow", `${fileStamp()}.md`);
  const overflowPath = path.join(path.dirname(filePath), relOverflow);
  assertPathAccess(policy, overflowPath, "write");
  const pointer = `- Overflow moved to \`${relOverflow}\` by the memory cap; fold it into notes at the next dream.`;

  const lines = fs.readFileSync(filePath, "utf8").split("\n");
  // Keep whole lines that fit both caps, leaving room for the pointer.
  const budget = maxBytes - Buffer.byteLength(`\n\n${pointer}\n`, "utf8");
  let keep = 0;
  let bytes = 0;
  while (keep < Math.min(lines.length, maxLines - 3)) {
    const next = bytes + Buffer.byteLength(`${lines[keep]}\n`, "utf8");
    if (next > budget) break;
    bytes = next;
    keep += 1;
  }

  ensureDirFor(overflowPath);
  fs.writeFileSync(overflowPath, `# MEMORY.md overflow (${new Date().toISOString()})\n\n${lines.slice(keep).join("\n")}\n`, { flag: "wx" });
  const next = `${lines.slice(0, keep).join("\n").replace(/\s+$/, "")}\n\n${pointer}\n`;
  fs.writeFileSync(filePath, next, "utf8");
  return { trimmed: true, lineCount: next.split("\n").length, byteLength: Buffer.byteLength(next, "utf8"), overflowPath };
}

function ensureDirFor(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

/**
 * Move journals a dream has consolidated into `journal/archive/`. They stay
 * greppable as evidence but are no longer pending.
 */
export function archiveStudentJournals(workspace, journals) {
  let archived = 0;
  for (const journal of journals) {
    if (!fs.existsSync(journal.filePath)) continue;
    const target = path.join(path.dirname(journal.filePath), "archive", path.basename(journal.filePath));
    assertPathAccess(workspace.policy, journal.filePath, "write");
    assertPathAccess(workspace.policy, target, "write");
    ensureDirFor(target);
    fs.renameSync(journal.filePath, target);
    archived += 1;
  }
  return archived;
}

/** Newest modification time among memory files under `dir` (MEMORY.md, `memory/`, and `extra`). */
export function latestMemoryChange(dir, extra = []) {
  let latest = 0;
  const visit = (target, depth = 0) => {
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch {
      return;
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      if (depth > 8) return;
      for (const entry of fs.readdirSync(target)) if (!entry.startsWith(".")) visit(path.join(target, entry), depth + 1);
      return;
    }
    if (stat.isFile() && target.endsWith(".md")) latest = Math.max(latest, stat.mtimeMs);
  };
  for (const target of [path.join(dir, "MEMORY.md"), path.join(dir, MEMORY_DIRNAME), ...extra]) visit(target);
  return latest;
}

export function readWorkingMemoryBundle(workspace, studentId = null) {
  const courseMemory = readIfExists(workspace.memoryPath, workspace.policy);
  let deanStudentProfile = "";

  if (studentId) {
    const sid = sanitizeId(studentId, "studentId");
    if (!workspace.students?.[sid]) ensureStudentWorkspace(workspace, sid);
    deanStudentProfile = readIfExists(path.join(workspace.deanDir, "students", `${sid}.md`), workspace.policy);
  }
  return { courseMemory, deanStudentProfile };
}

export function writeTranscript(workspace, { runId = "run", trigger = "manual", prompt = "", response = "", metadata = {} } = {}) {
  const filePath = path.join(workspace.transcriptsDir, `${fileStamp()}-${slugify(trigger, "turn")}-${slugify(runId, "run")}.md`);
  assertPathAccess(workspace.policy, filePath, "write");
  fs.mkdirSync(workspace.transcriptsDir, { recursive: true });
  const content = [
    "---",
    `run_id: ${JSON.stringify(runId)}`,
    `trigger: ${JSON.stringify(trigger)}`,
    `timestamp: ${new Date().toISOString()}`,
    `metadata: ${JSON.stringify(metadata)}`,
    "---",
    "",
    "## Prompt",
    "",
    prompt.trim(),
    "",
    "## Response",
    "",
    String(response || "").trim(),
    "",
  ].join("\n");
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

export function commitMemorySnapshot(facultyRoot, scopeDir, message) {
  if (!fs.existsSync(path.join(facultyRoot, ".git"))) return { committed: false, reason: "no_git_repo" };
  try {
    const opts = { cwd: facultyRoot, stdio: "ignore" };
    const scope = path.relative(facultyRoot, scopeDir);
    execFileSync("git", ["--literal-pathspecs", "add", "-A", "--", scope], opts);
    const status = execFileSync("git", ["--literal-pathspecs", "status", "--porcelain", "--", scope], {
      cwd: facultyRoot,
      encoding: "utf8",
    }).trim();
    if (!status) return { committed: false, reason: "clean" };
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "--literal-pathspecs", "commit", "-q", "--only", "-m", message, "--", scope], opts);
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: facultyRoot, encoding: "utf8" }).trim();
    return { committed: true, sha };
  } catch (err) {
    return { committed: false, reason: err.message };
  }
}
