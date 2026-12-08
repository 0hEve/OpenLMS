// Course events wake the faculty/ course bot, whose turns (awake and dreaming)
// run as ordinary course-professor runs: scoped MCP, course sandbox, saved session.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { loadCourseWorkspace, updateCourseMetadata } from "../../faculty/src/index.mjs";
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
const provider = (id) => ({
  id,
  label: id,
  harness: "fake",
  async status() {
    return { installed: true, auth: { status: "signed_in" } };
  },
  async listModels() {
    return [{ id: `${id}-model`, displayName: "Model", efforts: ["medium"], defaultEffort: "medium", isDefault: true }];
  },
  async runTurn(run, opts) {
    const hit = failures.findIndex((matches) => matches(run, opts));
    if (hit >= 0) failures.splice(hit, 1);
    calls.push({ lane: run.lane, label: run.label, ...opts });
    if (opts.prompt.includes("BLOCK")) await blocker.promise;
    if (hit >= 0) {
      // A turn that edited files before failing (Codex reports edits this way).
      if (opts.prompt.includes("EDITS")) run.emit({ type: "files.changed", files: ["artifacts/unit2.tex"] });
      return { status: "failed", error: "could not resume" };
    }
    run.emit({ type: "session", sessionId: `sess-${calls.length}` });
    run.emit({ type: "message", text: `done ${calls.length}` });
    return { status: "completed" };
  },
  async interrupt() {},
});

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

test("each turn reads saved state fresh, and a finished module triggers a dream in the same lane", async () => {
  const ws = loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot });
  const ahead = new Date(Date.now() + 40 * 86_400_000).toISOString();
  updateCourseMetadata(ws, { authoredThroughAt: ahead, weeklyAvailability: { sun: 3 }, weeklyHours: 3 });
  const saved = sessions().anthropic;
  const start = calls.length;
  const [turn] = await event("module.completed", "Finished Week 1");
  assert.match(turn.prompt, /Rolling buffer:\*\* buffer_healthy/);
  assert.match(turn.prompt, /3 hrs\/week \(sun 3h\)/);
  assert.equal(turn.sessionId, saved, "resumes the saved session");

  await until(() => calls.slice(start).some((c) => c.label === "dream.class"), "the class dream");
  await idle();
  const turns = calls.slice(start);
  assert.deepEqual(turns.map((t) => t.label), ["awake module.completed", "dream.student", "dream.class"]);
  assert.ok(turns.every((t) => t.lane === "course-242:events" && t.mcpServer.env.OPENLMS_SCOPED_COURSE_ID === "242"));
  assert.match(turns[1].prompt, /Read pending journals/);
  const dreamState = JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8"));
  assert.ok(dreamState.students["student-1"].lastDreamAt, "real dream turns advance the watermark");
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

test("a failed turn that already did work is not run again", async () => {
  assert.ok(sessions().anthropic, "a saved session to resume");
  failures.push((run, opts) => opts.prompt.includes("EDITS") && opts.sessionId);
  await event("student.message", "EDITS then the connection drops");
  await new Promise((r) => setTimeout(r, 50));
  await idle();
  assert.equal(calls.filter((c) => c.prompt.includes("EDITS then")).length, 1, "no second attempt");
  assert.equal(sessions().anthropic, undefined, "the session is still forgotten");
});

test("an event waits for work already running in the course's lane, then reads state fresh", async () => {
  // A long assignment from the Dean (PR #15) is running for this course.
  const assignment = await api("/runs", { method: "POST", body: { prompt: "BLOCK: publish Unit 2", agent: { kind: "course", courseId: 242 } } });
  assert.equal(assignment.status, 202, JSON.stringify(assignment.body));
  await until(() => calls.some((c) => c.prompt.includes("BLOCK")), "the assignment to start");
  const before = calls.length;
  await api("/faculty/courses/242/events", { method: "POST", body: { type: "schedule.tick", summary: "Weekly check" } });
  // While it runs, the assignment records how far material is authored.
  const ahead = new Date(Date.now() + 60 * 86_400_000).toISOString();
  updateCourseMetadata(loadCourseWorkspace({ courseId: "242", facultyRoot: config.facultyRoot }), { authoredThroughAt: ahead });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(calls.length, before, "the event has not started a turn yet");
  const roster = await api("/faculty/roster");
  assert.equal(roster.body.courses.find((c) => c.bot === "course-242").state, "working");
  blocker.release();
  await until(() => calls.some((c) => c.label === "awake schedule.tick"), "the tick turn");
  await idle();
  const tick = calls.find((c) => c.label === "awake schedule.tick");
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

test("refuses bad events and agents", async () => {
  assert.equal((await api("/faculty/courses/999/events", { method: "POST", body: { type: "quiz.completed" } })).status, 404);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "rm -rf" } })).status, 422);
  assert.equal((await api("/faculty/courses/abc/events", { method: "POST", body: { type: "quiz.completed" } })).status, 422);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "quiz.completed" }, token: null })).status, 401);
});
