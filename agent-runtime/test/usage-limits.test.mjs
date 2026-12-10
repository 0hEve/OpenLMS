import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { claudeUsageLimit } from "../src/providers/claude/claude-provider.mjs";
import { codexLimited, codexResetsAt } from "../src/providers/codex/codex-provider.mjs";
import { RunRegistry } from "../src/runs.mjs";
import { createAgentServer } from "../src/server.mjs";
import { SettingsStore } from "../src/settings-store.mjs";
import { resetTime, UsageLimits } from "../src/usage-limits.mjs";

const TOKEN = "u".repeat(64);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-usage-")));
const RESET = Math.floor(Date.now() / 1000) + 3600;

const model = (id) => ({ id, displayName: id.toUpperCase(), description: "", efforts: ["low", "high"], defaultEffort: "high", isDefault: false });

function fakeProvider(id, models) {
  return {
    id,
    label: id,
    harness: id,
    auth: "authenticated",
    outcome: { status: "completed", sessionId: "s1" },
    usageReply: { limited: false, resetsAt: null },
    async status() {
      return { installed: true, version: "1", auth: { status: this.auth } };
    },
    async listModels() {
      return models;
    },
    async runTurn() {
      return this.outcome;
    },
    async interrupt() {
      return true;
    },
  };
}

const anthropic = fakeProvider("anthropic", [model("opus")]);
const openai = Object.assign(fakeProvider("openai", [model("gpt-sol"), model("gpt-luna")]), {
  async usage() {
    return this.usageReply;
  },
});
let server;
let base;

before(async () => {
  const config = { host: "127.0.0.1", facultyRoot: path.join(root, "faculty"), nodeBinary: process.execPath, mcpEntrypoint: "/repo/mcp/bin/openlms-mcp", webUrl: "http://127.0.0.1:3939", openlmsHome: root, agentsHome: path.join(root, "agents") };
  fs.mkdirSync(path.join(config.facultyRoot, "courses", "c1"), { recursive: true });
  const settings = new SettingsStore(path.join(root, "settings.json"));
  settings.update({ providers: { openai: { enabledModels: ["gpt-sol"] } } });
  server = createAgentServer({ config, token: TOKEN, providers: { openai, anthropic }, settings, runs: new RunRegistry({ runsDir: path.join(root, "runs") }) });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  server.usageLimits.clear("anthropic");
  server.usageLimits.clear("openai");
  anthropic.outcome = { status: "completed", sessionId: "s1" };
  openai.auth = "authenticated";
  openai.usageReply = { limited: false, resetsAt: null };
});

const api = async (pathname, { method = "GET", body } = {}) =>
  (await fetch(`${base}${pathname}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body && JSON.stringify(body) })).json();

async function runToEnd() {
  const started = await api("/runs", { method: "POST", body: { prompt: "Teach", workspace: path.join(root, "faculty", "courses", "c1") } });
  for (let i = 0; i < 100; i++) {
    const run = await api(`/runs/${started.id}`);
    if (run.finishedAt) return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not finish");
}

test("a turn that runs out of usage shows the reset and offers the other provider's enabled models", async () => {
  assert.deepEqual(await api("/usage"), { provider: "anthropic", limit: null, alternative: null });

  anthropic.outcome = { status: "failed", error: "You've hit your limit · resets 5pm", usageLimit: { resetsAt: RESET, message: "You've hit your limit · resets 5pm" } };
  const run = await runToEnd();
  assert.equal(run.status, "failed");
  assert.deepEqual(run.usageLimit, { provider: "anthropic", resetsAt: new Date(RESET * 1000).toISOString(), message: "You've hit your limit · resets 5pm" });

  const usage = await api("/usage");
  assert.equal(usage.limit.resetsAt, new Date(RESET * 1000).toISOString());
  assert.deepEqual(usage.alternative, { provider: "openai", models: [{ id: "gpt-sol", displayName: "GPT-SOL", efforts: ["low", "high"], defaultEffort: "high" }] });
});

test("no alternative when the other provider is out of usage or signed out", async () => {
  anthropic.outcome = { status: "failed", error: "You've hit your limit", usageLimit: { resetsAt: RESET } };
  await runToEnd();

  openai.usageReply = { limited: true, resetsAt: RESET + 600 };
  let usage = await api("/usage");
  assert.equal(usage.limit.resetsAt, new Date(RESET * 1000).toISOString(), "still the faculty's own provider");
  assert.equal(usage.alternative, null);
  assert.ok(server.usageLimits.get("openai"), "the other provider's limit is remembered");

  server.usageLimits.clear("openai");
  openai.auth = "unauthenticated";
  await fetch(`${base}/providers?fresh=1`, { headers: { authorization: `Bearer ${TOKEN}` } });
  usage = await api("/usage");
  assert.equal(usage.alternative, null);
});

test("a completed turn clears the limit", async () => {
  anthropic.outcome = { status: "failed", error: "You've hit your limit", usageLimit: { resetsAt: RESET } };
  await runToEnd();
  assert.ok((await api("/usage")).limit);
  anthropic.outcome = { status: "completed", sessionId: "s1" };
  await runToEnd();
  assert.equal((await api("/usage")).limit, null);
});

test("other failures are not usage limits", async () => {
  anthropic.outcome = { status: "failed", error: "Claude ended without a result" };
  const run = await runToEnd();
  assert.equal(run.usageLimit, null);
  assert.equal((await api("/usage")).limit, null);
});

test("limits survive a restart and expire at their reset, or after 5 hours without one", () => {
  const file = path.join(root, "limits.json");
  let now = Date.now();
  const limits = new UsageLimits(file, { now: () => now });
  limits.record("anthropic", { resetsAt: RESET });
  limits.record("openai", { message: "Usage limit" });

  const reloaded = new UsageLimits(file, { now: () => now });
  assert.equal(reloaded.get("anthropic").resetsAt, new Date(RESET * 1000).toISOString());
  assert.equal(reloaded.get("openai").message, "Usage limit");

  now = RESET * 1000 + 1;
  assert.equal(reloaded.get("anthropic"), null);
  assert.ok(reloaded.get("openai"), "without a reset time it holds for 5 hours");
  now += 5 * 60 * 60 * 1000;
  assert.equal(reloaded.get("openai"), null);
});

test("reset times in seconds, milliseconds or ISO text", () => {
  assert.equal(resetTime(1_800_000_000), 1_800_000_000_000);
  assert.equal(resetTime(1_800_000_000_000), 1_800_000_000_000);
  assert.equal(resetTime("2027-01-15T12:00:00Z"), Date.parse("2027-01-15T12:00:00Z"));
  assert.equal(resetTime(null), null);
});

test("Claude: a rejected rate-limit event or Claude Code's limit message is a usage limit; a throttled request is not", () => {
  assert.deepEqual(claudeUsageLimit({ rateLimit: { status: "rejected", resetsAt: RESET }, text: "failed" }), { resetsAt: RESET, message: "failed" });
  assert.deepEqual(claudeUsageLimit({ rateLimit: null, text: "You've hit your limit · resets 5pm" }), { resetsAt: null, message: "You've hit your limit · resets 5pm" });
  assert.equal(claudeUsageLimit({ rateLimit: { status: "allowed" }, text: "API Error: 429 rate_limit_error" }), null);
});

test("Codex: the used-up window says when usage comes back", () => {
  const snapshot = { primary: { usedPercent: 100, resetsAt: RESET }, secondary: { usedPercent: 40, resetsAt: RESET + 86_400 } };
  assert.equal(codexResetsAt(snapshot), RESET);
  assert.equal(codexLimited(snapshot), true);
  assert.equal(codexLimited({ primary: { usedPercent: 20, resetsAt: RESET } }), false);
  assert.equal(codexLimited({ primary: { usedPercent: 20 } }, false), true, "the backend's own verdict wins");
  assert.equal(codexResetsAt(null), null);
});
