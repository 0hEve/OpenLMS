// Course events wake the faculty/ course bot, whose turns run as ordinary
// course-professor runs: scoped MCP, course sandbox, saved session. Memory upkeep
// (nightly dreams, sooner after the cap spills) runs on the dreaming model, fresh,
// and gives way to live work.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { loadCourseWorkspace, updateCourseMetadata } from "../../faculty/src/index.mjs";
import { createMemoryKeeper } from "../src/faculty/memory-keeper.mjs";
import { checkSlot } from "../src/faculty/missed-work.mjs";
import { RunRegistry } from "../src/runs.mjs";
import { createAgentServer } from "../src/server.mjs";
import { SettingsStore } from "../src/settings-store.mjs";

const TOKEN = "a".repeat(64);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-professors-")));
const openlmsHome = path.join(dir, "home");
const agentsHome = path.join(openlmsHome, "agents");
const config = {
  openlmsHome,
  agentsHome,
  facultyRoot: path.join(openlmsHome, "faculty"),
  settingsFile: path.join(agentsHome, "settings.json"),
  assignmentsFile: path.join(agentsHome, "assignments.jsonl"),
  runsDir: path.join(agentsHome, "runs"),
  tokenFile: path.join(openlmsHome, "tokens", "agents.token"),
  host: "127.0.0.1",
  port: 0,
  webUrl: "http://127.0.0.1:3939",
  mcpEntrypoint: "/tmp/openlms-mcp",
  nodeBinary: process.execPath,
};
const materials = path.join(dir, "Studies", "MATH242");
fs.mkdirSync(materials, { recursive: true });

const calls = [];
// Each predicate fails the first turn it matches; every other turn completes.
const failures = [];
// A turn whose prompt says BLOCK waits here, like a long assignment from the Dean.
const blocker = {};
const resetBlocker = () => {
  blocker.promise = new Promise((resolve) => {
    blocker.release = resolve;
  });
};
resetBlocker();
// While `hold` is set, a dream half-rewrites MEMORY.md and then waits until it is interrupted.
const dreamGate = { hold: false, interrupt: null };
// Runs inside a turn, like the professor's own tool calls.
let onTurn = null;
const provider = (id) => ({
  id,
  label: id,
  harness: "fake",
  async status() {
    return { installed: true, auth: { status: "signed_in" } };
  },
  async listModels() {
    return [
      { id: `${id}-model`, displayName: "Model", efforts: ["medium"], defaultEffort: "medium", isDefault: true },
      // Listed but not enabled for the faculty: it may still dream.
      { id: `${id}-dreamer`, displayName: "Dreamer", efforts: ["low", "medium", "high"], defaultEffort: "high", isDefault: false },
    ];
  },
  async runTurn(run, opts) {
    const hit = failures.findIndex((matches) => matches(run, opts));
    if (hit >= 0) failures.splice(hit, 1);
    calls.push({ lane: run.lane, label: run.label, provider: run.provider, ...opts });
    if (onTurn) await onTurn(run, opts);
    if (opts.prompt.includes("BLOCK")) await blocker.promise;
    if (opts.prompt.includes("ABORT_ON_SHUTDOWN")) return { status: "cancelled" };
    if (run.label === "Dreaming" && dreamGate.hold) {
      fs.writeFileSync(path.join(opts.policy.workspace, "MEMORY.md"), "# half-rewritten by a dream\n");
      await new Promise((resolve) => {
        dreamGate.interrupt = resolve;
      });
      return { status: "cancelled" };
    }
    if (hit >= 0) {
      // A turn that edited files before failing (Codex reports edits this way).
      if (opts.prompt.includes("EDITS")) run.emit({ type: "files.changed", files: ["artifacts/unit2.tex"] });
      if (opts.prompt.includes("OUT OF USAGE")) {
        run.emit({ type: "tool.started", tool: "mcp:openlms/grade_submission" });
        return { status: "failed", error: "You've hit your limit", usageLimit: { resetsAt: Math.floor(Date.now() / 1000) + 3600 } };
      }
      return { status: "failed", error: "could not resume" };
    }
    run.emit({ type: "session", sessionId: `sess-${calls.length}` });
    run.emit({ type: "message", text: `done ${calls.length}` });
    return { status: "completed" };
  },
  async interrupt(run) {
    if (run.label === "Dreaming") dreamGate.interrupt?.();
  },
});

// Canvas as the AI professor sees course 242: the learner's submissions and enrollment.
const canvasState = { submissions: [], lastActivityAt: null, down: false };
const canvas = {
  async paginate(apiPath) {
    if (canvasState.down) throw new Error("connect ECONNREFUSED 127.0.0.1:3939");
    if (apiPath === "/courses/242/students/submissions") return canvasState.submissions;
    if (apiPath === "/courses/242/enrollments") return [{ user_id: 2, last_activity_at: canvasState.lastActivityAt }];
    throw new Error(`unexpected Canvas call ${apiPath}`);
  },
};

let server;
let runs;
let base;
const api = async (pathname, { method = "GET", body, token = TOKEN } = {}) => {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
};

async function until(check, label) {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}
const idle = () => until(() => runs.list().every((r) => ["completed", "failed", "cancelled"].includes(r.status)), "runs to finish");
const event = async (type, summary) => {
  const before = calls.length;
  const res = await api("/faculty/courses/242/events", { method: "POST", body: { type, summary } });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await until(() => calls.slice(before).some((c) => c.label === `awake ${type}` && c.prompt.includes(summary)), `the ${type} turn`);
  await idle();
  return calls.slice(before);
};
const sessions = () => loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }).metadata.sessions || {};

before(async () => {
  runs = new RunRegistry({ runsDir: config.runsDir });
  server = createAgentServer({
    config,
    token: TOKEN,
    providers: { anthropic: provider("anthropic"), openai: provider("openai") },
    settings: new SettingsStore(config.settingsFile),
    runs,
    // Tests dream right after a turn; the app waits for the agent to be quiet first.
    memoryOptions: { quietMs: 0 },
    canvas,
    // Failed events come back from the inbox quickly here.
    professorOptions: { retryBaseMs: 20 },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // What the Dean's faculty_open_course does (without a kickoff).
  const opened = await api("/faculty/courses", {
    method: "POST",
    body: { course_id: 242, code: "MATH242", title: "Calculus II", department: "Mathematics", goal: "Pass the final", weekly_availability: { mon: 2, sat: 4 }, materials: [materials] },
  });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
});

after(async () => {
  server.professors.stop();
  blocker.release();
  await idle();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("a course event wakes the professor in its scoped course run", async () => {
  const [turn] = await event("quiz.completed", "Scored 4/10 on integration by parts");
  assert.equal(turn.lane, "course-242:events", "beside the course lane, which the event holds");
  assert.equal(turn.mcpServer.env.OPENLMS_MCP_ROLE, "course");
  assert.equal(turn.mcpServer.env.OPENLMS_SCOPED_COURSE_ID, "242");
  assert.equal(turn.policy.workspace, path.join(config.facultyRoot, "courses", "course-242"));
  assert.deepEqual([...turn.policy.readRoots], [materials]);
  assert.match(turn.prompt, /# Course Event: `quiz\.completed`/);
  assert.match(turn.prompt, /Scored 4\/10/);
  assert.match(turn.prompt, /6 hrs\/week \(mon 2h, sat 4h\)/);
  assert.match(turn.prompt, /Rolling buffer:\*\* unauthored/);
  assert.match(turn.prompt, /question-level misses via `openlms` MCP/);
  assert.match(turn.systemPrompt, /AI Professor for \*\*MATH242 — Calculus II\*\*/, "the course AGENTS.md");
  assert.match(turn.systemPrompt, /Canvas course_id: 242/, "and the network's course instructions");
  assert.equal(turn.sessionId, null);
  assert.equal(sessions().anthropic, `sess-${calls.indexOf(turn) + 1}`, "the session is saved for the next turn");
});

const backdate = (dir, days = 2) => {
  const file = path.join(dir, ".dream-state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  const then = new Date(Date.now() - days * 86_400_000).toISOString();
  if (state.lastDreamAt) state.lastDreamAt = then;
  else state.since = then;
  fs.writeFileSync(file, JSON.stringify(state));
  // Memory written since then counts as a change worth dreaming over.
};

test("each turn reads saved state fresh, and a finished module only journals", async () => {
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  const ahead = new Date(Date.now() + 40 * 86_400_000).toISOString();
  updateCourseMetadata(ws, { authoredThroughAt: ahead, weeklyAvailability: { sun: 3 }, weeklyHours: 3 });
  const saved = sessions().anthropic;
  const turns = await event("module.completed", "Finished Week 1");
  const [turn] = turns;
  assert.match(turn.prompt, /Rolling buffer:\*\* buffer_healthy/);
  assert.match(turn.prompt, /3 hrs\/week \(sun 3h\)/);
  assert.match(turn.prompt, /grep `memory\/`/);
  assert.equal(turn.sessionId, saved, "resumes the saved session");
  assert.deepEqual(turns.map((t) => t.label), ["awake module.completed"], "dreams wait for the nightly check");
  assert.ok(fs.readdirSync(path.join(ws.courseDir, "students", "student-1", "journal")).some((f) => f.endsWith(".md")));
});

test("the buffer follows the learner's unfinished work, not the calendar, until the course is complete", async () => {
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  updateCourseMetadata(ws, { authoredThroughAt: new Date(Date.now() + 40 * 86_400_000).toISOString() });
  const submit = async (summary, workAhead) => {
    const before = calls.length;
    const res = await api("/faculty/courses/242/events", { method: "POST", body: { type: "submission.submitted", summary, work_ahead: workAhead } });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    await until(() => calls.slice(before).some((c) => c.prompt.includes(summary)), "the submission turn");
    await idle();
    return calls.slice(before).find((c) => c.prompt.includes(summary));
  };

  // 40 days authored, but the learner finished almost all of it: author the next item now.
  const fast = await submit("Handed in PS4 early", { days: 3.5, items: 1 });
  assert.match(fast.prompt, /Rolling buffer:\*\* below_buffer_horizon \(3\.5d of unfinished work in 1 item\(s\) ahead of the learner; target 28d\)/);
  assert.match(fast.prompt, /Grade against your rubric[\s\S]*Lay out the next item\(s\) in your build plan/);

  const full = await submit("Handed in PS5", { days: 30, items: 8 });
  assert.match(full.prompt, /Rolling buffer:\*\* buffer_healthy \(30d of unfinished work/);
  assert.doesNotMatch(full.prompt, /Lay out the next item/);

  updateCourseMetadata(loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }), { completedAt: new Date().toISOString() });
  const finished = await submit("Handed in the last problem set", { days: 0, items: 0 });
  assert.match(finished.prompt, /Rolling buffer:\*\* course_complete/);
  assert.match(finished.prompt, /author no new material/);
  updateCourseMetadata(loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }), { completedAt: null });
});

test("the nightly dream runs on the dreaming model in a fresh session: courses first, then the Dean", async () => {
  const saved = await api("/settings", { method: "PATCH", body: { dreaming: { provider: "openai", model: "openai-dreamer", effort: "medium" } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.dreaming, { provider: "openai", model: "openai-dreamer", effort: "medium", hour: 3 });
  assert.equal(saved.body.selection.provider, "anthropic", "the faculty keeps its own model");

  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  const deanDir = path.join(config.facultyRoot, "dean");
  // The first check only starts each clock.
  assert.deepEqual(await server.memoryKeeper.tick(), []);
  assert.deepEqual(await server.memoryKeeper.tick(), [], "waits for the dream hour");
  backdate(ws.courseDir);
  backdate(deanDir);
  fs.appendFileSync(path.join(deanDir, "MEMORY.md"), "\n- Prefers worked examples.\n");
  const courseSession = sessions().anthropic;
  const start = calls.length;

  const results = await server.memoryKeeper.tick();
  assert.deepEqual(results.map((r) => r.target), ["course-242", "dean"]);
  const [course, dean] = calls.slice(start);
  for (const turn of [course, dean]) {
    assert.equal(turn.label, "Dreaming");
    assert.equal(turn.provider, "openai");
    assert.equal(turn.model, "openai-dreamer", "a listed model that is not enabled for the faculty");
    assert.equal(turn.effort, "medium");
    assert.equal(turn.sessionId, null, "a fresh session");
  }
  assert.equal(course.lane, "course-242:events");
  assert.equal(course.mcpServer.env.OPENLMS_SCOPED_COURSE_ID, "242");
  assert.match(course.prompt, /# Dream: MATH242/);
  assert.match(course.prompt, /students\/student-1\/journal\/.+\.md/, "lists the new journals");
  assert.equal(dean.lane, "office-hours:events");
  assert.equal(dean.policy.workspace, deanDir);
  assert.match(dean.prompt, /### MATH242 \(`course-242`\)\n<course_memory>\n# MATH242 — Calculus II — Working Memory/, "course indexes come inline");
  assert.equal(sessions().anthropic, courseSession, "the course's saved session is untouched");

  const journalDir = path.join(ws.courseDir, "students", "student-1", "journal");
  assert.deepEqual(fs.readdirSync(journalDir).filter((f) => f.endsWith(".md")), [], "dreamed journals are archived");
  assert.ok(fs.readdirSync(path.join(journalDir, "archive")).length >= 2);
  assert.ok(JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8")).lastDreamAt);
  assert.deepEqual(await server.memoryKeeper.tick(), [], "dreamed tonight");
  await api("/settings", { method: "PATCH", body: { dreaming: { provider: "anthropic", model: "anthropic-dreamer", effort: "medium" } } });
});

test("a run that leaves MEMORY.md over the cap spills the rest, and the next quiet check dreams it back in", async () => {
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  const long = Array.from({ length: 420 }, (_, i) => `- fact ${i + 1}`).join("\n");
  fs.writeFileSync(ws.memoryPath, `# Index\n${long}\n`);
  await event("student.message", "Remember everything");

  // Nothing is lost: the tail moved into memory/_overflow/ and the index points at it.
  const index = fs.readFileSync(ws.memoryPath, "utf8");
  assert.ok(index.split("\n").length <= 200);
  const [overflow] = fs.readdirSync(path.join(ws.courseDir, "memory", "_overflow"));
  assert.match(index, new RegExp(`memory/_overflow/${overflow.replace(".", "\\.")}`));
  const moved = fs.readFileSync(path.join(ws.courseDir, "memory", "_overflow", overflow), "utf8");
  for (let i = 1; i <= 420; i += 1) {
    assert.ok(index.includes(`- fact ${i}\n`) !== moved.includes(`- fact ${i}\n`), `fact ${i} is in exactly one place`);
  }
  // The overflow does not wait for the night.
  const start = calls.length;
  const [result] = await server.memoryKeeper.tick();
  assert.equal(result.target, "course-242");
  const dream = calls.slice(start).find((c) => c.label === "Dreaming");
  assert.equal(dream.model, "anthropic-dreamer");
  assert.match(dream.prompt, /Fold `memory\/_overflow\/` back into notes/);
});

test("live work pauses a dream: memory is put back, the turn runs, and the dream resumes once quiet", async () => {
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  backdate(ws.courseDir);
  fs.writeFileSync(ws.memoryPath, "# Index\n- Integration by parts: sign errors.\n");
  const kept = fs.readFileSync(ws.memoryPath, "utf8");
  dreamGate.hold = true;
  const start = calls.length;
  const tick = server.memoryKeeper.tick();
  await until(() => calls.slice(start).some((c) => c.label === "Dreaming"), "the dream");
  assert.match(fs.readFileSync(ws.memoryPath, "utf8"), /half-rewritten/);

  // The learner finishes a quiz mid-dream: the dream stops and the turn reads the memory as it was.
  const [turn] = await event("quiz.completed", "Scored 9/10 on substitution");
  assert.equal(turn.label, "awake quiz.completed");
  assert.match(turn.prompt, /Integration by parts: sign errors/);
  assert.doesNotMatch(turn.prompt, /half-rewritten/);
  const [paused] = await tick;
  assert.equal(paused.result.dreamResult.paused, true);
  assert.ok(JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8")).pausedAt);
  assert.ok(fs.readFileSync(ws.memoryPath, "utf8").startsWith(kept.trim()), "the turn wrote on top of the old memory");

  // Quiet again: the next check dreams from the memory as it is now.
  dreamGate.hold = false;
  const resumed = await server.memoryKeeper.tick();
  assert.equal(resumed[0].target, "course-242");
  assert.equal(resumed[0].result.dreamResult.consolidatedJournals >= 1, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8")).pausedAt, undefined);
});

test("a Dean side thread waits for a paused Dean dream to put memory back", async () => {
  const deanDir = path.join(config.facultyRoot, "dean");
  backdate(deanDir);
  fs.appendFileSync(path.join(deanDir, "MEMORY.md"), "\n- Studies late on Saturdays.\n");
  dreamGate.hold = true;
  const start = calls.length;
  const tick = server.memoryKeeper.tick();
  await until(() => calls.slice(start).some((c) => c.label === "Dreaming" && c.lane === "office-hours:events"), "the Dean dream");
  const res = await api("/runs", {
    method: "POST",
    body: { agent: { kind: "dean", mode: "work" }, prompt: "Side thread question", lane: "office-hours:th_0123456789ab" },
  });
  assert.equal(res.status, 202, JSON.stringify(res.body));
  const [paused] = await tick;
  assert.equal(paused.target, "dean");
  assert.equal(paused.result.paused, true);
  await idle();
  const side = runs.get(res.body.id);
  const dream = runs.list().findLast((r) => r.lane === "office-hours:events" && r.memory);
  assert.equal(dream.status, "cancelled");
  assert.ok(side.startedAt >= dream.finishedAt, "the side thread started after the dream stopped");
  assert.match(fs.readFileSync(path.join(deanDir, "MEMORY.md"), "utf8"), /Studies late on Saturdays/);
  assert.doesNotMatch(fs.readFileSync(path.join(deanDir, "MEMORY.md"), "utf8"), /half-rewritten/);
  dreamGate.hold = false;
});

test("an agent dreams only after ten quiet minutes, at the hour set in Settings", async () => {
  const bad = await api("/settings", { method: "PATCH", body: { dreaming: { hour: 25 } } });
  assert.equal(bad.status, 422);
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  backdate(ws.courseDir);
  fs.appendFileSync(ws.memoryPath, "- Prefers short sessions.\n");
  const t0 = Date.now();
  let clock = t0;
  const asked = [];
  const keeper = createMemoryKeeper({
    config,
    runs: { list: () => [{ lane: "course-242", finishedAt: new Date(t0).toISOString(), memory: false }] },
    professors: {
      listCourses: () => [{ courseId: "242" }],
      load: () => ws,
      dream: async (target) => {
        asked.push(target.kind);
        return {};
      },
    },
    dreamHour: () => new Date(t0 + 60_000).getHours(),
    now: () => new Date(clock),
  });
  clock = t0 + 5 * 60_000;
  await keeper.tick();
  assert.deepEqual(asked.filter((kind) => kind === "course"), [], "the learner just finished a turn");
  clock = t0 + 11 * 60_000;
  await keeper.tick();
  assert.deepEqual(asked.filter((kind) => kind === "course"), ["course"]);
});

test("the missed-work check runs an hour before the dream hour, catching up a missed night", () => {
  const at = (day, h, m = 0) => new Date(2026, 11, day, h, m);
  assert.deepEqual(checkSlot(at(9, 1, 59), 3), at(8, 2), "before tonight's check: last night's");
  assert.deepEqual(checkSlot(at(9, 2), 3), at(9, 2));
  assert.deepEqual(checkSlot(at(9, 23, 30), 0), at(9, 23), "a midnight dream checks at 23:00");
});

test("missed work wakes the professor once, at the nightly check, and only for newly missed work", async () => {
  const missing = (id, name, excused = false) => ({ assignment_id: id, missing: !excused, excused, assignment: { name, due_at: `2026-12-0${id}T23:59:00Z` } });
  const checkedAt = () => loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }).metadata.missedWork?.checkedAt;
  const backdate = () => {
    const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
    updateCourseMetadata(ws, { missedWork: { ...ws.metadata.missedWork, checkedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() } });
  };
  const turns = () => calls.filter((c) => c.label === "awake assignments.missed");

  // Nothing missed: no one is woken. Excused or handed-in work never counts.
  canvasState.submissions = [{ assignment_id: 1, missing: false, assignment: { name: "PS1" } }, missing(2, "PS2", true)];
  assert.deepEqual(await server.missedWork.tick(), []);
  assert.ok(checkedAt(), "tonight's check is done");
  canvasState.submissions = [missing(3, "PS3")];
  assert.deepEqual(await server.missedWork.tick(), [], "the next check waits for the next night");

  // Canvas down: the course stays due and the next check retries.
  backdate();
  canvasState.down = true;
  const before = checkedAt();
  assert.deepEqual(await server.missedWork.tick(), []);
  assert.equal(checkedAt(), before);
  canvasState.down = false;

  canvasState.lastActivityAt = new Date(Date.now() - 9 * 86_400_000).toISOString();
  assert.deepEqual(await server.missedWork.tick(), [{ courseId: "242", missed: [3] }]);
  await until(() => turns().length === 1, "the missed-work turn");
  await idle();
  const [turn] = turns();
  assert.match(turn.prompt, /# Course Event: `assignments\.missed`/);
  assert.match(turn.prompt, /Missed \\"PS3\\": the due date passed with nothing handed in\./);
  assert.match(turn.prompt, /"days_since_activity": 9/);
  assert.match(turn.prompt, /`bulk_update_dates`[\s\S]*one short, warm course announcement[\s\S]*Author no new material/);
  assert.doesNotMatch(turn.prompt, /Author and publish/, "re-plans, does not top up the buffer");

  // Still missing the next night: already reported, so the learner is not bothered again.
  backdate();
  assert.deepEqual(await server.missedWork.tick(), []);
  // A new miss wakes the professor for that one, with the whole list to re-plan from.
  backdate();
  canvasState.submissions = [missing(3, "PS3"), missing(4, "PS4")];
  assert.deepEqual(await server.missedWork.tick(), [{ courseId: "242", missed: [4] }]);
  await until(() => turns().length === 2, "the second missed-work turn");
  await idle();
  assert.match(turns()[1].prompt, /Missed \\"PS4\\"[^\n]* 2 assignments are missing in all\./);
  canvasState.submissions = [];
});

test("a saved session that fails to resume is forgotten and the event runs again on a fresh one", async () => {
  failures.push((run, opts) => opts.prompt.includes("Can we slow down?") && opts.sessionId);
  const turns = await event("student.message", "Can we slow down?");
  await until(() => calls.filter((c) => c.prompt.includes("Can we slow down?")).length === 2, "the fresh retry");
  await idle();
  const attempts = calls.filter((c) => c.prompt.includes("Can we slow down?"));
  assert.ok(attempts[0].sessionId, "the first attempt resumed");
  assert.equal(attempts[1].sessionId, null, "the retry starts fresh");
  assert.ok(turns.length >= 1);
  assert.equal(sessions().anthropic, `sess-${calls.indexOf(attempts[1]) + 1}`, "and its session is saved");
});

const inboxDir = path.join(agentsHome, "inbox", "course-242");
const waiting = () => fs.readdirSync(inboxDir).filter((f) => f.endsWith(".json") && f !== "done.json");
const journals = () => fs.readdirSync(path.join(config.facultyRoot, "courses", "course-242", "students", "student-1", "journal")).filter((f) => f.endsWith(".md")).length;

test("a failed turn that already did work is not retried fresh at once, but comes back from the inbox told to check first", async () => {
  assert.ok(sessions().anthropic, "a saved session to resume");
  failures.push((run, opts) => opts.prompt.includes("EDITS") && opts.sessionId);
  await event("student.message", "EDITS then the connection drops");
  const journaled = journals();
  await until(() => calls.filter((c) => c.prompt.includes("EDITS then")).length === 2, "the inbox retry");
  await idle();
  const [first, second] = calls.filter((c) => c.prompt.includes("EDITS then"));
  assert.equal(first.sessionId !== null, true);
  assert.equal(second.sessionId, null, "the session is still forgotten");
  assert.doesNotMatch(first.prompt, /stopped before it finished/);
  assert.match(second.prompt, /stopped before it finished. Check what it already did/);
  assert.equal(journals(), journaled, "the retry journals nothing new");
  await until(() => waiting().length === 0, "the event to leave the inbox");
});

test("an event waits in the inbox while the provider cannot run it, and a resent id runs once", async () => {
  // Signed out: every attempt fails before the turn does anything.
  for (let i = 0; i < 4; i += 1) failures.push((run, opts) => opts.prompt.includes("While signed out"));
  const before = calls.length;
  const body = { id: "0f8fd7a2-9d7c-4b8e-a1f4-3b2c1d0e9f8a", type: "submission.submitted", summary: "While signed out: handed in PS6" };
  const first = await api("/faculty/courses/242/events", { method: "POST", body });
  assert.equal(first.status, 202, JSON.stringify(first.body));
  assert.equal(first.body.duplicate, false);
  const again = await api("/faculty/courses/242/events", { method: "POST", body });
  assert.equal(again.body.duplicate, true, "Rails retried a send the runtime had already taken");
  await until(() => calls.slice(before).filter((c) => c.prompt.includes("While signed out")).length === 5, "the provider to come back");
  await idle();
  await until(() => waiting().length === 0, "the event to leave the inbox");
  const done = JSON.parse(fs.readFileSync(path.join(inboxDir, "done.json"), "utf8"));
  assert.ok(done.includes(body.id));
  const late = await api("/faculty/courses/242/events", { method: "POST", body });
  assert.equal(late.body.duplicate, true, "handled ids are remembered");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.slice(before).filter((c) => c.prompt.includes("While signed out")).length, 5);
});

test("a turn that keeps failing after doing work is parked, not retried forever", async () => {
  for (let i = 0; i < 6; i += 1) failures.push((run, opts) => opts.prompt.includes("EDITS and PARK"));
  const res = await api("/faculty/courses/242/events", { method: "POST", body: { type: "student.message", summary: "EDITS and PARK" } });
  await until(() => fs.existsSync(path.join(inboxDir, "failed", `${res.body.id}.json`)), "the event to be parked");
  await idle();
  const parked = JSON.parse(fs.readFileSync(path.join(inboxDir, "failed", `${res.body.id}.json`), "utf8"));
  assert.equal(parked.workAttempts, 3);
  assert.equal(parked.lastError, "could not resume");
  assert.deepEqual(waiting(), []);
  failures.length = 0;
});

test("an event cut off by the usage limit waits uncounted, then carries on where it left off once usage is back", async () => {
  failures.push((run, opts) => opts.prompt.includes("OUT OF USAGE"));
  const before = calls.length;
  const res = await api("/faculty/courses/242/events", { method: "POST", body: { type: "submission.submitted", summary: "OUT OF USAGE: handed in PS7" } });
  await until(() => server.usageLimits.get("anthropic"), "the limit to be recorded");
  await idle();
  await new Promise((r) => setTimeout(r, 100));
  const tries = () => calls.slice(before).filter((c) => c.prompt.includes("handed in PS7"));
  assert.equal(tries().length, 1, "no retries while Anthropic is out");
  const saved = JSON.parse(fs.readFileSync(path.join(inboxDir, `${res.body.id}.json`), "utf8"));
  assert.equal(saved.interrupted, true);
  assert.equal(saved.attempts, 0, "the limit is not the turn's fault");

  // The learner picks OpenAI in the banner: the event carries on now.
  await api("/settings", { method: "PATCH", body: { selection: { provider: "openai", model: null, effort: null } } });
  await until(() => tries().length === 2, "the resumed turn");
  await idle();
  await until(() => waiting().length === 0, "the event to leave the inbox");
  assert.equal(tries()[1].provider, "openai");
  assert.match(tries()[1].prompt, /cut off when the model ran out of usage. Continue where you left off/);
  await api("/settings", { method: "PATCH", body: { selection: { provider: "anthropic", model: null, effort: null } } });
  server.usageLimits.clear("anthropic");
});

test("events left in the inbox when the app quit run at the next start", async () => {
  const id = "evt_left-over-from-last-run";
  const entry = {
    id,
    courseId: "242",
    event: { type: "quiz.completed", summary: "Left over: scored 7/10", payload: {} },
    receivedAt: new Date().toISOString(),
    attempts: 0,
    workAttempts: 0,
    started: false,
  };
  fs.writeFileSync(path.join(inboxDir, `${id}.json`), JSON.stringify(entry));
  assert.equal(server.professors.replayInbox(), 1);
  await until(() => calls.some((c) => c.prompt.includes("Left over: scored 7/10")), "the replayed turn");
  await idle();
  await until(() => waiting().length === 0, "the event to leave the inbox");
});

test("an event waits for work already running in the course's lane, then reads state fresh", async () => {
  // A long assignment from the Dean (PR #15) is running for this course.
  const assignment = await api("/runs", { method: "POST", body: { prompt: "BLOCK: publish Unit 2", agent: { kind: "course", courseId: 242 } } });
  assert.equal(assignment.status, 202, JSON.stringify(assignment.body));
  await until(() => calls.some((c) => c.prompt.includes("BLOCK")), "the assignment to start");
  const before = calls.length;
  await api("/faculty/courses/242/events", { method: "POST", body: { type: "module.completed", summary: "Finished Unit 1" } });
  // While it runs, the assignment records how far material is authored.
  const ahead = new Date(Date.now() + 60 * 86_400_000).toISOString();
  updateCourseMetadata(loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }), { authoredThroughAt: ahead });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.length, before, "the event has not started a turn yet");
  const roster = await api("/faculty/roster");
  assert.equal(roster.body.courses.find((c) => c.bot === "course-242").state, "working");
  blocker.release();
  await until(() => calls.some((c) => c.prompt.includes("Finished Unit 1")), "the event's turn");
  await idle();
  const tick = calls.find((c) => c.prompt.includes("Finished Unit 1"));
  assert.match(tick.prompt, /Rolling buffer:\*\* buffer_healthy \((59|60)d remaining/, "the prompt sees what the assignment authored");
  const blocked = calls.find((c) => c.prompt.includes("BLOCK"));
  assert.equal(tick.sessionId, `sess-${calls.indexOf(blocked) + 1}`, "it resumes the session the assignment saved, read when the turn starts");
});

test("a run queued behind another resumes the session that run saved", async () => {
  resetBlocker();
  const first = await api("/runs", { method: "POST", body: { prompt: "BLOCK QUEUED-1 assignment", agent: { kind: "course", courseId: 242 } } });
  await until(() => calls.some((c) => c.prompt.includes("QUEUED-1")), "the first run to start");
  const second = await api("/runs", { method: "POST", body: { prompt: "QUEUED-2 assignment", agent: { kind: "course", courseId: 242 } } });
  assert.equal(first.status, 202);
  assert.equal(second.status, 202);
  blocker.release();
  await until(() => calls.some((c) => c.prompt.includes("QUEUED-2")), "the second run");
  await idle();
  const one = calls.find((c) => c.prompt.includes("QUEUED-1"));
  const two = calls.find((c) => c.prompt.includes("QUEUED-2"));
  assert.equal(two.sessionId, `sess-${calls.indexOf(one) + 1}`, "not the session saved before both were queued");
});

test("a top-up lays out tasks, the professor builds them after the turn, a turn that builds nothing pauses it, and a failed one retries", async () => {
  const update = (opts, body) =>
    fetch(`${base}/faculty/course`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${opts.mcpServer.env.OPENLMS_RUN_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  let stuck = true;
  // Build turns that fail before doing anything, like a signed-out provider.
  let signedOut = 0;
  onTurn = async (run, opts) => {
    if (run.label === "awake course.build" && signedOut > 0) {
      signedOut -= 1;
      throw new Error("signed out");
    }
    if (opts.prompt.includes("Handed in PS6")) await update(opts, { add_tasks: ["Unit 3 notes", "PS3 and key", "Quiz 3"] });
    const next = /- \[ \] `(t\d+)` (.*)/.exec(opts.prompt);
    if (run.label === "awake course.build" && !(stuck && next[2] === "Quiz 3")) await update(opts, { done_tasks: [next[1]] });
  };
  const builds = () => calls.filter((c) => c.label === "awake course.build");
  const journal = path.join(config.facultyRoot, "courses", "course-242", "students", "student-1", "journal");
  const journaled = fs.readdirSync(journal).length;
  try {
    const before = calls.length;
    await api("/faculty/courses/242/events", { method: "POST", body: { type: "submission.submitted", summary: "Handed in PS6", work_ahead: { days: 2, items: 1 } } });
    await until(() => builds().length === 3, "three build turns");
    await idle();
    assert.deepEqual(calls.slice(before).map((c) => c.label), ["awake submission.submitted", "awake course.build", "awake course.build", "awake course.build"]);
    assert.match(builds()[2].prompt, /## Build Plan \(2 of 3 closed\)\n- \[ \] `t3` Quiz 3/);
    assert.equal(fs.readdirSync(journal).length, journaled + 1, "only the learner's event is journaled");
    assert.deepEqual(
      loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }).metadata.buildTasks.map((t) => t.status),
      ["done", "done", "open"],
      "the turn that closed nothing paused the build",
    );

    // The next trigger builds the rest. A build turn that fails (here on its saved
    // session, then fresh) stays in the inbox and runs again.
    stuck = false;
    signedOut = 2;
    server.professors.continueBuild(242);
    await until(() => builds().length === 6, "the failed build turns and the inbox retry");
    await idle();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(builds().length, 6, "then it stops");
    assert.match(builds()[5].prompt, /An earlier turn on this event stopped before it finished/);
    assert.deepEqual(loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }).metadata.buildTasks.at(-1).status, "done");
  } finally {
    onTurn = null;
  }
});

test("refuses bad events and agents", async () => {
  assert.equal((await api("/faculty/courses/999/events", { method: "POST", body: { type: "quiz.completed" } })).status, 404);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "rm -rf" } })).status, 422);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "quiz.completed", id: "../../x" } })).status, 422);
  assert.equal((await api("/faculty/courses/abc/events", { method: "POST", body: { type: "quiz.completed" } })).status, 422);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "quiz.completed" }, token: null })).status, 401);
});

test("shutting down while a turn is aborted keeps the event in the inbox for next start", async () => {
  resetBlocker();
  const res = await api("/faculty/courses/242/events", {
    method: "POST",
    body: { type: "submission.submitted", summary: "BLOCK ABORT_ON_SHUTDOWN: PS7" },
  });
  await until(() => calls.some((c) => c.prompt.includes("ABORT_ON_SHUTDOWN")), "the turn to start");
  // Shutdown stops professors, then provider.dispose() aborts active turns as cancelled.
  server.professors.stop();
  blocker.release();
  await idle();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(fs.existsSync(path.join(inboxDir, `${res.body.id}.json`)), "event stays on disk for replayInbox");
  const done = JSON.parse(fs.readFileSync(path.join(inboxDir, "done.json"), "utf8"));
  assert.ok(!done.includes(res.body.id), "not marked done");
});
