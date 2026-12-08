import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertPathAccess } from "./sandbox.mjs";
import { ensureStudentWorkspace, sanitizeId, slugify } from "./workspace.mjs";

export const MAX_MEMORY_LINES = 150;
export const MAX_MEMORY_BYTES = 25 * 1024;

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

export function enforceMemoryCap(filePath, policy, { maxLines = MAX_MEMORY_LINES, maxBytes = MAX_MEMORY_BYTES } = {}) {
  assertPathAccess(policy, filePath, "write");
  if (!fs.existsSync(filePath)) return { trimmed: false, lineCount: 0, byteLength: 0 };

  let next = fs.readFileSync(filePath, "utf8");
  let trimmed = false;
  const lines = next.split("\n");

  if (lines.length > maxLines) {
    next = [
      ...lines.slice(0, maxLines - 2),
      "",
      `<!-- Trimmed to ${maxLines} lines by OpenLMS Memory Cap; consolidate details into linked memory files -->`,
    ].join("\n");
    trimmed = true;
  }

  if (Buffer.byteLength(next, "utf8") > maxBytes) {
    const notice = "\n<!-- Trimmed to byte cap by OpenLMS Memory Cap; move details into linked memory files -->\n";
    const budget = Math.max(0, maxBytes - Buffer.byteLength(notice, "utf8"));
    let sliced = Buffer.from(next, "utf8").subarray(0, budget).toString("utf8");
    const cut = sliced.lastIndexOf("\n");
    if (cut > 0) sliced = sliced.slice(0, cut);
    next = sliced + notice;
    trimmed = true;
  }

  if (trimmed) fs.writeFileSync(filePath, next, "utf8");
  return { trimmed, lineCount: next.split("\n").length, byteLength: Buffer.byteLength(next, "utf8") };
}

export function readWorkingMemoryBundle(workspace, studentId = null) {
  const courseMemory = readIfExists(workspace.memoryPath, workspace.policy);
  let studentMemory = null;
  let deanStudentProfile = "";

  if (studentId) {
    const sid = sanitizeId(studentId, "studentId");
    const student = workspace.students?.[sid] || ensureStudentWorkspace(workspace, sid);
    studentMemory = { studentId: sid, mastery: readIfExists(student.masteryPath, workspace.policy) };
    deanStudentProfile = readIfExists(path.join(workspace.deanDir, "students", `${sid}.md`), workspace.policy);
  }
  return { courseMemory, deanStudentProfile, studentMemory };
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
