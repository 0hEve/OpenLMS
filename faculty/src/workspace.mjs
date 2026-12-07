import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_OPENLMS_HOME,
  assertPathAccess,
  buildClaudeSandboxConfig,
  buildCodexSandboxConfig,
  createCourseSandboxPolicy,
  createDeanSandboxPolicy,
  resolveCanonicalPath,
} from "./sandbox.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MCP_BINARY = path.resolve(__dirname, "../../mcp/bin/openlms-mcp");

export function slugify(input, fallback = "course") {
  const cleaned = String(input || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

export function sanitizeId(input, label = "id") {
  const value = String(input ?? "").trim();
  if (!value || !/^[a-zA-Z0-9._-]+$/.test(value)) {
    throw new Error(`Invalid ${label}: "${value}" (allowed: alphanumeric, ., _, -)`);
  }
  return value;
}

export function resolveFacultyRoot(overrides = {}) {
  if (overrides.facultyRoot) {
    return path.resolve(overrides.facultyRoot);
  }
  if (process.env.OPENLMS_FACULTY_HOME) {
    return path.resolve(process.env.OPENLMS_FACULTY_HOME);
  }
  const openlmsHome =
    overrides.openlmsHome || process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME;
  return path.join(openlmsHome, "faculty");
}

function writeFileIfMissing(filePath, content) {
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, "utf8");
    return true;
  }
  return false;
}

function writeFileAlways(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function tryInitGitRepo(rootDir) {
  const gitDir = path.join(rootDir, ".git");
  if (fs.existsSync(gitDir)) return { initialized: true, created: false };

  try {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: rootDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "OpenLMS AI Faculty"], {
      cwd: rootDir,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "user.email", "professor@openlms.local"], {
      cwd: rootDir,
      stdio: "ignore",
    });
    return { initialized: true, created: true };
  } catch {
    return { initialized: false, created: false };
  }
}

const FACULTY_GITIGNORE = `# Raw run logs and compiler intermediates are ephemeral; memory notes & sources stay tracked.
**/transcripts/
**/*.aux
**/*.log
**/*.out
**/*.toc
**/*.fls
**/*.fdb_latexmk
**/*.synctex.gz
.DS_Store
`;

function renderDeanMemoryTemplate() {
  return `# OpenLMS Faculty Dean — Working Memory

> Always-loaded faculty-wide entrypoint (keep <= 150 lines).
> Updated during cross-course dreaming passes by reading \`courses/*/students/*/dreamed/*.md\` and \`courses/*/class-memory.md\`.

## Active Student Load & Cross-Course Signals
- _(No cross-course dream recorded yet.)_

## Shared Pedagogical Insights
- _(Will populate as course professors consolidate student learning preferences.)_
`;
}

function renderDeanStudentTemplate(studentId) {
  return `# Cross-Course Student Profile: ${studentId}

> Consolidated by the Faculty Dean from all enrolled courses' dreamed student memories.
> Course professors read this file **read-only** so a new course benefits from known strengths, workload, and preferred study formats.

## Learning Preferences
- _(Pending first cross-course dream)_

## Cross-Course Workload & Deadlines
- _(Pending)_

## Transferable Strengths & Recurring Habits
- _(Pending)_
`;
}

function renderCourseMemoryTemplate({ courseId, courseCode, title, goal, deadlineAt, weeklyHours, bufferDays }) {
  const header = courseCode ? `${courseCode} — ${title}` : title;
  return `# ${header} — Professor Working Memory

> Always-loaded course entrypoint (keep <= 150 lines; consolidated during dreaming).
> Do NOT duplicate syllabus or lecture content here — link to canonical sources in \`artifacts/\` and Canvas via \`openlms-mcp\`.

## Course Charter
- **Course ID:** ${courseId}
- **Goal:** ${goal || "Design and teach a complete, adaptive university-grade course."}
- **Final Deadline:** ${deadlineAt || "TBD"}
- **Weekly Budget:** ${weeklyHours ?? 6} hrs/week
- **Rolling Authoring Buffer:** ${bufferDays ?? 28} days ahead
- **Authored Through:** _(Not authored yet)_

## Canonical Artifacts (Single Source of Truth)
- Syllabus source: _(create \`artifacts/syllabus.tex\` or \`artifacts/syllabus.typ\` -> compile to PDF -> upload to Canvas)_

## Active Priorities
- Inspect mounted read-only sources in \`sources/\` (see \`resource-map.md\`).
- Draft the course syllabus, confirm gaps/book requests with the student, and linearly build the first ${bufferDays ?? 28}-day buffer.
`;
}

function renderClassMemoryTemplate({ courseCode, title }) {
  const header = courseCode ? `${courseCode} — ${title}` : title;
  return `# Class Memory — ${header}

> Course-level memory sitting **above** individual students.
> Updated during Class Dreaming by cross-checking every \`students/<id>/dreamed/*.md\`.
> Tracks how the syllabus, pacing, lecture notes, and assessments are performing for the class as a whole.

## Curriculum & Material Effectiveness
- _(No class-level dream recorded yet.)_

## Common Bottlenecks Across Students
- _(Pending first assessment cycle.)_

## Planned Adjustments for Next Authoring Window
- _(Pending.)_
`;
}

function renderResourceMapTemplate(mountedSources) {
  const rows =
    mountedSources.length > 0
      ? mountedSources
          .map(
            (s) =>
              `- **\`sources/${s.alias}\`** → \`${s.targetPath}\` _(read-only; grep directly — do not copy into workspace)_`,
          )
          .join("\n")
      : "- _(No local source folders attached yet. Ask the student if specific textbooks or notes are needed.)_";

  return `# Resource Map (Read-Only Local Materials)

> Index of local reference folders supplied by the student.
> Traverse and \`rg\` directly inside \`sources/\` instead of copying raw textbooks into this workspace.

## Mounted Folders
${rows}

## Indexed Chapters & Gaps
- _(Populate during course inception as you inspect the mounted materials.)_
`;
}

function renderStudentMasteryTemplate(studentId) {
  return `# Dreamed Mastery Profile — Student ${studentId}

> Consolidated from \`../journal/*.md\` and live Canvas grades/quiz responses during Student Dreaming.
> Retire resolved weaknesses once mastered across subsequent assessments so feedback stays current.

## Active Weak Spots & Misconceptions
- _(None recorded yet.)_

## Demonstrated Mastery (Retired / Solidified)
- _(None recorded yet.)_
`;
}

function renderStudentPacingTemplate(studentId) {
  return `# Dreamed Pacing & Learning Style — Student ${studentId}

> Consolidated during Student Dreaming.

## Observed Pace vs. Budget
- _(No sessions recorded yet.)_

## Explanation & Practice Preferences
- _(Pending.)_
`;
}

/**
 * Shared traversal & operating contract written as BOTH `CLAUDE.md` (for Claude Code)
 * and `AGENTS.md` (for Codex app-server) so both harnesses navigate identically.
 */
function renderAgentInstructions({
  courseId,
  courseCode,
  title,
  policy,
  mountedSources,
  bufferDays,
}) {
  const header = courseCode ? `${courseCode} — ${title}` : title;
  const sourceList =
    mountedSources.length > 0
      ? mountedSources
          .map((s) => `- \`sources/${s.alias}\` (read-only mount of \`${s.targetPath}\`)`)
          .join("\n")
      : "- None attached yet.";

  return `# OpenLMS Course Professor Workspace: ${header}

You are the dedicated AI Professor agent for **${header}** (Canvas Course ID: \`${courseId}\`, Bot ID: \`${policy.botId}\`).

## Sandbox Boundaries (Strictly Enforced)
- **Writable directory (your workspace ONLY):** \`${policy.workingDirectory}\`
- **Read-only reference mounts (NEVER modify):**
${sourceList}
- **Read-only Faculty Dean context:** \`${policy.readOnlyRoots.find((r) => r.endsWith(`${path.sep}dean`)) || "../../dean"}\`
- **Cross-course isolation:** Never read or write sibling course directories under \`../\`.
- **Canvas LMS access:** Use the \`openlms_faculty\` MCP tools scoped to \`course_id=${courseId}\`. Never read OpenLMS tokens or database files directly.

## Directory Map & Single-Source Rules (Zero Redundancy)
- \`MEMORY.md\` — Always-loaded course entrypoint (**keep <= 150 lines**). Update during dreaming; store pointers, not full documents.
- \`class-memory.md\` — Course-level memory **above** students; cross-check against \`students/*/dreamed/*.md\` to improve materials and pacing.
- \`resource-map.md\` — Your curated index of chapters/notes inside \`sources/\`.
- \`students/<student_id>/journal/\` — **Awake phase:** append one short episodic Markdown note per grading, quiz, or authoring event.
- \`students/<student_id>/dreamed/\` — **Dreaming phase:** consolidated \`mastery.md\` and \`pacing.md\` distilled from \`journal/\` + live Canvas grades.
- \`artifacts/\` — **Single source of truth** for student-facing deliverables (\`.tex\`, \`.typ\`, slides). Compile to clean PDFs and upload via \`upload_file\`. Students see polished PDFs/slides — never duplicate the syllabus or notes into separate \`.md\` files.
- \`solution_keys/\` — Private mark schemes and worked solutions (never expose to the learner prior to grading).
- \`transcripts/\` — Ephemeral run logs read by dreaming passes (gitignored).

## Linear Rolling-Buffer Authoring
- Design the full-course syllabus upfront (compiled from \`artifacts/syllabus.tex\` or \`artifacts/syllabus.typ\`).
- Author and publish modules linearly ~${bufferDays ?? 28} days ahead of the student's current progress, adapting upcoming units using \`students/<id>/dreamed/\` and \`class-memory.md\` while respecting the final deadline and weekly hour budget.
`;
}

/**
 * Create/verify the top-level `$OPENLMS_HOME/faculty/` directory and `dean/` workspace.
 */
export function provisionFacultyRoot(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const deanDir = path.join(facultyRoot, "dean");
  const deanStudentsDir = path.join(deanDir, "students");
  const coursesRoot = path.join(facultyRoot, "courses");

  fs.mkdirSync(deanStudentsDir, { recursive: true });
  fs.mkdirSync(coursesRoot, { recursive: true });

  writeFileIfMissing(path.join(facultyRoot, ".gitignore"), FACULTY_GITIGNORE);
  writeFileIfMissing(path.join(deanDir, "MEMORY.md"), renderDeanMemoryTemplate());

  const git = options.initGit === false ? { initialized: false, created: false } : tryInitGitRepo(facultyRoot);

  const deanPolicy = createDeanSandboxPolicy({
    deanDir,
    coursesRoot,
    openlmsHome: options.openlmsHome,
    mcpServerCommand: options.mcpBinaryPath || DEFAULT_MCP_BINARY,
  });

  const claudeConfig = buildClaudeSandboxConfig(deanPolicy, {
    mcpBinaryPath: options.mcpBinaryPath || DEFAULT_MCP_BINARY,
  });
  const codexConfig = buildCodexSandboxConfig(deanPolicy, {
    mcpBinaryPath: options.mcpBinaryPath || DEFAULT_MCP_BINARY,
  });

  writeFileAlways(
    path.join(deanDir, ".claude", "settings.local.json"),
    `${JSON.stringify(claudeConfig.settingsLocalJson, null, 2)}\n`,
  );
  writeFileAlways(path.join(deanDir, ".codex", "config.toml"), codexConfig.configToml);

  const deanGuide = `# OpenLMS Faculty Dean Workspace

You are the cross-course Faculty Dean consolidation agent.
- **Writable directory:** \`${deanPolicy.workingDirectory}\`
- **Read-only access:** \`${deanPolicy.coursesRoot}\` (read \`courses/*/students/*/dreamed/*.md\` and \`courses/*/class-memory.md\`).
- Keep \`MEMORY.md\` <= 150 lines and maintain per-student cross-course summaries in \`students/<student_id>.md\`.
`;
  writeFileAlways(path.join(deanDir, "CLAUDE.md"), deanGuide);
  writeFileAlways(path.join(deanDir, "AGENTS.md"), deanGuide);

  return {
    facultyRoot: resolveCanonicalPath(facultyRoot),
    deanDir: resolveCanonicalPath(deanDir),
    coursesRoot: resolveCanonicalPath(coursesRoot),
    deanPolicy,
    git,
  };
}

/**
 * Ensure a student's memory sub-tree exists inside both the course workspace and dean/.
 */
export function ensureStudentWorkspace(workspace, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const studentDir = path.join(workspace.courseDir, "students", sid);
  const journalDir = path.join(studentDir, "journal");
  const dreamedDir = path.join(studentDir, "dreamed");

  assertPathAccess(workspace.policy, studentDir, "write");
  fs.mkdirSync(journalDir, { recursive: true });
  fs.mkdirSync(dreamedDir, { recursive: true });

  const masteryPath = path.join(dreamedDir, "mastery.md");
  const pacingPath = path.join(dreamedDir, "pacing.md");
  writeFileIfMissing(masteryPath, renderStudentMasteryTemplate(sid));
  writeFileIfMissing(pacingPath, renderStudentPacingTemplate(sid));

  if (workspace.deanDir) {
    const deanStudentPath = path.join(workspace.deanDir, "students", `${sid}.md`);
    writeFileIfMissing(deanStudentPath, renderDeanStudentTemplate(sid));
  }

  return {
    studentId: sid,
    studentDir,
    journalDir,
    dreamedDir,
    masteryPath,
    pacingPath,
  };
}

function findExistingCourseDir(coursesRoot, cid) {
  if (!fs.existsSync(coursesRoot)) return null;
  const prefix = `course-${cid}-`;
  for (const entry of fs.readdirSync(coursesRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && (entry.name === `course-${cid}` || entry.name.startsWith(prefix))) {
      return path.join(coursesRoot, entry.name);
    }
  }
  return null;
}

/**
 * Mount local student reference folders into `<courseDir>/sources/<alias>` via
 * symlinks so both Claude Code and Codex can traverse/grep them read-only
 * without copying gigabytes of PDFs or textbooks.
 */
function syncSourceMounts(courseDir, sourceFolders = [], deniedPaths = []) {
  const sourcesDir = path.join(courseDir, "sources");
  fs.mkdirSync(sourcesDir, { recursive: true });

  // Clean stale symlinks first so removed mounts disappear cleanly.
  for (const entry of fs.readdirSync(sourcesDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      fs.unlinkSync(path.join(sourcesDir, entry.name));
    }
  }

  const mounted = [];
  const usedAliases = new Set();

  for (const rawFolder of sourceFolders) {
    if (!rawFolder) continue;
    const canonical = resolveCanonicalPath(rawFolder);
    if (!fs.existsSync(canonical) || !fs.statSync(canonical).isDirectory()) {
      throw new Error(`Source folder does not exist or is not a directory: ${rawFolder}`);
    }
    for (const denied of deniedPaths) {
      const rel = path.relative(denied, canonical);
      if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
        throw new Error(`Refusing to mount protected directory as course source: ${canonical}`);
      }
    }

    let alias = slugify(path.basename(canonical), "source");
    let suffix = 2;
    while (usedAliases.has(alias)) {
      alias = `${slugify(path.basename(canonical), "source")}-${suffix++}`;
    }
    usedAliases.add(alias);

    const linkPath = path.join(sourcesDir, alias);
    fs.symlinkSync(canonical, linkPath, "dir");
    mounted.push({ alias, linkPath, targetPath: canonical });
  }

  return mounted;
}

/**
 * Provision an isolated, dual-provider (Claude Code + Codex App-Server) workspace
 * for a single course. Safe to call repeatedly (idempotent).
 */
export function provisionCourseWorkspace({
  courseId,
  title,
  courseCode = "",
  studentIds = ["student-1"],
  goal = "",
  deadlineAt = null,
  weeklyHours = 6,
  bufferDays = 28,
  sourceFolders = [],
  provider = "claude-code",
  facultyRoot = null,
  openlmsHome = null,
  mcpBinaryPath = DEFAULT_MCP_BINARY,
  initGit = true,
}) {
  const cid = sanitizeId(courseId, "courseId");
  if (!title || !String(title).trim()) {
    throw new Error("provisionCourseWorkspace requires a non-empty title");
  }

  const root = provisionFacultyRoot({ facultyRoot, openlmsHome, mcpBinaryPath, initGit });
  const folderName = `course-${cid}-${slugify(courseCode || title, "class")}`;
  const courseDir = findExistingCourseDir(root.coursesRoot, cid) || path.join(root.coursesRoot, folderName);
  const botId = `course-${cid}`;

  // Create canonical directory layout.
  for (const rel of [
    "students",
    "artifacts",
    "solution_keys",
    "sources",
    "transcripts",
    ".claude",
    ".codex",
  ]) {
    fs.mkdirSync(path.join(courseDir, rel), { recursive: true });
  }

  const mountedSources = syncSourceMounts(courseDir, sourceFolders, root.deanPolicy.deniedPaths);

  const policy = createCourseSandboxPolicy({
    botId,
    courseId: cid,
    courseDir,
    coursesRoot: root.coursesRoot,
    deanDir: root.deanDir,
    sourceFolders: mountedSources.map((m) => m.targetPath),
    openlmsHome: openlmsHome || process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
    mcpServerCommand: mcpBinaryPath,
  });

  const claudeConfig = buildClaudeSandboxConfig(policy, { mcpBinaryPath });
  const codexConfig = buildCodexSandboxConfig(policy, { mcpBinaryPath });

  // Dual-provider sandbox configs & traversal instructions (always refreshed so permission updates take effect).
  writeFileAlways(
    path.join(courseDir, ".claude", "settings.local.json"),
    `${JSON.stringify(claudeConfig.settingsLocalJson, null, 2)}\n`,
  );
  writeFileAlways(path.join(courseDir, ".codex", "config.toml"), codexConfig.configToml);

  const guide = renderAgentInstructions({
    courseId: cid,
    courseCode,
    title,
    policy,
    mountedSources,
    bufferDays,
  });
  writeFileAlways(path.join(courseDir, "CLAUDE.md"), guide);
  writeFileAlways(path.join(courseDir, "AGENTS.md"), guide);

  // Memory files created only if missing so repeated provisioning preserves learned memory.
  writeFileIfMissing(
    path.join(courseDir, "MEMORY.md"),
    renderCourseMemoryTemplate({
      courseId: cid,
      courseCode,
      title,
      goal,
      deadlineAt,
      weeklyHours,
      bufferDays,
    }),
  );
  writeFileIfMissing(
    path.join(courseDir, "class-memory.md"),
    renderClassMemoryTemplate({ courseCode, title }),
  );
  writeFileIfMissing(
    path.join(courseDir, "resource-map.md"),
    renderResourceMapTemplate(mountedSources),
  );

  // Tiny machine metadata for workspace discovery + artifact single-source manifest (not cognitive memory).
  const metaPath = path.join(courseDir, ".workspace.json");
  const existingMeta = fs.existsSync(metaPath)
    ? JSON.parse(fs.readFileSync(metaPath, "utf8"))
    : {};

  const metadata = {
    version: 1,
    botId,
    courseId: cid,
    courseCode,
    title,
    goal,
    deadlineAt,
    weeklyHours,
    bufferDays,
    provider,
    authoredThroughAt: existingMeta.authoredThroughAt || null,
    sourceFolders: mountedSources.map((m) => m.targetPath),
    artifacts: existingMeta.artifacts || {},
    createdAt: existingMeta.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeFileAlways(metaPath, `${JSON.stringify(metadata, null, 2)}\n`);

  const workspace = {
    botId,
    courseId: cid,
    courseCode,
    title,
    facultyRoot: root.facultyRoot,
    deanDir: root.deanDir,
    coursesRoot: root.coursesRoot,
    courseDir: policy.workingDirectory,
    artifactsDir: path.join(policy.workingDirectory, "artifacts"),
    solutionKeysDir: path.join(policy.workingDirectory, "solution_keys"),
    transcriptsDir: path.join(policy.workingDirectory, "transcripts"),
    memoryPath: path.join(policy.workingDirectory, "MEMORY.md"),
    classMemoryPath: path.join(policy.workingDirectory, "class-memory.md"),
    resourceMapPath: path.join(policy.workingDirectory, "resource-map.md"),
    metaPath,
    mountedSources,
    policy,
    providerConfigs: {
      "claude-code": claudeConfig,
      "codex-app-server": codexConfig,
    },
    metadata,
  };

  workspace.students = {};
  for (const sid of studentIds) {
    const stu = ensureStudentWorkspace(workspace, sid);
    workspace.students[stu.studentId] = stu;
  }

  return workspace;
}

/**
 * Register a single-source student-facing artifact (e.g. `artifacts/syllabus.tex`
 * -> compiled `syllabus.pdf` uploaded to Canvas file #42).
 * Rejects redundant duplicate Markdown copies of syllabus/exam deliverables.
 */
export function registerArtifactSource(
  workspace,
  { key, sourceRelativePath, compiledPdfPath = null, canvasFileId = null, kind = "document" },
) {
  const sourceAbs = assertPathAccess(
    workspace.policy,
    path.join(workspace.courseDir, sourceRelativePath),
    "write",
  );
  if (!sourceAbs.startsWith(workspace.artifactsDir + path.sep)) {
    throw new Error(`Artifact sources must live inside artifacts/: got ${sourceRelativePath}`);
  }
  if (kind === "syllabus" && sourceRelativePath.endsWith(".md")) {
    throw new Error(
      "Single-source policy: do not duplicate student-facing syllabi as .md files; author the canonical .tex/.typ/presentation source in artifacts/ instead.",
    );
  }

  const meta = JSON.parse(fs.readFileSync(workspace.metaPath, "utf8"));
  meta.artifacts = meta.artifacts || {};
  meta.artifacts[key] = {
    kind,
    source: sourceRelativePath,
    compiledPdf: compiledPdfPath,
    canvasFileId,
    updatedAt: new Date().toISOString(),
  };
  meta.updatedAt = new Date().toISOString();
  writeFileAlways(workspace.metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  workspace.metadata = meta;
  return meta.artifacts[key];
}

export function listCourseWorkspaces(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const coursesRoot = path.join(facultyRoot, "courses");
  if (!fs.existsSync(coursesRoot)) return [];

  const results = [];
  for (const entry of fs.readdirSync(coursesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const metaPath = path.join(coursesRoot, entry.name, ".workspace.json");
    if (!fs.existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      results.push({
        ...meta,
        courseDir: path.join(coursesRoot, entry.name),
      });
    } catch {
      // Skip malformed workspace metadata
    }
  }
  return results;
}
