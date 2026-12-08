import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ClaudeCodeProviderAdapter,
  CodexAppServerProviderAdapter,
  FacultyOrchestrator,
  MAX_MEMORY_LINES,
  MockProviderAdapter,
  PermissionBroker,
  SandboxViolationError,
  appendStudentJournal,
  assertPathAccess,
  enforceMemoryCap,
  evaluateBufferStatus,
  evaluateDreamTrigger,
  evaluatePathAccess,
  listCourseWorkspaces,
  loadCourseWorkspace,
  provisionCourseWorkspace,
  registerArtifactSource,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../bin/openlms-faculty");

function makeTempDir(prefix = "openlms-faculty-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("provisions dual-provider (Claude Code + Codex) course workspace with read-only source mounts", () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const studentNotes = path.join(tmp, "math242-materials");
  fs.mkdirSync(studentNotes, { recursive: true });
  fs.writeFileSync(path.join(studentNotes, "lecture1.txt"), "Integration by parts", "utf8");

  const ws = provisionCourseWorkspace({
    courseId: "242",
    courseCode: "MATH 242",
    title: "Calculus and Analytic Geometry II",
    studentIds: ["kevin"],
    deadlineAt: "2027-05-15T23:59:00Z",
    weeklyHours: 8,
    bufferDays: 28,
    sourceFolders: [studentNotes],
    facultyRoot,
    openlmsHome: tmp,
  });

  for (const directory of [ws.courseDir, ws.deanDir]) {
    assert.ok(fs.existsSync(path.join(directory, "AGENTS.md")));
    assert.ok(!fs.existsSync(path.join(directory, "CLAUDE.md")));
    assert.ok(!fs.existsSync(path.join(directory, ".claude", "settings.local.json")));
    assert.ok(!fs.existsSync(path.join(directory, ".codex", "config.toml")));
  }

  // Hierarchical student -> class -> dean structure exists.
  assert.ok(fs.existsSync(path.join(ws.courseDir, "MEMORY.md")));
  assert.ok(fs.existsSync(path.join(ws.courseDir, "class-memory.md")));
  assert.ok(fs.existsSync(path.join(ws.courseDir, "resource-map.md")));
  assert.ok(fs.existsSync(path.join(ws.courseDir, "students", "kevin", "journal")));
  assert.ok(fs.existsSync(path.join(ws.courseDir, "students", "kevin", "dreamed", "mastery.md")));
  assert.ok(fs.existsSync(path.join(ws.courseDir, "students", "kevin", "dreamed", "pacing.md")));
  assert.ok(fs.existsSync(path.join(ws.deanDir, "MEMORY.md")));
  assert.ok(fs.existsSync(path.join(ws.deanDir, "students", "kevin.md")));

  // Mounted source symlink points read-only to the student's local directory.
  assert.equal(ws.mountedSources.length, 1);
  assert.equal(
    fs.readFileSync(path.join(ws.mountedSources[0].linkPath, "lecture1.txt"), "utf8"),
    "Integration by parts",
  );

  const guidePath = path.join(ws.courseDir, "AGENTS.md");
  const legacyPath = path.join(ws.courseDir, "CLAUDE.md");
  fs.copyFileSync(guidePath, legacyPath);
  const mountStat = fs.lstatSync(ws.mountedSources[0].linkPath);

  // Re-provisioning the same courseId (even with different title/code) reuses the same folder.
  const wsAgain = provisionCourseWorkspace({
    courseId: "242",
    title: "Calc II Renamed",
    facultyRoot,
    openlmsHome: tmp,
  });
  assert.equal(wsAgain.courseDir, ws.courseDir);
  assert.ok(!fs.existsSync(legacyPath));
  assert.equal(evaluatePathAccess(wsAgain.policy, wsAgain.metaPath).allowed, false);
  assert.equal(fs.lstatSync(ws.mountedSources[0].linkPath).ino, mountStat.ino);

  // Refuses mounting a protected directory (e.g., OpenLMS tokens/) as a course source.
  const fakeTokensDir = path.join(tmp, "tokens");
  fs.mkdirSync(fakeTokensDir, { recursive: true });
  assert.throws(
    () =>
      provisionCourseWorkspace({
        courseId: "242",
        title: "Calc II",
        sourceFolders: [fakeTokensDir],
        facultyRoot,
        openlmsHome: tmp,
      }),
    /Refusing to mount protected directory/,
  );

  assert.throws(
    () => provisionCourseWorkspace({ courseId: "242", sourceFolders: [path.join(tmp, "missing")],
      facultyRoot, openlmsHome: tmp }),
    /Source folder does not exist/,
  );
  assert.equal(fs.lstatSync(ws.mountedSources[0].linkPath).ino, mountStat.ino);

  // Discovery lists provisioned workspace cleanly.
  const listed = listCourseWorkspaces({ facultyRoot });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].courseId, "242");

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("enforces strict per-course folder sandboxing, cross-course isolation, and symlink escape protection", () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const sourceDir = path.join(tmp, "textbooks");
  const outsideSecretDir = path.join(tmp, "outside-secret");
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(outsideSecretDir, { recursive: true });
  fs.writeFileSync(path.join(outsideSecretDir, "private.txt"), "secret", "utf8");
  fs.writeFileSync(path.join(tmp, "secrets.env"), "OPENLMS_KEY=nope", "utf8");

  const mathWs = provisionCourseWorkspace({
    courseId: "242",
    courseCode: "MATH242",
    title: "Calculus II",
    sourceFolders: [sourceDir],
    facultyRoot,
    openlmsHome: tmp,
  });

  const csWs = provisionCourseWorkspace({
    courseId: "441",
    courseCode: "CS441",
    title: "Machine Learning",
    facultyRoot,
    openlmsHome: tmp,
  });

  // 1. Writable inside own course workspace.
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(mathWs.courseDir, "artifacts", "paper1.tex"), "write")
      .allowed,
    true,
  );

  // 2. Read-only inside mounted student folder and dean directory (writes blocked).
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(sourceDir, "stewart.pdf"), "read").allowed,
    true,
  );
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(sourceDir, "stewart.pdf"), "write").allowed,
    false,
  );
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(mathWs.deanDir, "MEMORY.md"), "read").allowed,
    true,
  );
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(mathWs.deanDir, "MEMORY.md"), "write").allowed,
    false,
  );

  // 3. Cross-course access blocked for both read and write.
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(csWs.courseDir, "MEMORY.md"), "read").scope,
    "cross_course_denied",
  );
  assert.throws(
    () => assertPathAccess(mathWs.policy, path.join(csWs.courseDir, "MEMORY.md"), "write"),
    SandboxViolationError,
  );

  // 4. Relative `../` traversal and symlink escape both blocked.
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(mathWs.courseDir, "..", path.basename(csWs.courseDir), "MEMORY.md"), "read")
      .allowed,
    false,
  );
  const escapeLink = path.join(mathWs.courseDir, "artifacts", "escape-link");
  fs.symlinkSync(outsideSecretDir, escapeLink, "dir");
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(escapeLink, "private.txt"), "read").allowed,
    false,
  );

  // 5. OpenLMS secrets.env is explicitly protected.
  assert.equal(
    evaluatePathAccess(mathWs.policy, path.join(tmp, "secrets.env"), "read").scope,
    "denied",
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("PermissionBroker scopes MCP tools to course_id and gates unclassified shell commands", async () => {
  const tmp = makeTempDir();
  const ws = provisionCourseWorkspace({
    courseId: "242",
    title: "Calculus II",
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
  });

  const approvalPrompts = [];
  const broker = new PermissionBroker(ws.policy, {
    onApprovalRequest: async (req) => {
      approvalPrompts.push(req);
      return true;
    },
  });

  // Same-course MCP allowed; cross-course MCP denied.
  assert.equal(
    (await broker.authorize({ tool: "mcp__openlms_faculty__create_module", args: { course_id: 242 } }))
      .action,
    "allow",
  );
  assert.equal(
    (await broker.authorize({ tool: "mcp__openlms_faculty__create_module", args: { course_id: 999 } }))
      .action,
    "deny",
  );

  // Even common build and search commands require approval inside the native sandbox.
  assert.equal(
    broker.evaluate({ tool: "Bash", command: "tectonic artifacts/syllabus.tex" }).action,
    "ask",
  );
  assert.equal(
    (await broker.authorize({ tool: "Bash", command: "rm -rf /tmp/foo" })).action,
    "deny",
  );
  assert.equal(
    broker.evaluate({ tool: "Bash", command: "cat /etc/passwd" }).action,
    "ask",
  );
  assert.equal(
    broker.evaluate({ tool: "Bash", command: "ls; touch /tmp/outside" }).action,
    "ask",
  );
  assert.equal(
    broker.evaluate({ tool: "Bash", command: "python3 -c import_os" }).action,
    "ask",
  );
  assert.equal(
    broker.evaluate({ tool: "Bash", command: "rg course notes" }).action,
    "ask",
  );
  const escalated = await broker.authorize({ tool: "Bash", command: "npm run custom-script" });
  assert.equal(escalated.action, "allow");
  assert.equal(escalated.escalated, true);
  assert.equal(approvalPrompts.length, 1);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("single-source artifact policy prevents redundant Markdown syllabus copies", () => {
  const tmp = makeTempDir();
  const ws = provisionCourseWorkspace({
    courseId: "242",
    title: "Calculus II",
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
  });

  assert.throws(
    () =>
      registerArtifactSource(ws, {
        key: "syllabus",
        sourceRelativePath: "artifacts/syllabus.md",
        kind: "syllabus",
      }),
    /Single-source policy/,
  );

  const entry = registerArtifactSource(ws, {
    key: "syllabus",
    sourceRelativePath: "artifacts/syllabus.tex",
    compiledPdfPath: "artifacts/syllabus.pdf",
    canvasFileId: 42,
    kind: "syllabus",
  });
  assert.equal(entry.source, "artifacts/syllabus.tex");
  assert.equal(entry.canvasFileId, 42);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("two-tier Student -> Class -> Dean dreaming consolidates memory, enforces MEMORY.md cap, and commits git snapshots", async () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const phasesSeen = [];

  const orchestrator = new FacultyOrchestrator({
    facultyRoot,
    openlmsHome: tmp,
    autoDream: true,
    minJournalsForDream: 2,
    providerFactory: () =>
      new MockProviderAdapter({
        handler: async ({ phase, workspace }) => {
          phasesSeen.push(`${workspace.botId}:${phase}`);
          if (phase === "dream.student") {
            // Simulate a dream pass bloating MEMORY.md to verify automatic line-cap enforcement.
            const bloated = Array.from({ length: 200 }, (_, i) => `- line ${i + 1}`).join("\n");
            fs.writeFileSync(workspace.memoryPath, bloated, "utf8");
          }
          return { output: `handled ${phase}` };
        },
      }),
  });

  orchestrator.registerCourse({
    courseId: "242",
    courseCode: "MATH242",
    title: "Calculus II",
    studentIds: ["kevin"],
    deadlineAt: "2027-05-15T23:59:00Z",
    bufferDays: 28,
  });

  // First event: awake only (1 pending journal < threshold of 2).
  const first = await orchestrator.dispatchEvent({
    courseId: "242",
    studentId: "kevin",
    type: "quiz.completed",
    title: "Quiz 1",
    summary: "Missed sign on trig substitution Q3",
  });
  assert.equal(first.dreamResult, null);

  // Second event: hits threshold -> automatically runs Stage 1 (Student Dream) + Stage 2 (Class Dream).
  const second = await orchestrator.dispatchEvent({
    courseId: "242",
    studentId: "kevin",
    type: "submission.submitted",
    title: "Homework 1",
    summary: "Submitted PDF with strong work on improper integrals",
  });
  assert.ok(second.dreamResult);
  assert.equal(second.dreamResult.stage1[0].consolidatedJournals, 2);
  assert.equal(second.dreamResult.stage2.skipped, false);
  assert.equal(second.dreamResult.memoryCap.trimmed, true);
  assert.ok(second.dreamResult.memoryCap.lineCount <= MAX_MEMORY_LINES);

  // Stage 3: Dean cross-check dream across courses.
  const deanRes = await orchestrator.runDeanCrossCheck("kevin");
  assert.deepEqual(deanRes.courseIds, ["242"]);
  assert.ok(phasesSeen.includes("course-242:dream.student"));
  assert.ok(phasesSeen.includes("course-242:dream.class"));
  assert.ok(phasesSeen.includes("faculty-dean:dream.dean"));

  // Local git memory repo recorded commits for rollback/auditability.
  const log = execFileSync("git", ["log", "--oneline"], {
    cwd: facultyRoot,
    encoding: "utf8",
  }).trim();
  assert.ok(log.split("\n").length >= 2);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("separate course bots run concurrently while intra-course events serialize cleanly", async () => {
  const tmp = makeTempDir();
  const timeline = [];
  let activeCourses = 0;
  let maxConcurrentCourses = 0;

  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    autoDream: false,
    initGit: false,
    commitSnapshots: false,
    providerFactory: () =>
      new MockProviderAdapter({
        handler: async ({ botId, metadata }) => {
          activeCourses += 1;
          maxConcurrentCourses = Math.max(maxConcurrentCourses, activeCourses);
          timeline.push(`start:${botId}:${metadata.eventType}`);
          await new Promise((r) => setTimeout(r, 35));
          timeline.push(`end:${botId}:${metadata.eventType}`);
          activeCourses -= 1;
          return { output: "done" };
        },
      }),
  });

  orchestrator.registerCourse({ courseId: "101", title: "Linear Algebra", studentIds: ["kevin"] });
  orchestrator.registerCourse({ courseId: "202", title: "Operating Systems", studentIds: ["kevin"] });

  // Dispatch two events to course 101 and one to course 202 simultaneously.
  await Promise.all([
    orchestrator.dispatchEvent({ courseId: "101", studentId: "kevin", type: "quiz.completed" }),
    orchestrator.dispatchEvent({ courseId: "101", studentId: "kevin", type: "submission.submitted" }),
    orchestrator.dispatchEvent({ courseId: "202", studentId: "kevin", type: "course.created" }),
  ]);

  // Course 101 and Course 202 ran in parallel...
  assert.equal(maxConcurrentCourses, 2);
  // ...while Course 101's own two events never overlapped.
  assert.ok(
    timeline.indexOf("end:course-101:quiz.completed") <
      timeline.indexOf("start:course-101:submission.submitted"),
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("rolling 1-month buffer calculation clamps to final deadline and triggers replenishment accurately", () => {
  const now = new Date("2027-02-01T00:00:00Z");

  // Unauthored course needs initial 28-day buffer.
  const initial = evaluateBufferStatus({
    authoredThroughAt: null,
    deadlineAt: "2027-05-01T00:00:00Z",
    bufferDays: 28,
    now,
  });
  assert.equal(initial.needsAuthoring, true);
  assert.equal(initial.reason, "unauthored");
  assert.equal(initial.targetThroughAt, "2027-03-01T00:00:00.000Z");

  // Healthy buffer (>= 28 days authored ahead).
  const healthy = evaluateBufferStatus({
    authoredThroughAt: "2027-03-05T00:00:00Z",
    deadlineAt: "2027-05-01T00:00:00Z",
    bufferDays: 28,
    now,
  });
  assert.equal(healthy.needsAuthoring, false);
  assert.equal(healthy.reason, "buffer_healthy");

  // Approaching deadline: target clamps to final deadline instead of overshooting.
  const clamped = evaluateBufferStatus({
    authoredThroughAt: "2027-04-20T00:00:00Z",
    deadlineAt: "2027-05-01T00:00:00Z",
    bufferDays: 28,
    now: new Date("2027-04-15T00:00:00Z"),
  });
  assert.equal(clamped.needsAuthoring, true);
  assert.equal(clamped.targetThroughAt, "2027-05-01T00:00:00.000Z");
});

test("Claude and Codex share one instruction file and CLI reopening preserves course settings", async () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const ws = provisionCourseWorkspace({
    courseId: "242",
    courseCode: "MATH242",
    title: "Calculus II",
    facultyRoot,
    openlmsHome: tmp,
  });

  const guide = fs.readFileSync(path.join(ws.courseDir, "AGENTS.md"), "utf8");
  const claude = new ClaudeCodeProviderAdapter();
  const claudeRes = await claude.runTurn({
    botId: ws.botId,
    workspace: ws,
    policy: ws.policy,
    prompt: "Author Week 1 module",
  });
  assert.equal(claudeRes.placeholder, true);
  assert.equal(claudeRes.spec.cwd, ws.courseDir);
  assert.equal(claudeRes.spec.systemPrompt, guide);
  assert.equal(claudeRes.spec.mcpServer.env.OPENLMS_SCOPED_COURSE_ID, "242");

  const codex = new CodexAppServerProviderAdapter();
  const codexRes = await codex.runTurn({
    botId: ws.botId,
    workspace: ws,
    policy: ws.policy,
    prompt: "Author Week 1 module",
  });
  assert.equal(codexRes.placeholder, true);
  assert.equal(codexRes.spec.cwd, ws.courseDir);
  assert.equal(codexRes.spec.systemPrompt, guide);
  assert.deepEqual(codexRes.spec.mcpServer, claudeRes.spec.mcpServer);
  assert.equal(codexRes.sessionId, null);

  const migratedId = "306";
  const legacyCourse = provisionCourseWorkspace({ courseId: migratedId, title: "Legacy Physics", facultyRoot, openlmsHome: tmp });
  const legacyDir = path.join(legacyCourse.coursesRoot, "course-306-physics");
  fs.renameSync(legacyCourse.courseDir, legacyDir);
  fs.renameSync(legacyCourse.metaPath, path.join(legacyDir, ".workspace.json"));
  const migratedCourse = provisionCourseWorkspace({ courseId: migratedId, facultyRoot, openlmsHome: tmp });
  assert.equal(migratedCourse.courseDir, legacyDir);
  assert.equal(migratedCourse.title, "Legacy Physics");
  assert.ok(fs.existsSync(migratedCourse.metaPath));
  assert.ok(!fs.existsSync(path.join(legacyDir, ".workspace.json")));

  // Verify CLI dispatch preserves existing saved deadline, budget, provider, and source mounts.
  const studentBooks = path.join(tmp, "phys-books");
  fs.mkdirSync(studentBooks, { recursive: true });
  execFileSync(
    process.execPath,
    [
      CLI_BIN,
      "provision",
      "--root",
      facultyRoot,
      "--course-id",
      "305",
      "--code",
      "PHYS305",
      "--title",
      "Classical Mechanics",
      "--deadline",
      "2027-06-01T00:00:00Z",
      "--weekly-hours",
      "10",
      "--buffer-days",
      "21",
      "--source",
      studentBooks,
      "--provider",
      "codex-app-server",
    ],
    { encoding: "utf8" },
  );

  // Operational CLI dispatch omitting deadline/hours/source preserves saved workspace config.
  const cliOut = execFileSync(
    process.execPath,
    [
      CLI_BIN,
      "dispatch",
      "--root",
      facultyRoot,
      "--course-id",
      "305",
      "--event",
      "quiz.completed",
    ],
    { encoding: "utf8" },
  );
  const parsed = JSON.parse(cliOut);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.provider, "codex-app-server");
  assert.equal(parsed.placeholder, true);

  const reloaded = loadCourseWorkspace({ courseId: "305", facultyRoot, openlmsHome: tmp });
  const savedMetadata = fs.readFileSync(reloaded.metaPath, "utf8");
  execFileSync(process.execPath, [
    CLI_BIN, "check-sandbox", "--root", facultyRoot, "--course-id", "305", "--path", studentBooks,
  ]);
  assert.equal(fs.readFileSync(reloaded.metaPath, "utf8"), savedMetadata);
  assert.equal(reloaded.metadata.deadlineAt, "2027-06-01T00:00:00Z");
  assert.equal(reloaded.metadata.weeklyHours, 10);
  assert.equal(reloaded.metadata.bufferDays, 21);
  assert.equal(reloaded.mountedSources.length, 1);

  // Placeholder dreaming keeps journals pending instead of advancing watermarks prematurely.
  const placeholderOrch = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "placeholder-faculty"),
    openlmsHome: tmp,
    defaultProvider: "claude-code",
    autoDream: true,
    minJournalsForDream: 2,
    initGit: false,
    commitSnapshots: false,
  });
  const pBot = placeholderOrch.registerCourse({
    courseId: "777",
    title: "Real Analysis",
    studentIds: ["kevin"],
  });
  await placeholderOrch.dispatchEvent({ courseId: "777", studentId: "kevin", type: "quiz.completed" });
  const secondPlaceholder = await placeholderOrch.dispatchEvent({
    courseId: "777",
    studentId: "kevin",
    type: "submission.submitted",
  });
  assert.equal(secondPlaceholder.dreamResult.stage1[0].placeholder, true);
  assert.equal(secondPlaceholder.dreamResult.stage1[0].watermarkAdvanced, false);
  const stillPending = evaluateDreamTrigger(pBot.workspace, "kevin", { minPendingJournals: 2 });
  assert.equal(stillPending.pendingCount, 2);
  assert.equal(stillPending.due, true);

  pBot.provider = new MockProviderAdapter();
  const completed = await placeholderOrch.dispatchEvent({ courseId: "777", type: "dream.requested" });
  assert.equal(completed.dreamResult.stage1[0].consolidatedJournals, 2);
  assert.equal(evaluateDreamTrigger(pBot.workspace, "kevin").pendingCount, 0);
  appendStudentJournal(pBot.workspace, "kevin", { title: "Late import", timestamp: new Date(0) });
  assert.equal(evaluateDreamTrigger(pBot.workspace, "kevin").pendingCount, 1);

  // Verify enforceMemoryCap directly rejects writing outside sandbox.
  assert.throws(
    () => enforceMemoryCap(path.join(tmp, "outside.md"), ws.policy),
    SandboxViolationError,
  );

  // Append journal sanity check.
  const entry = appendStudentJournal(ws, "student-1", {
    eventType: "annotation.created",
    title: "Margin question on Page 4",
    summary: "Asked why substitution limits flip",
  });
  assert.ok(fs.existsSync(entry.filePath));

  fs.rmSync(tmp, { recursive: true, force: true });
});
