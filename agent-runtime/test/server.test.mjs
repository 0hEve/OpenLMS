import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { RunRegistry } from "../src/runs.mjs";
import { createAgentServer } from "../src/server.mjs";
import { effectiveEnabledModels, resolveSelection, SettingsStore } from "../src/settings-store.mjs";

const TOKEN = "t".repeat(64);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-agents-")));
const facultyRoot = path.join(root, "faculty");

function fakeProvider(id, models, authStatus = "authenticated") {
  return {
    id,
    label: id,
    harness: id === "openai" ? "codex-app-server" : "claude-agent-sdk",
    calls: [],
    async status() {
      return { installed: true, version: "1.0", auth: { status: authStatus } };
    },
    async listModels() {
      return models;
    },
    async startLogin(opts) {
      this.calls.push(["login", opts]);
      return { flowId: "flow1", method: opts.method, phase: "waiting", authUrl: "https://claude.ai/oauth" };
    },
    getLogin(flowId) {
      return flowId === "flow1" ? { flowId, phase: "succeeded" } : null;
    },
    submitLoginCode(flowId, code) {
      this.calls.push(["code", flowId, code]);
      return { flowId, phase: "waiting", codeSent: true };
    },
    async cancelLogin() {},
    async logout() {
      this.calls.push(["logout"]);
    },
    async runTurn(run, opts) {
      this.calls.push(["run", opts]);
      run.emit({ type: "session", sessionId: "s1" });
      run.emit({ type: "text.delta", text: "Hel" });
      run.emit({ type: "message", text: "Hello" });
      return { status: "completed", sessionId: "s1" };
    },
    async interrupt() {
      return true;
    },
  };
}

const model = (id, extra = {}) => ({ id, displayName: id, description: "", efforts: ["low", "high"], defaultEffort: "high", isDefault: false, ...extra });
const providers = {
  openai: fakeProvider("openai", [model("gpt-a", { isDefault: true }), model("gpt-b")], "unauthenticated"),
  anthropic: fakeProvider("anthropic", [model("opus"), model("sonnet")]),
};
let server;
let base;

before(async () => {
  const settings = new SettingsStore(path.join(root, "settings.json"));
  const runs = new RunRegistry({ runsDir: path.join(root, "runs") });
  const config = { host: "127.0.0.1", facultyRoot, nodeBinary: process.execPath, mcpEntrypoint: "/repo/mcp/bin/openlms-mcp", webUrl: "http://127.0.0.1:3939", openlmsHome: root, agentsHome: path.join(root, "agents") };
  server = createAgentServer({ config, token: TOKEN, providers, settings, runs });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

function api(pathname, { method = "GET", body, token = TOKEN, headers = {} } = {}) {
  return fetch(`${base}${pathname}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("health needs no token, everything else does", async () => {
  assert.equal((await api("/health", { token: null })).status, 200);
  assert.equal((await api("/providers", { token: null })).status, 401);
  assert.equal((await api("/providers", { token: "wrong" })).status, 401);
});

test("OpenLMS pages hear course changes that Rails posts, other origins get nothing", async () => {
  assert.equal((await api("/events/courses", { token: null, headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await api("/events/courses", { method: "POST", token: null })).status, 401);

  const controller = new AbortController();
  const stream = await fetch(`${base}/events/courses`, { headers: { origin: "http://localhost:3939" }, signal: controller.signal });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get("access-control-allow-origin"), "http://localhost:3939");
  const reader = stream.body.getReader();
  await reader.read(); // the opening comment

  const notified = await api("/events/courses", { method: "POST" });
  assert.deepEqual(await notified.json(), { pages: 1 });
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /^event: courses\n/);
  controller.abort();
});

test("browser requests are refused even with the token", async () => {
  const res = await api("/providers", { headers: { origin: "http://evil.example" } });
  assert.equal(res.status, 403);
});

test("lists providers with models and the default enabled model", async () => {
  const body = await (await api("/providers")).json();
  const openai = body.providers.find((p) => p.id === "openai");
  const anthropic = body.providers.find((p) => p.id === "anthropic");
  assert.equal(openai.auth.status, "unauthenticated");
  assert.deepEqual(openai.enabledModels, ["gpt-a"], "the provider's default model starts enabled");
  assert.deepEqual(anthropic.enabledModels, ["opus"], "otherwise the first model");
  assert.equal(body.settings.selection.provider, "anthropic");
  assert.equal(body.settings.dreaming.model, "opus", "the default claude-opus-5-5 as the harness lists it");
});

test("saves enabled models and the selection", async () => {
  let res = await api("/settings", { method: "PATCH", body: { providers: { anthropic: { enabledModels: ["opus", "sonnet"] } } } });
  assert.equal(res.status, 200);
  res = await api("/settings", { method: "PATCH", body: { selection: { provider: "anthropic", model: "sonnet", effort: "low" } } });
  assert.deepEqual((await res.json()).selection, { provider: "anthropic", model: "sonnet", effort: "low" });
  const body = await (await api("/providers")).json();
  assert.deepEqual(body.providers.find((p) => p.id === "anthropic").enabledModels, ["opus", "sonnet"]);

  assert.equal((await api("/settings", { method: "PATCH", body: { selection: { effort: "turbo" } } })).status, 422);
  assert.equal((await api("/settings", { method: "PATCH", body: { providers: { mistral: { enabledModels: [] } } } })).status, 422);
});

test("relays sign-in start, status, code and sign-out", async () => {
  let res = await api("/providers/anthropic/login", { method: "POST", body: { method: "claudeai" } });
  assert.equal((await res.json()).authUrl, "https://claude.ai/oauth");
  res = await api("/providers/anthropic/login/flow1/code", { method: "POST", body: { code: "abcdefgh#state" } });
  assert.equal((await res.json()).codeSent, true);
  assert.equal((await (await api("/providers/anthropic/login/flow1")).json()).phase, "succeeded");
  assert.equal((await api("/providers/anthropic/login/nope")).status, 404);
  assert.equal((await api("/providers/anthropic/logout", { method: "POST" })).status, 200);
  assert.deepEqual(providers.anthropic.calls.at(-1), ["logout"]);
  assert.equal((await api("/providers/mistral/logout", { method: "POST" })).status, 404);
});

test("runs a turn in a sandboxed workspace using the saved selection", async () => {
  const workspace = path.join(facultyRoot, "courses", "7");
  let res = await api("/runs", { method: "POST", body: { prompt: "Design the syllabus", workspace, lane: "course-7" } });
  assert.equal(res.status, 202);
  const run = await res.json();
  assert.equal(run.provider, "anthropic");
  assert.equal(run.model, "sonnet");
  assert.equal(run.effort, "low");

  let detail;
  for (let i = 0; i < 50; i++) {
    detail = await (await api(`/runs/${run.id}?events=1`)).json();
    if (detail.status === "completed") break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(detail.status, "completed");
  assert.equal(detail.sessionId, "s1");
  assert.equal(detail.result, "Hello");
  assert.ok(!detail.events.some((e) => e.type === "text.delta"), "deltas are streamed, not stored");

  const call = providers.anthropic.calls.find((c) => c[0] === "run")[1];
  assert.equal(call.policy.workspace, workspace);
  assert.match(call.systemPrompt, /openlms/);
  assert.match(call.mcpServer.args[0], /openlms-mcp-guard$/, "the MCP server runs behind the guard");
  assert.equal(call.mcpServer.args[1], "/repo/mcp/bin/openlms-mcp");
  assert.equal(JSON.parse(call.mcpServer.env.OPENLMS_MCP_POLICY).workspace, workspace);

  const transcript = fs.readFileSync(path.join(root, "runs", `${run.id}.jsonl`), "utf8");
  assert.match(transcript, /"type":"message"/);
});

test("refuses runs outside the faculty root", async () => {
  const res = await api("/runs", { method: "POST", body: { prompt: "x", workspace: os.homedir() } });
  assert.equal(res.status, 422);
  assert.equal((await api("/runs", { method: "POST", body: { workspace: path.join(facultyRoot, "x") } })).status, 422);
});

test("effectiveEnabledModels honours an explicit empty list", () => {
  const settings = { providers: { openai: { enabledModels: [] } } };
  assert.deepEqual(effectiveEnabledModels(settings, "openai", [model("a", { isDefault: true })]), []);
});

test("a run never uses a model that was switched off in Settings", () => {
  const models = [model("opus", { efforts: ["low", "high", "max"] }), model("sonnet", { efforts: ["low", "medium"] })];
  const settings = {
    providers: { anthropic: { enabledModels: ["sonnet"] } },
    selection: { provider: "anthropic", model: "opus", effort: "max" },
  };
  assert.deepEqual(resolveSelection(settings, {}, models), { provider: "anthropic", model: "sonnet", effort: "low" });
  assert.equal(resolveSelection(settings, { model: "opus" }, models).model, "sonnet");
  assert.throws(() => resolveSelection({ ...settings, providers: { anthropic: { enabledModels: [] } } }, {}, models), /No anthropic models are enabled/);
  assert.equal(resolveSelection(settings, {}, null).model, "opus", "without a model list the selection stands");
});

test("titles come from Luna, else Haiku, else none", async () => {
  const title = (body) => api("/titles", { method: "POST", body }).then((r) => r.json());
  providers.openai.generateText = async () => { throw new Error("signed out"); };
  providers.anthropic.generateText = async ({ model, effort }) => `"Python Next To ${model} ${effort}."`;
  assert.deepEqual(await title({ text: "Should I learn Python?" }), { title: "Python Next To claude-haiku-5-5 low" });
  providers.openai.generateText = async ({ model }) => `${model} wins`;
  assert.deepEqual(await title({ text: "Should I learn Python?" }), { title: "gpt-6-luna wins" });
  providers.openai.generateText = providers.anthropic.generateText = async () => { throw new Error("down"); };
  assert.deepEqual(await title({ text: "hi" }), { title: null });

  let seen = null;
  providers.openai.generateText = async (args) => { seen = args; return "Slower Mohr's circle"; };
  const relayed = { text: "Slow 1.050 down and get 18.06 to add practice", professor: "CEE 1.050 Professor", relayed: "The learner wants a slower pace on Mohr's circle." };
  assert.deepEqual(await title(relayed), { title: "Slower Mohr's circle" });
  assert.match(seen.system, /passes the learner's request on to one course professor/);
  assert.match(seen.prompt, /<learner_request>\nSlow 1\.050 down and get 18\.06 to add practice\n<\/learner_request>\n<professor>CEE 1\.050 Professor<\/professor>\n<dean_to_professor>\nThe learner wants/);
});
