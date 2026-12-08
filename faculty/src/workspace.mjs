import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

const VALID_DAYS = new Set(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

export function slugify(input, fallback = "course") {
  return String(input || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || fallback;
}

export function normalizeDepartment(input) {
  const rawName = typeof input === "string" ? input : input?.name || input?.slug || "";
  const cleaned = String(rawName).trim().replace(/^department\s+of\s+/i, "").trim();
  const name = cleaned || "General Studies";
  const rawSlug = typeof input === "object" && input?.slug ? input.slug : name;
  return { slug: slugify(rawSlug, "general"), name };
}

export function sanitizeId(input, label = "id") {
  const value = String(input ?? "").trim();
  if (!value || value === "." || value === ".." || !/^[a-zA-Z0-9._-]+$/.test(value)) {
    throw new Error(`Invalid ${label}: "${value}" (allowed: alphanumeric, ., _, -)`);
  }
  return value;
}

/**
 * Normalize per-day weekly availability (e.g. `{ mon: 2, wed: 2, sat: 4 }`)
 * and compute the total weekly commitment in hours (per OpenLMS AGENTS.md).
 */
export function normalizeWeeklyAvailability(availability, fallbackWeeklyHours = 6) {
  if (!availability || typeof availability !== "object" || Array.isArray(availability)) {
    const hours = Number(fallbackWeeklyHours);
    if (!Number.isFinite(hours) || hours <= 0) throw new Error("weeklyHours must be a positive number");
    return { weeklyAvailability: null, weeklyHours: Math.round(hours * 100) / 100 };
  }

  const normalized = {};
  let total = 0;
  for (const [day, rawHours] of Object.entries(availability)) {
    const key = day.toLowerCase().slice(0, 3);
    if (!VALID_DAYS.has(key)) throw new Error(`Invalid availability day: "${day}"`);
    const hours = Number(rawHours);
    if (!Number.isFinite(hours) || hours < 0 || hours > 24) {
      throw new Error(`Invalid hours for ${day}: ${rawHours}`);
    }
    if (hours > 0) {
      normalized[key] = Math.round(hours * 100) / 100;
      total += normalized[key];
    }
  }
  const weeklyHours = total > 0 ? Math.round(total * 100) / 100 : Number(fallbackWeeklyHours);
  return { weeklyAvailability: normalized, weeklyHours };
}

export function resolveFacultyRoot(overrides = {}) {
  if (overrides.facultyRoot) return path.resolve(overrides.facultyRoot);
  if (process.env.OPENLMS_FACULTY_HOME) return path.resolve(process.env.OPENLMS_FACULTY_HOME);
  const home = overrides.openlmsHome || process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME;
  return path.join(home, "faculty");
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Expected a directory: ${dir}`);
}

function writeIfMissing(filePath, content) {
  try {
    fs.writeFileSync(filePath, content, { flag: "wx", mode: 0o600 });
  } catch (err) {
    if (err.code !== "EEXIST" || !fs.lstatSync(filePath).isFile()) throw err;
  }
}

function writeAtomic(filePath, content) {
  try {
    if (!fs.lstatSync(filePath).isFile()) throw new Error(`Expected a regular file: ${filePath}`);
    if (fs.readFileSync(filePath, "utf8") === content) return;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function tryInitGitRepo(rootDir) {
  if (fs.existsSync(path.join(rootDir, ".git"))) return { initialized: true, created: false };
  try {
    const opts = { cwd: rootDir, stdio: "ignore" };
    execFileSync("git", ["init", "-q", "-b", "main"], opts);
    execFileSync("git", ["config", "user.name", "OpenLMS AI Faculty"], opts);
    execFileSync("git", ["config", "user.email", "professor@openlms.local"], opts);
    return { initialized: true, created: true };
  } catch {
    return { initialized: false, created: false };
  }
}

const FACULTY_GITIGNORE = `**/transcripts/\n**/.index/\n**/.cache/\n**/build/preview/\n**/*.aux\n**/*.log\n**/*.out\n**/*.toc\n**/*.fls\n**/*.fdb_latexmk\n**/*.synctex.gz\n.DS_Store\n`;

function formatAvailability(weeklyAvailability, weeklyHours) {
  if (!weeklyAvailability || Object.keys(weeklyAvailability).length === 0) return `${weeklyHours} hrs/week`;
  const slots = Object.entries(weeklyAvailability).map(([d, h]) => `${d} ${h}h`).join(", ");
  return `${weeklyHours} hrs/week (${slots})`;
}

function renderCourseGuide({ courseId, courseCode, title, policy, mountedSources, sourceUrls, bufferDays, weeklyAvailability, weeklyHours }) {
  const header = courseCode ? `${courseCode} — ${title}` : title;
  const mounts = mountedSources.length
    ? mountedSources.map((s) => `- \`sources/${s.alias}\` -> \`${s.targetPath}\` (read-only)`).join("\n")
    : "- None attached yet.";
  const urls = sourceUrls.length ? `\n- **Reference URLs:** ${sourceUrls.join(", ")}` : "";

  return `# Course Professor Workspace: ${header}

You are the AI Professor for **${header}** (Canvas Course ID: \`${courseId}\`, Bot: \`${policy.botId}\`).

## Boundaries
- **Writable directory (yours ONLY):** \`${policy.workingDirectory}\`
- **Read-only local mounts:**\n${mounts}${urls}
- **Read-only Dean context:** \`${policy.readOnlyRoots.find((r) => r.endsWith(`${path.sep}dean`)) || "../../dean"}\`
- **Isolation:** Never access sibling courses under \`../\`, OpenLMS tokens, or DB files. Use \`openlms_faculty\` MCP scoped to \`course_id=${courseId}\`.

## Workspace Layout (Single Source of Truth)
- \`MEMORY.md\` — Always-loaded index (**<= 150 lines**); pointers only, updated during dreaming.
- \`class-memory.md\` — Course memory **above** students; cross-checked against \`students/*/dreamed/*.md\`.
- \`resource-map.md\` — Index of mounted sources, URLs, and missing books to request.
- \`students/<id>/journal/\` — Awake-phase episodic notes (one short note per event).
- \`students/<id>/dreamed/\` — Consolidated \`mastery.md\` and \`pacing.md\`.
- \`artifacts/\` — Single editable source (\`.tex\`, or \`.md\` for Word worksheets) per student-facing deliverable. Build with \`openlms-doc build\` and upload to Canvas; never duplicate into a second format by hand.
- \`solution_keys/\` — Private mark schemes and worked solutions.
- \`transcripts/\` — Ephemeral run logs (gitignored).

## Teaching & Pacing Model
- Weekly commitment: **${formatAvailability(weeklyAvailability, weeklyHours)}**. Do not enforce hard deadlines—maintain an adaptive **projected completion date**.
- Assess prior knowledge first (diagnostic quiz/interview), pick the best format per topic, and let **mastery** decide progression.
- Author linearly ~${bufferDays} days ahead on a rolling horizon; if the learner moves faster, keep material coming.
`;
}

function renderResourceMap(mountedSources, sourceUrls) {
  const folders = mountedSources.length
    ? mountedSources.map((s) => `- \`sources/${s.alias}\` -> \`${s.targetPath}\` (read-only; search in place)`).join("\n")
    : "- _(No local folders attached yet.)_";
  const urls = sourceUrls.length
    ? `\n\n## Reference URLs\n${sourceUrls.map((u) => `- ${u}`).join("\n")}`
    : "";
  return `# Resource Map\n\n## Mounted Folders\n${folders}${urls}\n\n## Indexed Chapters & Missing Materials\n- _(Populate during course inception.)_\n`;
}

export function provisionDepartment(facultyRoot, department, { description = "" } = {}) {
  const dept = normalizeDepartment(department);
  const departmentsDir = path.join(facultyRoot, "departments");
  const dir = path.join(departmentsDir, dept.slug);
  ensureDir(departmentsDir);
  ensureDir(dir);
  const contextPath = path.join(dir, "CONTEXT.md");
  writeIfMissing(
    contextPath,
    [
      `# Department of ${dept.name}`,
      "",
      description.trim() || "Shared departmental conventions, notation, prerequisite map, and cross-course standards.",
      "",
      "## Conventions & Notation",
      "- _(Maintained by the Dean of Faculty; read-only for courses in this department.)_",
      "",
      "## Course Sequence",
      "- _(Courses provisioned into this department appear here.)_",
      "",
    ].join("\n"),
  );
  return { ...dept, dir: resolveCanonicalPath(dir), contextPath: resolveCanonicalPath(contextPath) };
}

export function listDepartments(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const departmentsDir = path.join(facultyRoot, "departments");
  if (!fs.existsSync(departmentsDir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(departmentsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(departmentsDir, entry.name);
    const contextPath = path.join(dir, "CONTEXT.md");
    let name = entry.name;
    if (fs.existsSync(contextPath)) {
      const heading = fs.readFileSync(contextPath, "utf8").match(/^#\s+(?:Department of\s+)?(.+)$/m);
      if (heading?.[1]) name = heading[1].trim();
    }
    out.push({ slug: entry.name, name, dir: resolveCanonicalPath(dir), contextPath: fs.existsSync(contextPath) ? resolveCanonicalPath(contextPath) : null });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

export function provisionFacultyRoot(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const deanDir = path.join(facultyRoot, "dean");
  const departmentsDir = path.join(facultyRoot, "departments");
  const coursesRoot = path.join(facultyRoot, "courses");
  const stateDir = path.join(facultyRoot, "state");

  for (const dir of [facultyRoot, deanDir, path.join(deanDir, "students"), departmentsDir, coursesRoot, stateDir]) ensureDir(dir);

  writeIfMissing(path.join(facultyRoot, ".gitignore"), FACULTY_GITIGNORE);
  writeIfMissing(
    path.join(deanDir, "MEMORY.md"),
    `# Faculty Dean — Working Memory\n\n> Keep <= 150 lines. Updated by the Dean and cross-course dreaming.\n\n## Learner Profile & Goals\n- _(Updated as the Dean learns about the learner.)_\n\n## Cross-Course Load & Signals\n- _(Pending first course check-in.)_\n`,
  );

  const git = options.initGit === false ? { initialized: false, created: false } : tryInitGitRepo(facultyRoot);
  const deanPolicy = createDeanSandboxPolicy({ deanDir, coursesRoot, openlmsHome: options.openlmsHome });

  writeAtomic(
    path.join(deanDir, "AGENTS.md"),
    `# OpenLMS Faculty Dean Workspace\n\n- **Writable:** \`${deanPolicy.workingDirectory}\` and \`departments/\`\n- Keep \`MEMORY.md\` <= 150 lines and maintain cross-course profiles in \`students/<student_id>.md\`.\n`,
  );

  return {
    facultyRoot: resolveCanonicalPath(facultyRoot),
    deanDir: resolveCanonicalPath(deanDir),
    departmentsDir: resolveCanonicalPath(departmentsDir),
    coursesRoot: resolveCanonicalPath(coursesRoot),
    stateDir: resolveCanonicalPath(stateDir),
    deanPolicy,
    git,
  };
}

function studentPaths(courseDir, sid) {
  const studentDir = path.join(courseDir, "students", sid);
  const dreamedDir = path.join(studentDir, "dreamed");
  return {
    studentId: sid,
    studentDir,
    dreamedDir,
    journalDir: path.join(studentDir, "journal"),
    masteryPath: path.join(dreamedDir, "mastery.md"),
    pacingPath: path.join(dreamedDir, "pacing.md"),
  };
}

export function ensureStudentWorkspace(workspace, studentId) {
  const sid = sanitizeId(studentId, "studentId");
  const student = studentPaths(workspace.courseDir, sid);
  assertPathAccess(workspace.policy, student.studentDir, "write");
  for (const dir of [student.studentDir, student.journalDir, student.dreamedDir]) ensureDir(dir);

  writeIfMissing(
    student.masteryPath,
    `# Dreamed Mastery — ${sid}\n\n## Active Gaps & Misconceptions\n- _(None recorded yet.)_\n\n## Mastered (Retired)\n- _(None recorded yet.)_\n`,
  );
  writeIfMissing(
    student.pacingPath,
    `# Dreamed Pacing & Preferences — ${sid}\n\n## Observed Velocity vs. Weekly Availability\n- _(Pending.)_\n\n## Learning & Format Preferences\n- _(Pending.)_\n`,
  );
  if (workspace.deanDir) {
    writeIfMissing(
      path.join(workspace.deanDir, "students", `${sid}.md`),
      `# Cross-Course Profile — ${sid}\n\n## Learning Preferences\n- _(Pending.)_\n\n## Active Workload & Projected Timelines\n- _(Pending.)_\n`,
    );
  }
  workspace.students[sid] = student;
  return student;
}

function readMetadata(metaPath) {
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
  const metadata = readMetadata(metaPath);
  if (metadata) {
    const courseDir = path.join(root.coursesRoot, metadata.directory);
    if (
      metadata.courseId !== cid ||
      path.dirname(courseDir) !== root.coursesRoot ||
      !fs.lstatSync(courseDir, { throwIfNoEntry: false })?.isDirectory()
    ) {
      throw new Error(`Invalid saved workspace for course ${cid}`);
    }
    return { metaPath, courseDir, metadata };
  }
  return { metaPath, courseDir: path.join(root.coursesRoot, `course-${cid}`), metadata: null };
}

function describeSourceMounts(courseDir, sourceFolders, protectedPaths) {
  const used = new Set();
  return [...new Set(sourceFolders.map((f) => resolveCanonicalPath(f)))].map((targetPath) => {
    if (protectedPaths.some((root) => isPathWithin(targetPath, root) || isPathWithin(root, targetPath))) {
      throw new Error(`Refusing to mount protected directory as course source: ${targetPath}`);
    }
    const base = slugify(path.basename(targetPath), "source");
    let alias = base;
    let n = 2;
    while (used.has(alias)) alias = `${base}-${n++}`;
    used.add(alias);
    return { alias, linkPath: path.join(courseDir, "sources", alias), targetPath };
  });
}

function syncSourceMounts(sourcesDir, mountedSources) {
  const desired = new Map(mountedSources.map(({ alias, targetPath }) => [alias, targetPath]));
  const entries = fs.readdirSync(sourcesDir, { withFileTypes: true });
  for (const { targetPath } of mountedSources) {
    if (!fs.statSync(targetPath, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Source folder does not exist or is not a directory: ${targetPath}`);
    }
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink() && desired.has(entry.name)) {
      throw new Error(`Source mount already exists: ${entry.name}`);
    }
  }
  for (const entry of entries) {
    if (!entry.isSymbolicLink()) continue;
    const link = path.join(sourcesDir, entry.name);
    if (fs.readlinkSync(link) === desired.get(entry.name)) desired.delete(entry.name);
    else fs.unlinkSync(link);
  }
  for (const [alias, targetPath] of desired) {
    fs.symlinkSync(targetPath, path.join(sourcesDir, alias), "dir");
  }
}

function buildWorkspaceHandle(root, policy, mountedSources, metadata, metaPath) {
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

function existingStudentIds(courseDir) {
  return fs
    .readdirSync(path.join(courseDir, "students"), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

/**
 * Provision (or idempotently update) an isolated course workspace with
 * host-owned state in `faculty/state/<courseId>.json` and shared `AGENTS.md`.
 */
export function provisionCourseWorkspace({
  courseId,
  title = undefined,
  courseCode = undefined,
  department = undefined,
  goalId = undefined,
  syllabusHours = undefined,
  statusNote = undefined,
  studentIds = undefined,
  goal = undefined,
  learningPath = undefined,
  weeklyAvailability = undefined,
  weeklyHours = undefined,
  projectedCompletionAt = undefined,
  bufferDays = undefined,
  sourceFolders = undefined,
  sourceUrls = undefined,
  libraryRoot = undefined,
  provider = undefined,
  defaultProvider = "claude-code",
  facultyRoot = null,
  openlmsHome = null,
  initGit = true,
}) {
  const cid = sanitizeId(courseId, "courseId");
  const root = provisionFacultyRoot({ facultyRoot, openlmsHome, initGit });
  const saved = findCourse(root, cid);
  const existing = saved.metadata || {};

  const resolvedTitle = title !== undefined ? title : existing.title;
  if (!resolvedTitle || !String(resolvedTitle).trim()) {
    throw new Error("provisionCourseWorkspace requires a non-empty title");
  }

  const resolvedCode = courseCode !== undefined ? courseCode : (existing.courseCode ?? "");
  const resolvedDepartment = department !== undefined
    ? normalizeDepartment(department)
    : normalizeDepartment(existing.department || "General Studies");
  provisionDepartment(root.facultyRoot, resolvedDepartment);
  const resolvedGoalId = goalId !== undefined ? goalId : (existing.goalId ?? null);
  const resolvedSyllabusHours = syllabusHours !== undefined ? syllabusHours : (existing.syllabusHours ?? null);
  const resolvedStatusNote = statusNote !== undefined ? statusNote : (existing.statusNote ?? null);
  const resolvedGoal = goal !== undefined ? goal : (existing.goal ?? "");
  const resolvedPath = learningPath !== undefined ? learningPath : (existing.learningPath ?? null);
  const resolvedBuffer = bufferDays !== undefined ? bufferDays : (existing.bufferDays ?? 28);
  const resolvedProjected =
    projectedCompletionAt !== undefined ? projectedCompletionAt : (existing.projectedCompletionAt ?? null);
  const resolvedProvider = provider ?? existing.provider ?? defaultProvider;
  const resolvedSources = sourceFolders !== undefined ? sourceFolders : (existing.sourceFolders ?? []);
  const resolvedUrls = sourceUrls !== undefined ? [...new Set(sourceUrls.filter(Boolean))] : (existing.sourceUrls ?? []);
  const resolvedLibrary = libraryRoot !== undefined ? libraryRoot : (existing.libraryRoot ?? null);

  const availInput = weeklyAvailability !== undefined ? weeklyAvailability : existing.weeklyAvailability;
  const hoursInput = weeklyHours !== undefined ? weeklyHours : (existing.weeklyHours ?? 6);
  const { weeklyAvailability: resolvedAvailability, weeklyHours: resolvedHours } =
    normalizeWeeklyAvailability(availInput, hoursInput);

  const { courseDir, metaPath } = saved;
  ensureDir(courseDir);
  for (const sub of ["students", "artifacts", "solution_keys", "sources", "transcripts"]) {
    ensureDir(path.join(courseDir, sub));
  }

  const mountedSources = describeSourceMounts(courseDir, resolvedSources, [
    root.facultyRoot,
    ...root.deanPolicy.deniedPaths,
  ]);
  if (sourceFolders !== undefined || !existing.courseId) {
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
    libraryRoot: resolvedLibrary,
    openlmsHome: openlmsHome || process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
  });

  writeAtomic(
    path.join(courseDir, "AGENTS.md"),
    renderCourseGuide({
      courseId: cid,
      courseCode: resolvedCode,
      title: resolvedTitle,
      policy,
      mountedSources,
      sourceUrls: resolvedUrls,
      bufferDays: resolvedBuffer,
      weeklyAvailability: resolvedAvailability,
      weeklyHours: resolvedHours,
    }),
  );

  const header = resolvedCode ? `${resolvedCode} — ${resolvedTitle}` : resolvedTitle;
  writeIfMissing(
    path.join(courseDir, "MEMORY.md"),
    `# ${header} — Working Memory\n\n> Keep <= 150 lines; pointers only (never duplicate PDFs/syllabi from \`artifacts/\`).\n\n## Active Priorities\n- Run diagnostic placement, inspect \`sources/\`, and author the first rolling horizon.\n`,
  );
  writeIfMissing(
    path.join(courseDir, "class-memory.md"),
    `# Class Memory — ${header}\n\n> Course-level memory above individual students.\n\n## Material Effectiveness & Bottlenecks\n- _(Pending first assessment cycle.)_\n\n## Next Rolling Window Adjustments\n- _(Pending.)_\n`,
  );
  writeIfMissing(path.join(courseDir, "resource-map.md"), renderResourceMap(mountedSources, resolvedUrls));

  const metadata = {
    version: 2,
    botId,
    courseId: cid,
    directory: path.basename(courseDir),
    courseCode: resolvedCode,
    title: resolvedTitle,
    department: resolvedDepartment,
    goalId: resolvedGoalId,
    syllabusHours: resolvedSyllabusHours,
    statusNote: resolvedStatusNote,
    goal: resolvedGoal,
    learningPath: resolvedPath,
    weeklyAvailability: resolvedAvailability,
    weeklyHours: resolvedHours,
    projectedCompletionAt: resolvedProjected,
    bufferDays: resolvedBuffer,
    provider: resolvedProvider,
    authoredThroughAt: existing.authoredThroughAt || null,
    sessions: existing.sessions || {},
    sourceFolders: mountedSources.map((m) => m.targetPath),
    sourceUrls: resolvedUrls,
    libraryRoot: resolvedLibrary ? resolveCanonicalPath(resolvedLibrary) : null,
    artifacts: existing.artifacts || {},
    createdAt: existing.createdAt || new Date().toISOString(),
    updatedAt: existing.updatedAt,
  };
  if (JSON.stringify(metadata) !== JSON.stringify(existing)) metadata.updatedAt = new Date().toISOString();
  writeAtomic(metaPath, `${JSON.stringify(metadata, null, 2)}\n`);

  const workspace = buildWorkspaceHandle(root, policy, mountedSources, metadata, metaPath);
  const existingStudents = existingStudentIds(courseDir);
  const initialStudents = studentIds ?? (existingStudents.length ? [] : ["student-1"]);
  for (const sid of new Set([...existingStudents, ...initialStudents])) ensureStudentWorkspace(workspace, sid);

  return workspace;
}

export function loadCourseWorkspace({ courseId, facultyRoot = null, openlmsHome = null }) {
  const cid = sanitizeId(courseId, "courseId");
  const rootPath = resolveCanonicalPath(resolveFacultyRoot({ facultyRoot, openlmsHome }));
  const root = {
    facultyRoot: rootPath,
    coursesRoot: path.join(rootPath, "courses"),
    deanDir: path.join(rootPath, "dean"),
    stateDir: path.join(rootPath, "state"),
  };
  const { metadata, courseDir, metaPath } = findCourse(root, cid);
  if (!metadata) return null;

  const policy = createCourseSandboxPolicy({
    botId: `course-${cid}`,
    courseId: cid,
    courseDir,
    coursesRoot: root.coursesRoot,
    deanDir: root.deanDir,
    sourceFolders: metadata.sourceFolders,
    libraryRoot: metadata.libraryRoot,
    openlmsHome: openlmsHome || undefined,
  });
  const mountedSources = describeSourceMounts(courseDir, policy.sourceFolders, [root.facultyRoot, ...policy.deniedPaths]);
  const workspace = buildWorkspaceHandle(root, policy, mountedSources, metadata, metaPath);
  for (const sid of existingStudentIds(courseDir)) workspace.students[sid] = studentPaths(courseDir, sid);
  return workspace;
}

export function registerArtifactSource(
  workspace,
  { key, sourceRelativePath, compiledPdfPath = null, canvasFileId = null, kind = "document" },
) {
  const sourceAbs = assertPathAccess(workspace.policy, path.join(workspace.courseDir, sourceRelativePath), "write");
  if (!sourceAbs.startsWith(workspace.artifactsDir + path.sep)) {
    throw new Error(`Artifact sources must live inside artifacts/: got ${sourceRelativePath}`);
  }
  if (kind === "syllabus" && sourceRelativePath.endsWith(".md")) {
    throw new Error("Single-source policy: author student-facing syllabi in artifacts/ as .tex/.typ/slides, not duplicate .md.");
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
  const metadata = { ...readMetadata(workspace.metaPath), ...changes, updatedAt: new Date().toISOString() };
  writeAtomic(workspace.metaPath, `${JSON.stringify(metadata, null, 2)}\n`);
  workspace.metadata = metadata;
  return metadata;
}

export function listCourseWorkspaces(options = {}) {
  const facultyRoot = resolveFacultyRoot(options);
  const stateDir = path.join(facultyRoot, "state");
  const coursesRoot = path.join(facultyRoot, "courses");
  if (!fs.existsSync(stateDir)) return [];

  const courses = [];
  for (const file of fs.readdirSync(stateDir, { withFileTypes: true })) {
    if (!file.isFile() || !file.name.endsWith(".json")) continue;
    const raw = readMetadata(path.join(stateDir, file.name));
    if (!raw?.courseId) continue;
    const saved = findCourse({ stateDir, coursesRoot }, path.basename(file.name, ".json"));
    if (saved.metadata) courses.push({ ...saved.metadata, courseDir: saved.courseDir });
  }
  return courses;
}
