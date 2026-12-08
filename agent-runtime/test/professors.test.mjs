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
    if (hit >= 0) return { status: "failed", error: "could not resume" };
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
  await idle();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

test("a course event wakes the professor in its scoped course run", async () => {
  const [turn] = await event("quiz.completed", "Scored 4/10 on integration by parts");
  assert.equal(turn.lane, "course-242", "same lane as the Dean's assignments, so turns never overlap");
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
  assert.ok(turns.every((t) => t.lane === "course-242" && t.mcpServer.env.OPENLMS_SCOPED_COURSE_ID === "242"));
  assert.match(turns[1].prompt, /Read pending journals/);
  const dreamState = JSON.parse(fs.readFileSync(path.join(ws.courseDir, ".dream-state.json"), "utf8"));
  assert.ok(dreamState.students["student-1"].lastDreamAt, "real dream turns advance the watermark");
});

test("a saved session that fails to resume is forgotten, so the next turn starts fresh", async () => {
  failures.push((run, opts) => opts.prompt.includes("Can we slow down?"));
  const [failed] = await event("student.message", "Can we slow down?");
  assert.ok(failed.sessionId, "it tried to resume");
  assert.equal(sessions().anthropic, undefined);
  const [next] = await event("student.message", "Thanks");
  assert.equal(next.sessionId, null);
});

test("refuses bad events and agents", async () => {
  assert.equal((await api("/faculty/courses/999/events", { method: "POST", body: { type: "quiz.completed" } })).status, 404);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "rm -rf" } })).status, 422);
  assert.equal((await api("/faculty/courses/abc/events", { method: "POST", body: { type: "quiz.completed" } })).status, 422);
  assert.equal((await api("/faculty/courses/242/events", { method: "POST", body: { type: "quiz.completed" }, token: null })).status, 401);
});
