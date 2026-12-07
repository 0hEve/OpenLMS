import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertPathAccess } from "./sandbox.mjs";
import { ensureStudentWorkspace, sanitizeId, slugify } from "./workspace.mjs";

export const MAX_MEMORY_LINES = 150;
export const MAX_MEMORY_BYTES = 25 * 1024;

function formatFileTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function readTextIfExists(filePath, policy = null) {
  if (!filePath || !fs.existsSync(filePath)) return "";
  if (policy) {
    assertPathAccess(policy, filePath, "read");
  }
  return fs.readFileSync(filePath, "utf8");
}

/**
 * Layer 2 (Awake): Append a concise, immutable episodic journal entry for a
 * student inside `<courseDir>/students/<studentId>/journal/`.
 */
export function appendStudentJournal(
  workspace,
  studentId,
  {
    eventType = "observation",
    title = "Event Note",
    summary = "",
    evidence = [],
    canvasRefs = {},
    timestamp = new Date(),
  } = {},
) {
  const sid = sanitizeId(studentId, "studentId");
  const student = workspace.students?.[sid] || ensureStudentWorkspace(workspace, sid);
  const ts = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const stamp = formatFileTimestamp(ts);
  const slug = slugify(`${eventType}-${title}`, "event");

  // Ensure uniqueness if multiple events land in the same millisecond.
  let filePath = path.join(student.journalDir, `${stamp}-${slug}.md`);
  let seq = 2;
  while (fs.existsSync(filePath)) {
    filePath = path.join(student.journalDir, `${stamp}-${slug}-${seq++}.md`);
  }

  assertPathAccess(workspace.policy, filePath, "write");

  const refLines = Object.entries(canvasRefs || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`);

  const evidenceLines = Array.isArray(evidence)
    ? evidence.filter(Boolean).map((item) => `- ${item}`)
    : evidence
      ? [`- ${evidence}`]
      : [];

  const body = [
    "---",
    `timestamp: ${ts.toISOString()}`,
    `event_type: ${eventType}`,
    `course_id: ${JSON.stringify(workspace.courseId)}`,
    `student_id: ${JSON.stringify(sid)}`,
    ...(refLines.length > 0 ? ["canvas_refs:", ...refLines] : []),
    "---",
    "",
    `# ${title}`,
    "",
    summary.trim() || "_(No summary provided.)_",
    ...(evidenceLines.length > 0 ? ["", "## Observed Evidence", ...evidenceLines] : []),
    "",
  ].join("\n");

  fs.writeFileSync(filePath, body, "utf8");

  return {
    studentId: sid,
    filePath,
    fileName: path.basename(filePath),
    timestamp: ts.toISOString(),
    eventType,
    title,
  };
}

function parseFrontmatterTimestamp(markdown, fallbackMtimeMs) {
  const match = markdown.match(/^---\n[\s\S]*?^timestamp:\s*(.+)$/m);
  if (match) {
    const parsed = Date.parse(match[1].trim());
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(fallbackMtimeMs).toISOString();
}

/**
 * List episodic journal entries for a student in chronological order, optionally
 * filtered strictly after `sinceTimestamp`.
 */
export function listStudentJournals(workspace, studentId, { sinceTimestamp = null } = {}) {
  const sid = sanitizeId(studentId, "studentId");
  const journalDir = path.join(workspace.courseDir, "students", sid, "journal");
  if (!fs.existsSync(journalDir)) return [];

  assertPathAccess(workspace.policy, journalDir, "read");
  const sinceMs = sinceTimestamp ? Date.parse(sinceTimestamp) : null;

  const entries = [];
  for (const name of fs.readdirSync(journalDir).sort()) {
    if (!name.endsWith(".md")) continue;
    const filePath = path.join(journalDir, name);
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) continue;
    const content = fs.readFileSync(filePath, "utf8");
    const timestamp = parseFrontmatterTimestamp(content, stat.mtimeMs);
    if (sinceMs !== null && !Number.isNaN(sinceMs) && Date.parse(timestamp) <= sinceMs) {
      continue;
    }
    entries.push({
      fileName: name,
      filePath,
      relativePath: path.relative(workspace.courseDir, filePath),
      timestamp,
      content,
    });
  }

  return entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Enforce Anthropic's bounded always-loaded entrypoint constraint on MEMORY.md
 * (default <= 150 lines and <= 25 KB) so context never silently bloats.
 */
export function enforceMemoryCap(
  filePath,
  policy,
  { maxLines = MAX_MEMORY_LINES, maxBytes = MAX_MEMORY_BYTES } = {},
) {
  assertPathAccess(policy, filePath, "write");
  if (!fs.existsSync(filePath)) {
    return { trimmed: false, lineCount: 0, byteLength: 0 };
  }

  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split("\n");
  let next = raw;
  let trimmed = false;

  if (lines.length > maxLines) {
    next = [
      ...lines.slice(0, maxLines - 2),
      "",
      `<!-- Trimmed to ${maxLines} lines by OpenLMS Memory Cap; consolidate details into class-memory.md or students/*/dreamed/ -->`,
    ].join("\n");
    trimmed = true;
  }

  if (Buffer.byteLength(next, "utf8") > maxBytes) {
    const notice =
      "\n<!-- Trimmed to byte cap by OpenLMS Memory Cap; move details into linked memory files -->\n";
    const budget = Math.max(0, maxBytes - Buffer.byteLength(notice, "utf8"));
    let sliced = Buffer.from(next, "utf8").subarray(0, budget).toString("utf8");
    // Drop a potentially split trailing line for neatness.
    const lastNewline = sliced.lastIndexOf("\n");
    if (lastNewline > 0) sliced = sliced.slice(0, lastNewline);
    next = sliced + notice;
    trimmed = true;
  }

  if (trimmed) {
    fs.writeFileSync(filePath, next, "utf8");
  }

  return {
    trimmed,
    lineCount: next.split("\n").length,
    byteLength: Buffer.byteLength(next, "utf8"),
  };
}

/**
 * Layer 4 (Injected Context): Assemble the compact working memory bundle
 * injected into a course bot's wake-time turn.
 * Reads ONLY capped memory files + read-only Dean profile + pointers to pending
 * journals (never dumps raw PDFs or full transcripts).
 */
export function readWorkingMemoryBundle(workspace, studentId = null) {
  const courseMemory = readTextIfExists(workspace.memoryPath, workspace.policy);
  const classMemory = readTextIfExists(workspace.classMemoryPath, workspace.policy);
  const resourceMap = readTextIfExists(workspace.resourceMapPath, workspace.policy);

  const deanMemoryPath = path.join(workspace.deanDir, "MEMORY.md");
  const deanMemory = readTextIfExists(deanMemoryPath, workspace.policy);

  let studentMemory = null;
  let deanStudentProfile = "";
  if (studentId) {
    const sid = sanitizeId(studentId, "studentId");
    const student = workspace.students?.[sid] || ensureStudentWorkspace(workspace, sid);
    studentMemory = {
      studentId: sid,
      mastery: readTextIfExists(student.masteryPath, workspace.policy),
      pacing: readTextIfExists(student.pacingPath, workspace.policy),
      recentJournals: listStudentJournals(workspace, sid)
        .slice(-5)
        .map((j) => ({ fileName: j.fileName, relativePath: j.relativePath, timestamp: j.timestamp })),
    };
    const deanStudentPath = path.join(workspace.deanDir, "students", `${sid}.md`);
    deanStudentProfile = readTextIfExists(deanStudentPath, workspace.policy);
  }

  return {
    courseMemory,
    classMemory,
    resourceMap,
    deanMemory,
    deanStudentProfile,
    studentMemory,
    artifacts: workspace.metadata?.artifacts || {},
  };
}

/**
 * Layer 1 (Transcripts): Persist raw run transcripts under `<courseDir>/transcripts/`
 * (gitignored, searchable during dreaming).
 */
export function writeTranscript(
  workspace,
  { runId = "run", trigger = "manual", prompt = "", response = "", metadata = {} } = {},
) {
  const stamp = formatFileTimestamp(new Date());
  const filePath = path.join(
    workspace.transcriptsDir,
    `${stamp}-${slugify(trigger, "turn")}-${slugify(runId, "run")}.md`,
  );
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

/**
 * Snapshot memory changes in the faculty git repo (if initialized) so any
 * dreaming consolidation or memory update can be inspected or rolled back.
 */
export function commitMemorySnapshot(facultyRoot, message = "faculty: memory snapshot") {
  const gitDir = path.join(facultyRoot, ".git");
  if (!fs.existsSync(gitDir)) {
    return { committed: false, reason: "no_git_repo" };
  }

  try {
    execFileSync("git", ["add", "-A"], { cwd: facultyRoot, stdio: "ignore" });
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: facultyRoot,
      encoding: "utf8",
    }).trim();
    if (!status) {
      return { committed: false, reason: "clean" };
    }
    execFileSync("git", ["commit", "-q", "-m", message], {
      cwd: facultyRoot,
      stdio: "ignore",
    });
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: facultyRoot,
      encoding: "utf8",
    }).trim();
    return { committed: true, sha };
  } catch (err) {
    return { committed: false, reason: err.message };
  }
}
