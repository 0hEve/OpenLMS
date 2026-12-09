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
  DEFAULT_SKILLS_ROOT,
  FacultyOrchestrator,
  MockProviderAdapter,
  PermissionBroker,
  SandboxViolationError,
  appendStudentJournal,
  assertPathAccess,
  enforceMemoryCap,
  evaluateBufferStatus,
  evaluateCourseDreamDue,
  evaluateDeanDreamDue,
  memoryStatus,
  evaluatePathAccess,
  listCourseWorkspaces,
  listDepartments,
  formatSkillsIndex,
  listFacultySkills,
  loadCourseWorkspace,
  normalizeWeeklyAvailability,
  provisionCourseWorkspace,
  provisionDepartment,
  registerArtifactSource,
  createProviderAdapter,
  DEFAULT_DREAM_HOUR,
  dreamSlot,
  lostFacts,
  memoryFacts,
} from "../src/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.resolve(__dirname, "../bin/openlms-faculty");

const makeTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "openlms-faculty-test-"));

test("provisions shared AGENTS.md course workspace with host-owned state, weekly availability, and read-only mounts", () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const studentNotes = path.join(tmp, "math242-materials");
  const libraryDir = path.join(tmp, "library");
  fs.mkdirSync(studentNotes, { recursive: true });
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.writeFileSync(path.join(studentNotes, "lecture1.txt"), "Integration by parts", "utf8");
  fs.writeFileSync(path.join(libraryDir, "ocw-1806.txt"), "MIT 18.06 outline", "utf8");

  const ws = provisionCourseWorkspace({
    courseId: "242",
    courseCode: "MATH 242",
    title: "Calculus and Analytic Geometry II",
    goal: "Master undergraduate single-variable integration and series",
    studentIds: ["kevin"],
    weeklyAvailability: { mon: 2, wed: 2, sat: 4 },
    projectedCompletionAt: "2027-06-15T00:00:00Z",
    bufferDays: 28,
    sourceFolders: [studentNotes],
    sourceUrls: ["https://ocw.mit.edu/courses/18-01sc-single-variable-calculus-fall-2010/"],
    libraryRoot: libraryDir,
    facultyRoot,
    openlmsHome: tmp,
  });

  // Shared AGENTS.md only; no CLAUDE.md or agent-editable provider settings inside workspace.
  for (const dir of [ws.courseDir, ws.deanDir]) {
    assert.ok(fs.existsSync(path.join(dir, "AGENTS.md")));
    assert.ok(!fs.existsSync(path.join(dir, "CLAUDE.md")));
    assert.ok(!fs.existsSync(path.join(dir, ".claude")));
    assert.ok(!fs.existsSync(path.join(dir, ".codex")));
  }

  // Weekly availability sums to 8 hrs/week; no hard deadline field exists.
  assert.equal(ws.metadata.weeklyHours, 8);
  assert.deepEqual(ws.metadata.weeklyAvailability, { mon: 2, wed: 2, sat: 4 });
  assert.equal(ws.metadata.projectedCompletionAt, "2027-06-15T00:00:00Z");
  assert.equal("deadlineAt" in ws.metadata, false);

  // A master MEMORY.md index over a memory/ tree the agent organizes, an event inbox, read-only mounts.
  for (const rel of ["MEMORY.md", "memory", "resource-map.md", "students/kevin/journal"]) {
    assert.ok(fs.existsSync(path.join(ws.courseDir, rel)), rel);
  }
  assert.ok(!fs.existsSync(path.join(ws.courseDir, "class-memory.md")));
  assert.ok(!fs.existsSync(path.join(ws.courseDir, "students/kevin/dreamed")));
  assert.match(fs.readFileSync(path.join(ws.courseDir, "AGENTS.md"), "utf8"), /`MEMORY\.md` is the master index[\s\S]*under 200 lines[\s\S]*`memory\/` holds the notes/);
  assert.ok(fs.existsSync(path.join(ws.deanDir, "MEMORY.md")));
  assert.ok(fs.existsSync(path.join(ws.deanDir, "memory")));
  assert.ok(fs.existsSync(path.join(ws.deanDir, "students", "kevin.md")));
  assert.equal(fs.readFileSync(path.join(ws.mountedSources[0].linkPath, "lecture1.txt"), "utf8"), "Integration by parts");
  assert.equal(evaluatePathAccess(ws.policy, path.join(libraryDir, "ocw-1806.txt"), "read").allowed, true);
  assert.equal(evaluatePathAccess(ws.policy, path.join(libraryDir, "ocw-1806.txt"), "write").allowed, false);

  // Host-owned state file is outside the course agent's sandbox; re-provisioning preserves mounts.
  const mountIno = fs.lstatSync(ws.mountedSources[0].linkPath).ino;
  const wsAgain = provisionCourseWorkspace({ courseId: "242", title: "Calc II", facultyRoot, openlmsHome: tmp });
  assert.equal(wsAgain.courseDir, ws.courseDir);
  assert.equal(evaluatePathAccess(wsAgain.policy, wsAgain.metaPath).allowed, false);
  assert.equal(fs.lstatSync(ws.mountedSources[0].linkPath).ino, mountIno);

  // Protected directories and missing source folders are rejected without touching existing mounts.
  const fakeTokensDir = path.join(tmp, "tokens");
  fs.mkdirSync(fakeTokensDir, { recursive: true });
  assert.throws(
    () => provisionCourseWorkspace({ courseId: "242", sourceFolders: [fakeTokensDir], facultyRoot, openlmsHome: tmp }),
    /Refusing to mount protected directory/,
  );
  assert.throws(
    () => provisionCourseWorkspace({ courseId: "242", sourceFolders: [path.join(tmp, "missing")], facultyRoot, openlmsHome: tmp }),
    /Source folder does not exist/,
  );
  assert.equal(fs.lstatSync(ws.mountedSources[0].linkPath).ino, mountIno);
  assert.equal(listCourseWorkspaces({ facultyRoot }).length, 1);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("enforces per-course folder sandboxing, cross-course isolation, and symlink escape protection", () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const sourceDir = path.join(tmp, "textbooks");
  const outsideSecret = path.join(tmp, "outside-secret");
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.mkdirSync(outsideSecret, { recursive: true });
  fs.writeFileSync(path.join(outsideSecret, "private.txt"), "secret", "utf8");
  fs.writeFileSync(path.join(tmp, "secrets.env"), "OPENLMS_KEY=nope", "utf8");

  const mathWs = provisionCourseWorkspace({ courseId: "242", title: "Calculus II", sourceFolders: [sourceDir], facultyRoot, openlmsHome: tmp });
  const csWs = provisionCourseWorkspace({ courseId: "441", title: "Machine Learning", facultyRoot, openlmsHome: tmp });

  assert.equal(evaluatePathAccess(mathWs.policy, path.join(mathWs.courseDir, "artifacts/paper1.tex"), "write").allowed, true);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(sourceDir, "stewart.pdf"), "read").allowed, true);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(sourceDir, "stewart.pdf"), "write").allowed, false);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(mathWs.deanDir, "MEMORY.md"), "read").allowed, true);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(mathWs.deanDir, "MEMORY.md"), "write").allowed, false);

  assert.equal(evaluatePathAccess(mathWs.policy, path.join(csWs.courseDir, "MEMORY.md"), "read").scope, "cross_course_denied");
  assert.throws(() => assertPathAccess(mathWs.policy, path.join(csWs.courseDir, "MEMORY.md"), "write"), SandboxViolationError);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(mathWs.courseDir, "..", path.basename(csWs.courseDir), "MEMORY.md"), "read").allowed, false);

  const escapeLink = path.join(mathWs.courseDir, "artifacts", "escape-link");
  fs.symlinkSync(outsideSecret, escapeLink, "dir");
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(escapeLink, "private.txt"), "read").allowed, false);
  assert.equal(evaluatePathAccess(mathWs.policy, path.join(tmp, "secrets.env"), "read").scope, "denied");

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("PermissionBroker scopes MCP tools to course_id and requires approval for shell execution", async () => {
  const tmp = makeTempDir();
  const ws = provisionCourseWorkspace({ courseId: "242", title: "Calculus II", facultyRoot: path.join(tmp, "faculty"), openlmsHome: tmp });
  const prompts = [];
  const broker = new PermissionBroker(ws.policy, {
    onApprovalRequest: async (req) => {
      prompts.push(req);
      return true;
    },
  });

  assert.equal((await broker.authorize({ tool: "mcp__openlms_faculty__create_module", args: { course_id: 242 } })).action, "allow");
  assert.equal((await broker.authorize({ tool: "mcp__openlms_faculty__create_module", args: { course_id: 999 } })).action, "deny");
  assert.equal((await broker.authorize({ tool: "Bash", command: "rm -rf /tmp/foo" })).action, "deny");

  for (const cmd of ["tectonic artifacts/syllabus.tex", "cat /etc/passwd", "ls; touch /tmp/outside", "python3 -c import_os"]) {
    assert.equal(broker.evaluate({ tool: "Bash", command: cmd }).action, "ask");
  }
  const escalated = await broker.authorize({ tool: "Bash", command: "tectonic artifacts/syllabus.tex" });
  assert.equal(escalated.action, "allow");
  assert.equal(escalated.escalated, true);
  assert.equal(prompts.length, 1);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("single-source artifact policy prevents redundant Markdown syllabus copies", () => {
  const tmp = makeTempDir();
  const ws = provisionCourseWorkspace({ courseId: "242", title: "Calculus II", facultyRoot: path.join(tmp, "faculty"), openlmsHome: tmp });

  assert.throws(
    () => registerArtifactSource(ws, { key: "syllabus", sourceRelativePath: "artifacts/syllabus.md", kind: "syllabus" }),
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

test("dreams consolidate course then Dean memory once a night, archive journals, and commit snapshots", async () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const turns = [];

  const orchestrator = new FacultyOrchestrator({
    facultyRoot,
    openlmsHome: tmp,
    providerFactory: () =>
      new MockProviderAdapter({
        handler: async ({ phase, workspace, prompt, metadata }) => {
          turns.push({ bot: workspace.botId, phase, prompt, metadata });
          if (phase === "dream" && workspace.courseId) {
            fs.mkdirSync(path.join(workspace.courseDir, "memory", "learner"), { recursive: true });
            fs.writeFileSync(path.join(workspace.courseDir, "memory", "learner", "gaps.md"), "---\nupdated: today\n---\n- Sign errors in integration by parts\n");
            fs.writeFileSync(workspace.memoryPath, "# Index\n- [Gaps](memory/learner/gaps.md)\n");
          }
          return { output: `handled ${phase}` };
        },
      }),
  });
  const bot = orchestrator.registerCourse({ courseId: "242", courseCode: "MATH242", title: "Calculus II", studentIds: ["kevin"], weeklyHours: 8 });
  const ws = bot.workspace;
  const root = orchestrator.facultyRootInfo;

  // Events only journal; no dream runs on the event path.
  await orchestrator.dispatchEvent({ courseId: "242", studentId: "kevin", type: "quiz.completed", title: "Quiz 1" });
  await orchestrator.dispatchEvent({ courseId: "242", studentId: "kevin", type: "submission.submitted", title: "HW 1" });
  assert.deepEqual(turns.map((t) => t.phase), ["awake", "awake"]);
  assert.doesNotMatch(turns[0].prompt, /dreamed/);

  // Nightly: the first check starts the clock; once the dream hour passes, changes make it due.
  const day0 = Date.now();
  const hourOf = (ms) => new Date(ms).getHours();
  assert.equal(evaluateCourseDreamDue(ws, { now: new Date(day0) }).reason, "clock_started");
  assert.equal(evaluateCourseDreamDue(ws, { now: new Date(day0) }).reason, "not_yet");
  const touched = new Date(day0 + 3600000);
  for (const f of fs.readdirSync(path.join(ws.courseDir, "students/kevin/journal"))) {
    fs.utimesSync(path.join(ws.courseDir, "students/kevin/journal", f), touched, touched);
  }
  // Dream at the hour the clock started: the next dream time is a day after that hour began.
  const nextNight = new Date(day0).setMinutes(0, 0, 0) + 24 * 3600000;
  assert.equal(evaluateCourseDreamDue(ws, { now: new Date(nextNight - 60000), hour: hourOf(day0) }).reason, "not_yet", "waits for the dream hour");
  const due = evaluateCourseDreamDue(ws, { now: new Date(nextNight + 1000), hour: hourOf(day0) });
  assert.equal(due.due, true);
  assert.equal(due.reason, "nightly");
  assert.equal(due.pendingCount, 2);

  const dream = await orchestrator.dispatchEvent({ courseId: "242", type: "dream.requested" });
  assert.equal(dream.dreamResult.consolidatedJournals, 2);
  const dreamTurn = turns.at(-1);
  assert.equal(dreamTurn.metadata.memory, true);
  assert.match(dreamTurn.prompt, /New event journals since the last dream[\s\S]*students\/kevin\/journal\/.+quiz-completed/);
  assert.match(dreamTurn.prompt, /`class-memory\.md` or `students\/\*\/dreamed\/` exist \(older layout\)/);
  assert.equal(evaluateCourseDreamDue(ws).pendingCount, 0, "journals are archived");
  assert.equal(fs.readdirSync(path.join(ws.courseDir, "students/kevin/journal/archive")).length, 2);
  const dreamt = Date.now();
  assert.equal(evaluateCourseDreamDue(ws, { now: new Date(dreamt + 60000), hour: hourOf(dreamt + 2 * 3600000) }).reason, "not_yet");
  const later = new Date(dreamt + 48 * 3600000);
  assert.equal(evaluateCourseDreamDue(ws, { now: later, hour: hourOf(dreamt) }).reason, "no_changes", "no dream without changes");
  assert.equal(evaluateCourseDreamDue(ws, { now: later, hour: hourOf(dreamt) }).reason, "not_yet", "a night without changes waits for the next night");

  // The Dean dream sees each course's index inline (it cannot open course folders).
  assert.equal(evaluateDeanDreamDue(root).reason, "clock_started");
  const deanRes = await orchestrator.runDeanDream();
  assert.deepEqual(deanRes.courseIds, ["242"]);
  const deanTurn = turns.at(-1);
  assert.equal(deanTurn.bot, "faculty-dean");
  assert.match(deanTurn.prompt, /### MATH242 \(`course-242`\)\n<course_memory>\n# Index\n- \[Gaps\]\(memory\/learner\/gaps\.md\)/);

  const log = execFileSync("git", ["log", "--oneline"], { cwd: facultyRoot, encoding: "utf8" });
  assert.match(log, /dream\(course-242\): consolidate memory/);
  assert.match(log, /dream\(dean\): consolidate memory across 1 course/);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the dream slot is the latest dream hour at or before now, local time", () => {
  assert.deepEqual(dreamSlot(new Date(2026, 11, 10, 2, 30), 3), new Date(2026, 11, 9, 3));
  assert.deepEqual(dreamSlot(new Date(2026, 11, 10, 3, 10), 3), new Date(2026, 11, 10, 3));
  assert.equal(DEFAULT_DREAM_HOUR, 3);
});

test("a dream cut short for live work puts memory back and is due again right away", async () => {
  const tmp = makeTempDir();
  let cut = true;
  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    initGit: false,
    commitSnapshots: false,
    defaultProvider: "runtime",
    providerFactory: (name) =>
      createProviderAdapter(name, {
        executor: async ({ phase, workspace }) => {
          if (phase !== "dream") return { status: "completed", output: "ok" };
          // Half-way through a rewrite when the learner's turn arrives.
          fs.writeFileSync(workspace.memoryPath, "# Index\n- [Gaps](memory/learner/gaps.md)\n");
          fs.mkdirSync(path.join(workspace.courseDir, "memory", "learner"), { recursive: true });
          fs.writeFileSync(path.join(workspace.courseDir, "memory", "learner", "half.md"), "half-written");
          return cut ? { status: "cancelled" } : { status: "completed", output: "done" };
        },
      }),
  });
  const ws = orchestrator.registerCourse({ courseId: "5", title: "Algebra", studentIds: ["kevin"] }).workspace;
  await orchestrator.dispatchEvent({ courseId: "5", studentId: "kevin", type: "quiz.completed", title: "Quiz" });
  const before = fs.readFileSync(ws.memoryPath, "utf8");

  const paused = await orchestrator.dispatchEvent({ courseId: "5", type: "dream.requested" });
  assert.equal(paused.dreamResult.paused, true);
  assert.equal(fs.readFileSync(ws.memoryPath, "utf8"), before, "MEMORY.md is back as it was");
  assert.equal(fs.existsSync(path.join(ws.courseDir, "memory", "learner", "half.md")), false, "half-written notes are gone");
  assert.equal(evaluateCourseDreamDue(ws).pendingCount, 1, "journals stay pending");
  const due = evaluateCourseDreamDue(ws);
  assert.equal(due.due, true);
  assert.equal(due.reason, "resume");

  cut = false;
  const done = await orchestrator.dispatchEvent({ courseId: "5", type: "dream.requested" });
  assert.equal(done.dreamResult.consolidatedJournals, 1);
  assert.equal(evaluateCourseDreamDue(ws).reason, "not_yet", "the finished dream clears the pause");

  // A failed dream (here a resumed one) lets tonight go instead of retrying all day.
  cut = true;
  assert.equal((await orchestrator.dispatchEvent({ courseId: "5", type: "dream.requested" })).dreamResult.paused, true);
  const failing = createProviderAdapter("runtime", { executor: async () => ({ status: "failed", error: "signed out" }) });
  await assert.rejects(orchestrator.dreamEngine.runCourseDream({ workspace: ws, provider: failing }), /signed out/);
  const state = JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8"));
  assert.equal(state.pausedAt, undefined);
  assert.ok(state.checkedAt);
  assert.equal(evaluateCourseDreamDue(ws).reason, "not_yet");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a fact check notes every figure in memory, ignoring addresses and bookkeeping", () => {
  const facts = memoryFacts(
    [
      "---",
      "updated: 2026-12-09",
      "---",
      "# Index 2026",
      "> Master index (<= 200 lines).",
      "- Quiz 4 (Gram-Schmidt): 5/10 on 2026-11-20, see [placement](memory/learner/placement-2026-12-08.md)",
      "- Prefers worked examples.",
      "- Source: `students/kevin/journal/2026-12-09.md`",
    ].join("\n"),
  );
  assert.deepEqual(facts.map((f) => f.figures), [["5/10", "2026-11-20"]]);
  assert.deepEqual(lostFacts(facts, "## Superseded\n- 2026-12-09: Gram-Schmidt 5/10 (2026-11-20), now 9/10"), []);
  assert.deepEqual(lostFacts(facts, "Gram-Schmidt 5/10")[0].missing, ["2026-11-20"]);
});

test("a dream that loses a fact gets one repair turn, and is undone if the fact is still lost", async () => {
  const tmp = makeTempDir();
  const prompts = [];
  let repairs = true;
  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    initGit: false,
    commitSnapshots: false,
    defaultProvider: "runtime",
    providerFactory: (name) =>
      createProviderAdapter(name, {
        executor: async ({ phase, spec, workspace }) => {
          if (phase !== "dream") return { status: "completed", output: "ok" };
          prompts.push(spec.prompt);
          const note = path.join(workspace.courseDir, "memory", "topics", "gram-schmidt.md");
          if (spec.prompt.startsWith("# Repair your memory")) {
            if (repairs) fs.appendFileSync(note, "- Quiz 4: 5/10 on 2026-11-20.\n");
            return { status: "completed", output: "restored" };
          }
          // The dream merges the notes but drops the quiz score.
          fs.mkdirSync(path.dirname(note), { recursive: true });
          fs.writeFileSync(note, "---\nupdated: today\n---\n- Gram-Schmidt: weak on projections.\n");
          fs.writeFileSync(workspace.memoryPath, "# Index\n- [Gram-Schmidt](memory/topics/gram-schmidt.md)\n");
          return { status: "completed", output: "merged" };
        },
      }),
  });
  const ws = orchestrator.registerCourse({ courseId: "6", title: "Linear Algebra", studentIds: ["kevin"] }).workspace;
  const before = "# Index\n- Gram-Schmidt: weak on projections.\n- Quiz 4 (Gram-Schmidt): 5/10 on 2026-11-20.\n";
  fs.writeFileSync(ws.memoryPath, before);
  await orchestrator.dispatchEvent({ courseId: "6", studentId: "kevin", type: "quiz.completed", title: "Quiz 5" });

  const repaired = await orchestrator.dispatchEvent({ courseId: "6", type: "dream.requested" });
  assert.match(prompts[0], /A check after the dream looks for every score, date and ID/);
  assert.match(prompts[1], /- Quiz 4 \(Gram-Schmidt\): 5\/10 on 2026-11-20\.\n {2}\(missing: 5\/10, 2026-11-20\)/);
  assert.equal(repaired.dreamResult.factCheck.repaired, true);
  assert.deepEqual(repaired.dreamResult.factCheck.lost, []);
  assert.equal(repaired.dreamResult.consolidatedJournals, 1);

  // The next dream drops the score again and the repair does not bring it back: the dream is undone.
  repairs = false;
  fs.writeFileSync(ws.memoryPath, before);
  fs.rmSync(path.join(ws.courseDir, "memory", "topics"), { recursive: true });
  await orchestrator.dispatchEvent({ courseId: "6", studentId: "kevin", type: "quiz.completed", title: "Quiz 6" });
  const undone = await orchestrator.dispatchEvent({ courseId: "6", type: "dream.requested" });
  assert.equal(undone.dreamResult.rejected, true);
  assert.deepEqual(undone.dreamResult.factCheck.lost[0].missing, ["5/10", "2026-11-20"]);
  assert.equal(fs.readFileSync(ws.memoryPath, "utf8"), before, "memory is back as it was");
  assert.equal(fs.existsSync(path.join(ws.courseDir, "memory", "topics")), false);
  assert.equal(evaluateCourseDreamDue(ws).pendingCount, 1, "the journal stays pending");
  assert.equal(evaluateCourseDreamDue(ws).reason, "not_yet", "tonight is let go");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a run that leaves MEMORY.md over 200 lines spills the rest losslessly, and the overflow makes a dream due", async () => {
  const tmp = makeTempDir();
  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    initGit: false,
    commitSnapshots: false,
    providerFactory: () =>
      new MockProviderAdapter({
        handler: async ({ workspace }) => {
          fs.writeFileSync(workspace.memoryPath, ["# Index", ...Array.from({ length: 499 }, (_, i) => `- fact ${i + 1}`)].join("\n"));
          return { output: "ok" };
        },
      }),
  });
  const ws = orchestrator.registerCourse({ courseId: "9", title: "Topology" }).workspace;
  assert.equal(evaluateCourseDreamDue(ws).reason, "clock_started");
  assert.equal(evaluateCourseDreamDue(ws).reason, "not_yet");

  await orchestrator.dispatchEvent({ courseId: "9", type: "student.message", summary: "Remember everything" });
  const status = memoryStatus(ws.memoryPath);
  assert.ok(status.lineCount <= 200 && status.byteLength <= 25 * 1024);
  const index = fs.readFileSync(ws.memoryPath, "utf8");
  const [file] = fs.readdirSync(path.join(ws.courseDir, "memory", "_overflow"));
  assert.match(index, new RegExp(`memory/_overflow/${file.replace(".", "\\.")}`), "the index points at the overflow");
  const overflow = fs.readFileSync(path.join(ws.courseDir, "memory", "_overflow", file), "utf8");
  for (let i = 1; i <= 499; i += 1) {
    const line = `- fact ${i}`;
    assert.equal([index, overflow].filter((t) => t.split("\n").includes(line)).length, 1, `${line} kept exactly once`);
  }
  // The overflow does not wait for the night.
  assert.equal(evaluateCourseDreamDue(ws).reason, "overflow");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("separate course bots run concurrently while intra-course events serialize cleanly", async () => {
  const tmp = makeTempDir();
  const timeline = [];
  let active = 0;
  let peak = 0;

  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    initGit: false,
    commitSnapshots: false,
    providerFactory: () =>
      new MockProviderAdapter({
        handler: async ({ botId, metadata }) => {
          active += 1;
          peak = Math.max(peak, active);
          timeline.push(`start:${botId}:${metadata.eventType}`);
          await new Promise((r) => setTimeout(r, 30));
          timeline.push(`end:${botId}:${metadata.eventType}`);
          active -= 1;
          return { output: "done" };
        },
      }),
  });

  orchestrator.registerCourse({ courseId: "101", title: "Linear Algebra", studentIds: ["kevin"] });
  orchestrator.registerCourse({ courseId: "202", title: "Operating Systems", studentIds: ["kevin"] });

  await Promise.all([
    orchestrator.dispatchEvent({ courseId: "101", studentId: "kevin", type: "quiz.completed" }),
    orchestrator.dispatchEvent({ courseId: "101", studentId: "kevin", type: "submission.submitted" }),
    orchestrator.dispatchEvent({ courseId: "202", studentId: "kevin", type: "course.created" }),
  ]);

  assert.equal(peak, 2);
  assert.ok(timeline.indexOf("end:course-101:quiz.completed") < timeline.indexOf("start:course-101:submission.submitted"));

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("runtime provider turns go through the host's executor and fail loudly", async () => {
  const tmp = makeTempDir();
  const specs = [];
  const orchestrator = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "faculty"),
    openlmsHome: tmp,
    defaultProvider: "runtime",
    initGit: false,
    commitSnapshots: false,
    providerFactory: (name) =>
      createProviderAdapter(name, {
        executor: async ({ spec }) => {
          specs.push(spec);
          return { status: "completed", output: "ok", sessionId: "s1" };
        },
      }),
  });
  const bot = orchestrator.registerCourse({ courseId: "7", title: "Probability" });
  assert.equal(bot.provider.name, "runtime");
  const result = await orchestrator.dispatchEvent({ courseId: "7", type: "quiz.completed", summary: "3/10" });
  assert.equal(result.run.placeholder, false);
  assert.match(specs[0].systemPrompt, /AI Professor for \*\*Probability\*\*/);
  assert.match(specs[0].prompt, /via `openlms` MCP/);
  await assert.rejects(
    createProviderAdapter("runtime", { executor: async () => ({ status: "failed", error: "signed out" }) }).runTurn({
      botId: "course-7",
      workspace: bot.workspace,
      policy: bot.workspace.policy,
      prompt: "x",
    }),
    /signed out/,
  );
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("rolling horizon keeps extending with no hard deadline cutoff and weekly availability sums cleanly", () => {
  const now = new Date("2027-02-01T00:00:00Z");

  const initial = evaluateBufferStatus({ authoredThroughAt: null, projectedCompletionAt: "2027-05-01T00:00:00Z", bufferDays: 28, now });
  assert.equal(initial.needsAuthoring, true);
  assert.equal(initial.reason, "unauthored");
  assert.equal(initial.targetThroughAt, "2027-03-01T00:00:00.000Z");

  const healthy = evaluateBufferStatus({ authoredThroughAt: "2027-03-05T00:00:00Z", bufferDays: 28, now });
  assert.equal(healthy.needsAuthoring, false);
  assert.equal(healthy.reason, "buffer_healthy");

  // Even past an earlier projected completion date, the rolling buffer keeps extending instead of cutting off.
  const extended = evaluateBufferStatus({
    authoredThroughAt: "2027-05-10T00:00:00Z",
    projectedCompletionAt: "2027-05-01T00:00:00Z",
    bufferDays: 28,
    now: new Date("2027-05-05T00:00:00Z"),
  });
  assert.equal(extended.needsAuthoring, true);
  assert.equal(extended.reason, "below_buffer_horizon");
  assert.equal(extended.targetThroughAt, "2027-06-02T00:00:00.000Z");

  // The buffer follows the learner, not the calendar: four weeks authored but all finished
  // in two days leaves nothing ahead, so the professor authors the next items now.
  const raced = evaluateBufferStatus({ authoredThroughAt: "2027-03-01T00:00:00Z", workAhead: { days: 0, items: 0 }, bufferDays: 28, now });
  assert.equal(raced.needsAuthoring, true);
  assert.equal(raced.reason, "below_buffer_horizon");
  assert.equal(raced.remainingBufferDays, 0);

  // Finishing one item of a full buffer drops it below target at once.
  const oneDone = evaluateBufferStatus({ authoredThroughAt: "2027-03-01T00:00:00Z", workAhead: { days: 25, items: 7 }, bufferDays: 28, now });
  assert.equal(oneDone.needsAuthoring, true);

  // A learner who has fallen behind still has the overdue work ahead: nothing new piles on.
  const behind = evaluateBufferStatus({ authoredThroughAt: "2027-01-20T00:00:00Z", workAhead: { days: 30, items: 9 }, bufferDays: 28, now });
  assert.equal(behind.needsAuthoring, false);
  assert.equal(behind.reason, "buffer_healthy");

  // A course the professor marked complete stops authoring, whatever is left.
  const done = evaluateBufferStatus({ authoredThroughAt: "2027-03-01T00:00:00Z", completedAt: "2027-02-01T00:00:00Z", workAhead: { days: 0, items: 0 }, now });
  assert.equal(done.needsAuthoring, false);
  assert.equal(done.reason, "course_complete");

  const avail = normalizeWeeklyAvailability({ Monday: 1.5, wed: 2, sun: 3.5 });
  assert.equal(avail.weeklyHours, 7);
  assert.deepEqual(avail.weeklyAvailability, { mon: 1.5, wed: 2, sun: 3.5 });
});

test("Claude and Codex share AGENTS.md, CLI preserves availability/mounts, and placeholder dreaming leaves journals pending", async () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");
  const ws = provisionCourseWorkspace({ courseId: "242", courseCode: "MATH242", title: "Calculus II", facultyRoot, openlmsHome: tmp });
  const guide = fs.readFileSync(path.join(ws.courseDir, "AGENTS.md"), "utf8");

  const claudeRes = await new ClaudeCodeProviderAdapter().runTurn({ botId: ws.botId, workspace: ws, policy: ws.policy, prompt: "Author Week 1" });
  const codexRes = await new CodexAppServerProviderAdapter().runTurn({ botId: ws.botId, workspace: ws, policy: ws.policy, prompt: "Author Week 1" });
  assert.equal(claudeRes.placeholder, true);
  assert.equal(codexRes.placeholder, true);
  assert.equal(claudeRes.spec.systemPrompt, guide);
  assert.equal(codexRes.spec.systemPrompt, guide);
  assert.deepEqual(codexRes.spec.mcpServer, claudeRes.spec.mcpServer);
  assert.equal(claudeRes.spec.mcpServer.env.OPENLMS_SCOPED_COURSE_ID, "242");

  // CLI provision + dispatch + check-sandbox preserves weekly availability, mounts, and provider.
  const studentBooks = path.join(tmp, "phys-books");
  fs.mkdirSync(studentBooks, { recursive: true });
  execFileSync(process.execPath, [
    CLI_BIN, "provision", "--root", facultyRoot, "--course-id", "305", "--code", "PHYS305", "--title", "Classical Mechanics",
    "--availability", "mon=2,thu=3,sat=5", "--buffer-days", "21", "--source", studentBooks, "--provider", "codex-app-server",
  ]);
  const parsed = JSON.parse(execFileSync(process.execPath, [
    CLI_BIN, "dispatch", "--root", facultyRoot, "--course-id", "305", "--event", "quiz.completed",
  ], { encoding: "utf8" }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.provider, "codex-app-server");

  const reloaded = loadCourseWorkspace({ courseId: "305", facultyRoot, openlmsHome: tmp });
  const saved = fs.readFileSync(reloaded.metaPath, "utf8");
  execFileSync(process.execPath, [CLI_BIN, "check-sandbox", "--root", facultyRoot, "--course-id", "305", "--path", studentBooks]);
  assert.equal(fs.readFileSync(reloaded.metaPath, "utf8"), saved);
  assert.equal(reloaded.metadata.weeklyHours, 10);
  assert.deepEqual(reloaded.metadata.weeklyAvailability, { mon: 2, thu: 3, sat: 5 });
  assert.equal(reloaded.metadata.bufferDays, 21);
  assert.equal(reloaded.mountedSources.length, 1);

  // A placeholder dream (no executor) read nothing, so journals stay pending.
  const orch = new FacultyOrchestrator({
    facultyRoot: path.join(tmp, "placeholder-faculty"),
    openlmsHome: tmp,
    initGit: false,
    commitSnapshots: false,
  });
  const pBot = orch.registerCourse({ courseId: "777", title: "Real Analysis", studentIds: ["kevin"] });
  await orch.dispatchEvent({ courseId: "777", studentId: "kevin", type: "quiz.completed" });
  const placeholder = await orch.dispatchEvent({ courseId: "777", type: "dream.requested" });
  assert.equal(placeholder.dreamResult.placeholder, true);
  assert.equal(evaluateCourseDreamDue(pBot.workspace).pendingCount, 1);
  pBot.provider = new MockProviderAdapter();
  const completed = await orch.dispatchEvent({ courseId: "777", type: "dream.requested" });
  assert.equal(completed.dreamResult.consolidatedJournals, 1);
  assert.equal(evaluateCourseDreamDue(pBot.workspace).pendingCount, 0);
  appendStudentJournal(pBot.workspace, "kevin", { title: "Late import", timestamp: new Date(0) });
  assert.equal(evaluateCourseDreamDue(pBot.workspace).pendingCount, 1, "a late-imported journal is still new");

  assert.throws(() => enforceMemoryCap(path.join(tmp, "outside.md"), ws.policy), SandboxViolationError);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("provisions departments, parses bundled faculty skills frontmatter, and skips non-course state files", () => {
  const tmp = makeTempDir();
  const facultyRoot = path.join(tmp, "faculty");

  const ws = provisionCourseWorkspace({
    courseId: "401",
    courseCode: "CS 401",
    title: "Distributed Systems",
    department: "Department of Computer Science",
    goalId: "systems",
    syllabusHours: 55,
    facultyRoot,
    openlmsHome: tmp,
    initGit: false,
  });
  assert.deepEqual(ws.metadata.department, { slug: "computer-science", name: "Computer Science" });
  assert.equal(ws.metadata.syllabusHours, 55);

  const depts = listDepartments({ facultyRoot });
  assert.equal(depts.length, 1);
  assert.equal(depts[0].slug, "computer-science");
  assert.equal(depts[0].name, "Computer Science");
  assert.ok(fs.existsSync(depts[0].contextPath));

  // Extra non-course JSON in state/ does not break listCourseWorkspaces.
  fs.writeFileSync(path.join(facultyRoot, "state", "other.json"), JSON.stringify({ note: "not a course" }));
  const listed = listCourseWorkspaces({ facultyRoot });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].courseId, "401");

  // Bundled skills index parses frontmatter and filters by audience.
  const deanSkills = listFacultySkills({ skillsRoot: DEFAULT_SKILLS_ROOT, audience: "dean" });
  const courseSkills = listFacultySkills({ skillsRoot: DEFAULT_SKILLS_ROOT, audience: "course" });
  assert.ok(deanSkills.some((s) => s.name === "check-in"));
  assert.ok(deanSkills.some((s) => s.name === "course-kickoff"));
  assert.equal(deanSkills.some((s) => s.name === "rolling-horizon"), false);
  assert.ok(courseSkills.some((s) => s.name === "syllabus-drafting"));
  assert.ok(courseSkills.some((s) => s.name === "rolling-horizon"));
  assert.equal(courseSkills.some((s) => s.name === "intake-and-placement"), false);

  // A quality-bar playbook marked `inline: true` goes into the prompt whole; procedures stay indexed by path.
  const standard = courseSkills.find((s) => s.name === "course-design-standard");
  assert.equal(standard.inline, true);
  assert.doesNotMatch(standard.body, /^---/);
  const coursePrompt = formatSkillsIndex(courseSkills);
  assert.match(coursePrompt, /# Course Design Standard/);
  assert.match(coursePrompt, /Self-review before you publish/);
  assert.doesNotMatch(coursePrompt, /\*\*course-design-standard\*\*/);
  assert.match(coursePrompt, /\*\*rolling-horizon\*\*: .*rolling-horizon\.md/);
  const consultPrompt = formatSkillsIndex(courseSkills, { inline: false });
  assert.doesNotMatch(consultPrompt, /# Course Design Standard/);
  assert.match(consultPrompt, /\*\*course-design-standard\*\*: .*course-design-standard\.md/);
  assert.equal(deanSkills.some((s) => s.inline), false);

  provisionDepartment(facultyRoot, "Physics");
  assert.equal(listDepartments({ facultyRoot }).length, 2);

  fs.rmSync(tmp, { recursive: true, force: true });
});
