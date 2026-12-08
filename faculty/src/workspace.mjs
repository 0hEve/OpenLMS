import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_OPENLMS_HOME,
  assertPathAccess,
  createCourseSandboxPolicy,
  createDeanSandboxPolicy,
  isPathWithin,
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
  if (!value || value === "." || value === ".." || !/^[a-zA-Z0-9._-]+$/.test(value)) {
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

function ensureDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Expected a directory: ${dir}`);
}

function writeFileIfMissing(filePath, content) {
  try {
    fs.writeFileSync(filePath, content, { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST" || !fs.lstatSync(filePath).isFile()) throw err;
  }
}

function writeFileAlways(filePath, content) {
  try {
    if (!fs.lstatSync(filePath).isFile()) throw new Error(`Expected a regular file: ${filePath}`);
    if (fs.readFileSync(filePath, "utf8") === content) return;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

function writeAgentGuide(directory, content) {
  const guidePath = path.join(directory, "AGENTS.md");
  const legacyPath = path.join(directory, "CLAUDE.md");
  try {
    const legacy = fs.lstatSync(legacyPath);
    if (legacy.isFile() && (!fs.existsSync(guidePath) ||
        fs.readFileSync(legacyPath, "utf8") !== fs.readFileSync(guidePath, "utf8"))) {
      fs.copyFileSync(legacyPath, path.join(directory, `legacy-guide-${randomUUID()}.md`),
        fs.constants.COPYFILE_EXCL);
    }
    fs.unlinkSync(legacyPath);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  writeFileAlways(guidePath, content);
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

function renderCourseMemoryTemplate({ courseCode, title }) {
  const header = courseCode ? `${courseCode} — ${title}` : title;
  return `# ${header} — Professor Working Memory

> Always-loaded course entrypoint (keep <= 150 lines; consolidated during dreaming).
> Do NOT duplicate syllabus or lecture content here — link to canonical sources in \`artifacts/\` and Canvas via \`openlms-mcp\`.

## Canonical Artifacts (Single Source of Truth)
- Syllabus source: _(create \`artifacts/syllabus.tex\` or \`artifacts/syllabus.typ\` -> compile to PDF -> upload to Canvas)_

## Active Priorities
- Inspect mounted read-only sources in \`sources/\` (see \`resource-map.md\`).
- Draft the course syllabus, confirm gaps/book requests with the student, and author the first rolling buffer.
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

## Workspace Access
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
  const stateDir = path.join(facultyRoot, "state");

  for (const dir of [facultyRoot, deanDir, deanStudentsDir, coursesRoot, stateDir]) ensureDirectory(dir);

  writeFileIfMissing(path.join(facultyRoot, ".gitignore"), FACULTY_GITIGNORE);
  writeFileIfMissing(path.join(deanDir, "MEMORY.md"), renderDeanMemoryTemplate());

  const git = options.initGit === false ? { initialized: false, created: false } : tryInitGitRepo(facultyRoot);

  const deanPolicy = createDeanSandboxPolicy({
    deanDir,
    coursesRoot,
    openlmsHome: options.openlmsHome,
  });

  const deanGuide = `# OpenLMS Faculty Dean Workspace

You are the cross-course Faculty Dean consolidation agent.
- **Writable directory:** \`${deanPolicy.workingDirectory}\`
- **Read-only access:** \`${deanPolicy.coursesRoot}\` (read \`courses/*/students/*/dreamed/*.md\` and \`courses/*/class-memory.md\`).
- Keep \`MEMORY.md\` <= 150 lines and maintain per-student cross-course summaries in \`students/<student_id>.md\`.
`;
  writeAgentGuide(deanDir, deanGuide);

  return {
    facultyRoot: resolveCanonicalPath(facultyRoot),
    deanDir: resolveCanonicalPath(deanDir),
    coursesRoot: resolveCanonicalPath(coursesRoot),
    stateDir: resolveCanonicalPath(stateDir),
    deanPolicy,
    git,
  };
}

/**
 * Ensure a student's memory sub-tree exists inside both the course workspace and dean/.
 */
export function ensureStudentWorkspace(workspace, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const student = studentWorkspacePaths(workspace.courseDir, sid);
  assertPathAccess(workspace.policy, student.studentDir, "write");
  for (const dir of [student.studentDir, student.journalDir, student.dreamedDir]) ensureDirectory(dir);
  writeFileIfMissing(student.masteryPath, renderStudentMasteryTemplate(sid));
  writeFileIfMissing(student.pacingPath, renderStudentPacingTemplate(sid));

  if (workspace.deanDir) {
    const deanStudentPath = path.join(workspace.deanDir, "students", `${sid}.md`);
    writeFileIfMissing(deanStudentPath, renderDeanStudentTemplate(sid));
  }

  workspace.students[sid] = student;
  return student;
}

function studentWorkspacePaths(courseDir, studentId) {
  const studentDir = path.join(courseDir, "students", studentId);
  const dreamedDir = path.join(studentDir, "dreamed");
  return {
    studentId,
    studentDir,
    dreamedDir,
    journalDir: path.join(studentDir, "journal"),
    masteryPath: path.join(dreamedDir, "mastery.md"),
    pacingPath: path.join(dreamedDir, "pacing.md"),
  };
}

function existingStudentIds(courseDir) {
  return fs.readdirSync(path.join(courseDir, "students"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function readCourseMetadata(metaPath) {
  try {
    if (!fs.lstatSync(metaPath).isFile()) throw new Error(`Expected a regular file: ${metaPath}`);
    return JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

function findCourse(root, cid) {
  const metaPath = path.join(root.stateDir, `${cid}.json`);
  const saved = readCourseMetadata(metaPath);
  if (saved) {
    const courseDir = path.join(root.coursesRoot, saved.directory);
    if (saved.courseId !== cid || path.dirname(courseDir) !== root.coursesRoot ||
        !fs.lstatSync(courseDir, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Invalid saved workspace for course ${cid}`);
    }
    return { metaPath, courseDir, metadata: saved };
  }

  // The preliminary version stored control metadata inside course directories.
  const stableName = `course-${cid}`;
  const entries = fs.existsSync(root.coursesRoot)
    ? fs.readdirSync(root.coursesRoot, { withFileTypes: true }) : [];
  for (const entry of entries) {
    if (!entry.isDirectory() || (entry.name !== stableName && !entry.name.startsWith(stableName + "-"))) continue;
    const courseDir = path.join(root.coursesRoot, entry.name);
    const legacyPath = path.join(courseDir, ".workspace.json");
    const metadata = readCourseMetadata(legacyPath);
    if (metadata?.courseId === cid) return { metaPath, courseDir, metadata, legacyPath };
  }
  return { metaPath, courseDir: path.join(root.coursesRoot, stableName), metadata: null };
}

function describeSourceMounts(courseDir, sourceFolders, protectedPaths) {
  const usedAliases = new Set();
  return [...new Set(sourceFolders.map((folder) => resolveCanonicalPath(folder)))].map((targetPath) => {
    if (protectedPaths.some((root) => isPathWithin(targetPath, root) || isPathWithin(root, targetPath))) {
      throw new Error(`Refusing to mount protected directory as course source: ${targetPath}`);
    }
    const slug = slugify(path.basename(targetPath), "source");
    let alias = slug;
    let suffix = 2;
    while (usedAliases.has(alias)) alias = `${slug}-${suffix++}`;
    usedAliases.add(alias);

    return { alias, linkPath: path.join(courseDir, "sources", alias), targetPath };
  });
}

function syncSourceMounts(sourcesDir, mountedSources) {
  const desiredLinks = new Map(mountedSources.map(({ alias, targetPath }) => [alias, targetPath]));
  const entries = fs.readdirSync(sourcesDir, { withFileTypes: true });
  // Validate the whole update before touching existing links.
  for (const { targetPath } of mountedSources) {
    if (!fs.statSync(targetPath, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Source folder does not exist or is not a directory: ${targetPath}`);
    }
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink() && desiredLinks.has(entry.name)) {
      throw new Error(`Source mount already exists: ${entry.name}`);
    }
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(sourcesDir, entry.name);
    if (fs.readlinkSync(link) === desiredLinks.get(entry.name)) {
      desiredLinks.delete(entry.name);
    } else {
      fs.unlinkSync(link);
    }
  }
  for (const [alias, targetPath] of desiredLinks) {
    fs.symlinkSync(targetPath, path.join(sourcesDir, alias), "dir");
  }
}

/**
 * Provision an isolated, dual-provider (Claude Code + Codex App-Server) workspace
 * for a single course. Safe to call repeatedly (idempotent): omitted fields
 * preserve existing configuration in the host-owned state directory.
 */
export function provisionCourseWorkspace({
  courseId,
  title = undefined,
  courseCode = undefined,
  studentIds = undefined,
  goal = undefined,
  deadlineAt = undefined,
  weeklyHours = undefined,
  bufferDays = undefined,
  sourceFolders = undefined,
  provider = undefined,
  defaultProvider = "claude-code",
  facultyRoot = null,
  openlmsHome = null,
  initGit = true,
}) {
  const cid = sanitizeId(courseId, "courseId");
  const root = provisionFacultyRoot({ facultyRoot, openlmsHome, initGit });
  const saved = findCourse(root, cid);
  const existingMeta = saved.metadata || {};

  const resolvedTitle = title !== undefined ? title : existingMeta.title;
  if (!resolvedTitle || !String(resolvedTitle).trim()) {
    throw new Error("provisionCourseWorkspace requires a non-empty title");
  }

  const resolvedCourseCode = courseCode !== undefined ? courseCode : (existingMeta.courseCode ?? "");
  const resolvedGoal = goal !== undefined ? goal : (existingMeta.goal ?? "");
  const resolvedDeadlineAt = deadlineAt !== undefined ? deadlineAt : (existingMeta.deadlineAt ?? null);
  const resolvedWeeklyHours = weeklyHours !== undefined ? weeklyHours : (existingMeta.weeklyHours ?? 6);
  const resolvedBufferDays = bufferDays !== undefined ? bufferDays : (existingMeta.bufferDays ?? 28);
  const resolvedProvider = provider ?? existingMeta.provider ?? defaultProvider;
  const resolvedSourceFolders =
    sourceFolders !== undefined ? sourceFolders : (existingMeta.sourceFolders ?? []);

  const { courseDir, metaPath } = saved;
  ensureDirectory(courseDir);
  for (const rel of ["students", "artifacts", "solution_keys", "sources", "transcripts"]) {
    ensureDirectory(path.join(courseDir, rel));
  }
  const mountedSources = describeSourceMounts(courseDir, resolvedSourceFolders, [
    root.facultyRoot,
    ...root.deanPolicy.deniedPaths,
  ]);
  if (sourceFolders !== undefined || !existingMeta.courseId) {
    syncSourceMounts(path.join(courseDir, "sources"), mountedSources);
  }
  const botId = `course-${cid}`;
  const policy = createCourseSandboxPolicy({
    botId,
    courseId: cid,
    courseDir,
    coursesRoot: root.coursesRoot,
    deanDir: root.deanDir,
    sourceFolders: mountedSources.map((m) => m.targetPath),
    openlmsHome: openlmsHome || process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
  });

  const guide = renderAgentInstructions({
    courseId: cid,
    courseCode: resolvedCourseCode,
    title: resolvedTitle,
    policy,
    mountedSources,
    bufferDays: resolvedBufferDays,
  });
  writeAgentGuide(courseDir, guide);

  // Memory files created only if missing so repeated provisioning preserves learned memory.
  writeFileIfMissing(
    path.join(courseDir, "MEMORY.md"),
    renderCourseMemoryTemplate({ courseCode: resolvedCourseCode, title: resolvedTitle }),
  );
  writeFileIfMissing(
    path.join(courseDir, "class-memory.md"),
    renderClassMemoryTemplate({ courseCode: resolvedCourseCode, title: resolvedTitle }),
  );
  writeFileIfMissing(
    path.join(courseDir, "resource-map.md"),
    renderResourceMapTemplate(mountedSources),
  );

  // Tiny machine metadata for workspace discovery + artifact single-source manifest (not cognitive memory).
  const metadata = {
    version: 1,
    botId,
    courseId: cid,
    directory: path.basename(courseDir),
    courseCode: resolvedCourseCode,
    title: resolvedTitle,
    goal: resolvedGoal,
    deadlineAt: resolvedDeadlineAt,
    weeklyHours: resolvedWeeklyHours,
    bufferDays: resolvedBufferDays,
    provider: resolvedProvider,
    authoredThroughAt: existingMeta.authoredThroughAt || null,
    sourceFolders: mountedSources.map((m) => m.targetPath),
    artifacts: existingMeta.artifacts || {},
    createdAt: existingMeta.createdAt || new Date().toISOString(),
    updatedAt: existingMeta.updatedAt,
  };
  if (JSON.stringify(metadata) !== JSON.stringify(existingMeta)) metadata.updatedAt = new Date().toISOString();
  writeFileAlways(metaPath, `${JSON.stringify(metadata, null, 2)}\n`);
  if (saved.legacyPath) fs.unlinkSync(saved.legacyPath);

  const workspace = buildCourseWorkspace(root, policy, mountedSources, metadata, metaPath);

  // Discover existing student directories so reopening never drops enrolled students.
  const existingStudents = existingStudentIds(courseDir);
  const newStudents = studentIds ?? (existingStudents.length ? [] : ["student-1"]);
  for (const sid of new Set([...existingStudents, ...newStudents])) ensureStudentWorkspace(workspace, sid);

  return workspace;
}

function buildCourseWorkspace(root, policy, mountedSources, metadata, metaPath) {
  return {
    botId: policy.botId,
    courseId: policy.courseId,
    courseCode: metadata.courseCode,
    title: metadata.title,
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
    metadata,
    students: Object.create(null),
  };
}

/**
 * Load an already-provisioned course workspace strictly from disk without
 * overwriting saved metadata or source mounts. Returns null if not found.
 */
export function loadCourseWorkspace({
  courseId,
  facultyRoot = null,
  openlmsHome = null,
}) {
  const cid = sanitizeId(courseId, "courseId");
  const facultyRootPath = resolveCanonicalPath(resolveFacultyRoot({ facultyRoot, openlmsHome }));
  const root = {
    facultyRoot: facultyRootPath,
    coursesRoot: path.join(facultyRootPath, "courses"),
    deanDir: path.join(facultyRootPath, "dean"),
    stateDir: path.join(facultyRootPath, "state"),
  };
  const { metadata, courseDir, metaPath } = findCourse(root, cid);
  if (!metadata) return null;

  const policyArgs = {
    botId: `course-${cid}`,
    courseId: cid,
    courseDir,
    coursesRoot: root.coursesRoot,
    deanDir: root.deanDir,
    openlmsHome: openlmsHome || undefined,
  };
  const policy = createCourseSandboxPolicy({ ...policyArgs, sourceFolders: metadata.sourceFolders });
  const mountedSources = describeSourceMounts(courseDir, policy.sourceFolders, [
    root.facultyRoot,
    ...policy.deniedPaths,
  ]);
  const workspace = buildCourseWorkspace(root, policy, mountedSources, metadata, metaPath);
  for (const sid of existingStudentIds(courseDir)) {
    workspace.students[sid] = studentWorkspacePaths(courseDir, sid);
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

  const artifact = {
    kind,
    source: sourceRelativePath,
    compiledPdf: compiledPdfPath,
    canvasFileId,
    updatedAt: new Date().toISOString(),
  };
  updateCourseMetadata(workspace, { artifacts: { ...workspace.metadata.artifacts, [key]: artifact } });
  return artifact;
}

export function updateCourseMetadata(workspace, changes) {
  const metadata = { ...readCourseMetadata(workspace.metaPath), ...changes, updatedAt: new Date().toISOString() };
  writeFileAlways(workspace.metaPath, `${JSON.stringify(metadata, null, 2)}\n`);
  workspace.metadata = metadata;
  return metadata;
}

export function listCourseWorkspaces(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const coursesRoot = path.join(facultyRoot, "courses");
  const stateDir = path.join(facultyRoot, "state");
  const courses = new Map();

  if (fs.existsSync(stateDir)) {
    for (const file of fs.readdirSync(stateDir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const saved = findCourse({ stateDir, coursesRoot }, path.basename(file.name, ".json"));
      if (saved.metadata) courses.set(saved.metadata.courseId, { ...saved.metadata, courseDir: saved.courseDir });
    }
  }
  if (fs.existsSync(coursesRoot)) {
    for (const entry of fs.readdirSync(coursesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const courseDir = path.join(coursesRoot, entry.name);
      const legacy = readCourseMetadata(path.join(courseDir, ".workspace.json"));
      if (legacy && !courses.has(legacy.courseId)) courses.set(legacy.courseId, { ...legacy, courseDir });
    }
  }

  return [...courses.values()];
}
