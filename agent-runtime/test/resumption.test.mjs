// Work a usage limit cuts off waits, and carries on once the faculty's provider
// has usage: at the reset, or at once when the learner switches provider.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { AssignmentLedger } from "../src/faculty/assignments.mjs";
import { INTERRUPTED_NOTE, Resumer } from "../src/resumer.mjs";
import { RunRegistry } from "../src/runs.mjs";
import { createAgentServer } from "../src/server.mjs";
import { SettingsStore } from "../src/settings-store.mjs";
import { UsageLimits } from "../src/usage-limits.mjs";

const TOKEN = "r".repeat(64);
const LIMIT = { resetsAt: Math.floor(Date.now() / 1000) + 3600, message: "You've hit your limit" };

function fakeProvider(id, onTurn) {
  return {
    id,
    label: id,
    harness: "fake",
    async status() {
      return { installed: true, auth: { status: "authenticated" } };
    },
    async listModels() {
      return [{ id: `${id}-model`, displayName: "Model", efforts: ["medium"], defaultEffort: "medium", isDefault: true }];
    },
    runTurn: onTurn,
    async interrupt() {
      return true;
    },
  };
}

async function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-resume-")));
  const openlmsHome = path.join(dir, "home");
  const agentsHome = path.join(openlmsHome, "agents");
  const config = {
    openlmsHome,
    agentsHome,
    facultyRoot: path.join(openlmsHome, "faculty"),
    settingsFile: path.join(agentsHome, "settings.json"),
    assignmentsFile: path.join(agentsHome, "assignments.jsonl"),
    runsDir: path.join(agentsHome, "runs"),
    host: "127.0.0.1",
    port: 0,
    webUrl: "http://127.0.0.1:3939",
    mcpEntrypoint: "/tmp/openlms-mcp",
    nodeBinary: process.execPath,
  };
  fs.mkdirSync(config.facultyRoot, { recursive: true });
  const turns = [];
  // Anthropic runs out of usage on the first turn whose prompt says LIMIT.
  let limitOnce = true;
  const turn = (id) => async (run, opts) => {
    turns.push({ provider: id, lane: run.lane, prompt: opts.prompt, sessionId: opts.sessionId });
    run.emit({ type: "session", sessionId: `${id}-sess-${turns.length}` });
    if (id === "anthropic" && limitOnce && opts.prompt.includes("LIMIT")) {
      limitOnce = false;
      run.emit({ type: "tool.started", tool: "mcp:openlms/grade" });
      return { status: "failed", error: LIMIT.message, sessionId: `${id}-sess-${turns.length}`, usageLimit: LIMIT };
    }
    run.emit({ type: "message", text: "done" });
    return { status: "completed", sessionId: `${id}-sess-${turns.length}` };
  };
  const posts = [];
  const canvas = {
    async post(apiPath, body) {
      posts.push({ apiPath, body });
      return { resumed: ["office-hours"] };
    },
    async paginate() {
      return [];
    },
  };
  const settings = new SettingsStore(config.settingsFile);
  const runs = new RunRegistry({ runsDir: config.runsDir });
  const server = createAgentServer({ config, token: TOKEN, providers: { anthropic: fakeProvider("anthropic", turn("anthropic")), openai: fakeProvider("openai", turn("openai")) }, settings, runs, canvas });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, method = "GET", body) =>
    (await fetch(`${base}${p}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).json();
  t.after(async () => {
    server.resumer.stop();
    server.professors.stop();
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { config, server, runs, turns, posts, call };
}

async function until(check, label) {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("a Dean instruction cut off by the limit stays open, then carries on with the note when the learner switches provider", async (t) => {
  const { server, turns, call } = await setup(t);
  await call("/faculty/courses", "POST", { course_id: 801, code: "MATH 101", title: "Calculus I" });
  const { assignment: id } = await call("/faculty/coordinate", "POST", { bot: "course-801", mode: "work", message: "LIMIT: grade PS1 and build week 2" });
  await until(() => turns.length === 1, "the first turn");
  await until(() => server.usageLimits.get("anthropic"), "the limit to be recorded");

  const ledger = await call("/faculty/assignments?bot=course-801");
  const paused = ledger.assignments.find((a) => a.id === id);
  assert.equal(paused.status, "running", "still open: no failure report goes to the Dean");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(turns.length, 1, "nothing runs while Anthropic is out");

  await call("/settings", "PATCH", { selection: { provider: "openai", model: null, effort: null } });
  await until(() => turns.length === 2, "the resumed turn");
  assert.equal(turns[1].provider, "openai");
  assert.ok(turns[1].prompt.startsWith(INTERRUPTED_NOTE));
  assert.match(turns[1].prompt, /LIMIT: grade PS1 and build week 2/);
  await until(async () => (await call("/faculty/assignments?bot=course-801")).assignments.find((a) => a.id === id).status === "completed", "the assignment to finish");
});

test("a course turn cut off by the limit keeps its session, so the resumed turn carries on in it", async (t) => {
  const { config, turns, call } = await setup(t);
  await call("/faculty/courses", "POST", { course_id: 802, code: "PHYS 101", title: "Mechanics" });
  const first = await call("/runs", "POST", { agent: { kind: "course", courseId: "802", mode: "work" }, prompt: "Build week 1" });
  await until(async () => (await call(`/runs/${first.id}`)).finishedAt, "the first turn");
  const cut = await call("/runs", "POST", { agent: { kind: "course", courseId: "802", mode: "work" }, prompt: "LIMIT: build week 2" });
  await until(async () => (await call(`/runs/${cut.id}`)).finishedAt, "the cut-off turn");
  const sessions = JSON.parse(fs.readFileSync(path.join(config.facultyRoot, "state", "802.json"), "utf8")).sessions;
  assert.equal(turns[1].sessionId, "anthropic-sess-1", "it resumed the saved session");
  assert.equal(sessions.anthropic, "anthropic-sess-2", "and that session is kept, not forgotten");
});

test("a chat turn cut off by the limit asks OpenLMS to resume its chats once usage is back", async (t) => {
  const { server, posts, call } = await setup(t);
  const run = await call("/runs", "POST", { agent: { kind: "dean" }, prompt: "LIMIT: what should I study?", lane: "office-hours" });
  await until(async () => (await call(`/runs/${run.id}`)).finishedAt, "the Dean's turn");
  assert.equal((await call(`/runs/${run.id}`)).usageLimit.provider, "anthropic");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(posts, [], "not while Anthropic is out");

  server.usageLimits.clear("anthropic");
  server.resumer.check();
  await until(() => posts.length === 1, "the resume request");
  assert.equal(posts[0].apiPath, "/api/v1/openlms/faculty/resume");
});

test("the resumer waits for the reset and wakes only what was interrupted, once", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-resumer-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = Date.now();
  const limits = new UsageLimits(path.join(dir, "limits.json"), { now: () => now });
  const settings = new SettingsStore(path.join(dir, "settings.json"));
  const resumer = new Resumer({ limits, settings, now: () => now });
  t.after(() => resumer.stop());
  limits.record("anthropic", { resetsAt: Math.floor(now / 1000) + 600 });
  const woke = [];
  resumer.whenUsageBack("a", () => woke.push("a"));
  resumer.whenUsageBack("a", () => woke.push("a again"));
  resumer.whenUsageBack("b", () => woke.push("b"));
  resumer.check();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(woke, []);

  now += 601_000;
  resumer.check();
  await until(() => woke.length === 2, "both to wake");
  assert.deepEqual(woke.sort(), ["a", "b"], "a key waiting already keeps its first resume");
  resumer.check();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(woke.length, 2);
});

test("a paused instruction survives a runtime restart and gives back what it needs to start again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-ledger-pause-"));
  const file = path.join(dir, "assignments.jsonl");
  try {
    const ledger = new AssignmentLedger({ file });
    const caller = { role: "dean", botId: "dean", runId: "r1", rootRunId: "r1", rootLane: "office-hours", depth: 0, ancestors: ["dean"] };
    const { assignment } = ledger.enqueue({ bot: "course-9", botLabel: "X Professor", mode: "work", message: "Do it", caller });
    ledger.attachRun(assignment.id, "run-1");
    const resume = { agentSpec: { kind: "course", courseId: "9", mode: "work" }, prompt: "Do it", label: "Work: X Professor" };
    ledger.pause(assignment.id, resume);

    const reloaded = new AssignmentLedger({ file });
    assert.equal(reloaded.get(assignment.id).status, "running");
    assert.match(reloaded.get(assignment.id).turns.at(-1).text, /Paused: the model ran out of usage/);
    assert.deepEqual(reloaded.unpause(assignment.id), resume);
    assert.equal(reloaded.unpause(assignment.id), null, "taken once");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
