// OpenAI connector: drives `codex app-server` (JSON-RPC over stdio) the way
// t3code's CodexAdapter and OpenMausBot's codex driver do.
//
// - One long-lived app-server per runtime, under its own CODEX_HOME so a
//   faculty agent never inherits the person's personal ~/.codex hooks or MCPs.
// - Sign in: ChatGPT browser OAuth, device code, or an API key, all through
//   the app-server's own account/login/* methods (Codex stores the tokens).
// - Each run gets a Codex permission profile built from the sandbox policy:
//   seatbelt on macOS limits reads to the materials and workspace and writes
//   to the workspace. The OpenLMS MCP server is the agent's only LMS access.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { ensureDir } from "../../config.mjs";
import { docToolchainRoots, withDocToolchain, workspaceCacheEnv } from "../../doc-toolchain.mjs";
import { latestPerFamily, MODEL_FAMILIES } from "../../models.mjs";
import { harnessEnv } from "../../harness-env.mjs";
import { canonicalPath, isInside } from "../../sandbox.mjs";
import { CodexAppServerClient } from "./rpc-client.mjs";

const execFileAsync = promisify(execFile);
const PROFILE_ID = "openlms_faculty";
const CLIENT_INFO = { name: "openlms", title: "OpenLMS Faculty", version: "0.1.0" };

// Codex features a faculty agent must not have. Several are on by default and
// reach past the sandbox: ChatGPT connectors (apps) and plugins can expose the
// person's own accounts, browser and computer use drive real apps, hooks and
// memories live in CODEX_HOME and would be shared by every course. Course
// memory belongs in the course workspace; LMS access goes through OpenLMS MCP.
export const DISABLED_FEATURES = [
  "apps",
  "plugins",
  "remote_plugin",
  "plugin_sharing",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "hooks",
  "memories",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "browser_annotation_api",
  "computer_use",
  "in_app_browser",
  "in_app_local_automation",
  "image_generation",
  "multi_agent",
  "goals",
];

// Fixed install prefixes that hold toolchains and nothing private.
const SYSTEM_TOOLCHAINS = ["/opt/homebrew", "/usr/local", "/Library/TeX", "/Library/Frameworks/Python.framework"];
// Per-user toolchain managers whose folders hold binaries, not personal data.
const HOME_TOOLCHAINS = [".local/share/vite-plus", ".volta", ".nvm", ".bun", ".deno", ".cargo", ".pyenv", ".rbenv", ".asdf", ".local/share/mise", ".local/share/fnm"];

/**
 * Folders a sandboxed shell needs to run tools (codex itself, node, brew's
 * tectonic/typst/poppler, python). A binary's own install folder is added
 * only when it sits under a known toolchain prefix, so a binary in ~/bin or
 * /bin never opens up the home folder or the whole disk.
 */
export function toolchainReadRoots(binaries, env = process.env) {
  const home = env.HOME ? canonicalPath(env.HOME) : null;
  const known = [
    ...SYSTEM_TOOLCHAINS,
    ...(home ? HOME_TOOLCHAINS.map((dir) => path.join(home, dir)) : []),
  ].filter((root) => fs.existsSync(root)).map((root) => canonicalPath(root));
  const roots = new Set(SYSTEM_TOOLCHAINS.filter((root) => fs.existsSync(root)).map((root) => canonicalPath(root)));
  for (const binary of binaries) {
    if (!binary) continue;
    let real;
    try {
      real = canonicalPath(fs.realpathSync(binary));
    } catch {
      continue; // not installed
    }
    // .../Caskroom/codex/0.174.0/bin/codex -> .../Caskroom/codex/0.174.0
    const prefix = known.find((root) => isInside(real, root));
    if (!prefix) continue;
    const candidate = path.dirname(path.dirname(real));
    roots.add(isInside(candidate, prefix) ? candidate : prefix);
  }
  // vite-plus ships node for this repo; read only, it holds no personal data.
  if (home) {
    const vitePlus = path.join(home, ".local", "share", "vite-plus");
    if (fs.existsSync(vitePlus)) roots.add(canonicalPath(vitePlus));
  }
  return [...roots].filter((root) => root !== "/" && root !== home && !(home && isInside(home, root)));
}

/**
 * Codex config for one run: permission profile + the OpenLMS MCP server.
 * Shell commands get no network: OpenLMS's Postgres, Redis and Canvas listen
 * on loopback, so a sandboxed shell with sockets could reach them directly.
 * Web search and the OpenLMS MCP server run outside the shell sandbox; the
 * MCP server's tools are pre-approved (runs never prompt) and local file
 * arguments are checked by bin/openlms-mcp-guard instead.
 */
export function codexRunConfig({ policy, mcpServer, toolchain, network = false }) {
  const filesystem = { ":minimal": "read", ":tmpdir": "write" };
  for (const root of toolchain) filesystem[root] = "read";
  for (const root of policy.readable) filesystem[root] = "read";
  for (const root of policy.writeRoots) filesystem[root] = "write";
  return {
    default_permissions: PROFILE_ID,
    permissions: { [PROFILE_ID]: { filesystem, network: { enabled: network } } },
    mcp_servers: {
      openlms: {
        command: mcpServer.command,
        args: mcpServer.args,
        env: mcpServer.env,
        startup_timeout_sec: 20,
        tool_timeout_sec: 300,
        default_tools_approval_mode: "approve",
      },
    },
    web_search: "live",
    shell_environment_policy: { set: workspaceCacheEnv(policy) },
  };
}

/**
 * When a rate-limit snapshot's used-up window resets (epoch seconds), or null.
 * Without a full window, the latest reset of any window.
 */
export function codexResetsAt(snapshot) {
  const windows = [snapshot?.primary, snapshot?.secondary].filter((w) => w && w.resetsAt);
  const full = windows.filter((w) => w.usedPercent >= 100);
  const pick = full.length ? full : windows;
  return pick.length ? Math.max(...pick.map((w) => w.resetsAt)) : null;
}

/** Whether a rate-limit snapshot says ordinary usage is used up. */
export function codexLimited(snapshot, ordinaryUsageAllowed = null) {
  if (ordinaryUsageAllowed === false) return true;
  if (snapshot?.rateLimitReachedType) return true;
  return [snapshot?.primary, snapshot?.secondary].some((w) => w && w.usedPercent >= 100);
}

const isUsageLimit = (error) => error?.codexErrorInfo === "usageLimitExceeded";

function textInput(text) {
  return [{ type: "text", text, text_elements: [] }];
}

export class CodexProvider {
  constructor(config, { log = () => {} } = {}) {
    this.id = "openai";
    this.label = "OpenAI";
    this.harness = "codex-app-server";
    this.config = config;
    this.log = log;
    this.client = null;
    this.ready = null;
    this.loginFlow = null;
    this.modelCache = null;
    this.activeTurns = new Map(); // runId -> {threadId, turnId}
    this.rateLimits = null; // the latest account/rateLimits snapshot
  }

  env() {
    ensureDir(this.config.codexHome);
    return { ...withDocToolchain(harnessEnv(), this.config), CODEX_HOME: this.config.codexHome };
  }

  /** Start (or reuse) the shared app-server and finish the initialize handshake. */
  async connection() {
    const existing = this.client;
    if (existing && !existing.closed && this.ready) {
      await this.ready;
      if (!existing.closed) return existing;
      if (this.client && this.client !== existing) return this.connection();
    }
    const client = new CodexAppServerClient({
      binary: this.config.codexBinary,
      // T3 unloads threads itself; same here, so an idle thread frees memory at once.
      args: ["-c", "thread_unload_delay_secs=0", ...DISABLED_FEATURES.flatMap((feature) => ["-c", `features.${feature}=false`])],
      env: this.env(),
      cwd: this.config.codexHome,
      log: (line) => this.log(`[codex] ${line}`),
    });
    client.serverRequestHandler = (method, params) => this.answerServerRequest(method, params);
    client.on("notification", (method, params) => this.onNotification(method, params));
    client.on("exit", () => {
      if (this.client === client) {
        this.client = null;
        this.ready = null;
      }
      // A browser sign-in cannot finish without the app-server that started it.
      if (this.loginFlow?.phase === "waiting") {
        this.loginFlow.phase = "failed";
        this.loginFlow.error = "Codex stopped before sign-in finished. Try again.";
      }
    });
    this.client = client;
    this.ready = (async () => {
      await client.request("initialize", { clientInfo: CLIENT_INFO, capabilities: null }, { timeoutMs: 20_000 });
      client.notify("initialized", {});
    })();
    try {
      await this.ready;
    } catch (error) {
      client.close();
      if (this.client === client) {
        this.client = null;
        this.ready = null;
      }
      throw error;
    }
    return client;
  }

  async version() {
    try {
      const { stdout } = await execFileAsync(this.config.codexBinary, ["--version"], { env: this.env(), timeout: 10_000 });
      return stdout.trim().replace(/^codex-cli\s+/, "");
    } catch {
      return null;
    }
  }

  async status() {
    const version = await this.version();
    if (!version) {
      return {
        installed: false,
        version: null,
        auth: { status: "unknown" },
        error: "Codex CLI was not found. Install it with `brew install --cask codex`.",
      };
    }
    try {
      const client = await this.connection();
      const result = await client.request("account/read", {});
      const account = result.account;
      let auth;
      if (!account) {
        auth = { status: result.requiresOpenaiAuth ? "unauthenticated" : "authenticated", method: null };
      } else if (account.type === "chatgpt") {
        auth = {
          status: "authenticated",
          method: "chatgpt",
          email: account.email || null,
          plan: account.planType || null,
          workspace: account.workspaceName || null,
        };
      } else {
        auth = { status: "authenticated", method: account.type };
      }
      return { installed: true, version, auth, home: this.config.codexHome };
    } catch (error) {
      return { installed: true, version, auth: { status: "unknown" }, error: error.message };
    }
  }

  async listModels({ refresh = false } = {}) {
    if (this.modelCache && !refresh && Date.now() - this.modelCache.at < 10 * 60_000) return this.modelCache.models;
    const client = await this.connection();
    const models = [];
    let cursor = null;
    do {
      const page = await client.request("model/list", { cursor, limit: 100 });
      for (const model of page.data || []) {
        if (model.hidden) continue;
        models.push({
          id: model.model || model.id,
          displayName: model.displayName || model.model,
          description: model.description || "",
          efforts: (model.supportedReasoningEfforts || []).map((e) => e.reasoningEffort ?? e),
          defaultEffort: model.defaultReasoningEffort || null,
          isDefault: Boolean(model.isDefault),
        });
      }
      cursor = page.nextCursor || null;
    } while (cursor);
    const latest = latestPerFamily(models, MODEL_FAMILIES.openai);
    this.modelCache = { at: Date.now(), models: latest };
    return latest;
  }

  // ---- sign in -----------------------------------------------------------

  async startLogin({ method = "chatgpt", apiKey } = {}) {
    const client = await this.connection();
    if (this.loginFlow?.phase === "waiting" && this.loginFlow.loginId) {
      await client.request("account/login/cancel", { loginId: this.loginFlow.loginId }).catch(() => {});
    }
    let params;
    if (method === "apiKey") {
      if (!apiKey || typeof apiKey !== "string" || !apiKey.trim().startsWith("sk-")) {
        throw Object.assign(new Error("Enter an OpenAI API key (it starts with sk-)."), { status: 422 });
      }
      params = { type: "apiKey", apiKey: apiKey.trim() };
    } else if (method === "deviceCode") {
      params = { type: "chatgptDeviceCode" };
    } else {
      params = { type: "chatgpt" };
    }
    const result = await client.request("account/login/start", params, { timeoutMs: 30_000 });
    if (result.type === "apiKey") {
      this.loginFlow = { flowId: `apikey-${Date.now()}`, method, phase: "succeeded" };
      this.modelCache = null;
      return this.loginFlow;
    }
    this.loginFlow = {
      flowId: result.loginId,
      loginId: result.loginId,
      method,
      phase: "waiting",
      authUrl: result.authUrl || result.verificationUrl || null,
      userCode: result.userCode || null,
      needsCode: false,
      startedAt: new Date().toISOString(),
    };
    return this.loginFlow;
  }

  getLogin(flowId) {
    if (!this.loginFlow || this.loginFlow.flowId !== flowId) return null;
    return this.loginFlow;
  }

  async cancelLogin() {
    const flow = this.loginFlow;
    if (flow?.phase !== "waiting") return;
    if (flow.loginId && this.client && !this.client.closed) {
      await this.client.request("account/login/cancel", { loginId: flow.loginId }).catch(() => {});
    }
    flow.phase = "cancelled";
  }

  async logout() {
    const client = await this.connection();
    await client.request("account/logout", {});
    this.modelCache = null;
  }

  // ---- runs ----------------------------------------------------------------

  async answerServerRequest(method, params) {
    // Runs use approvalPolicy "never": the permission profile is the boundary,
    // so anything that still asks is declined rather than widened.
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "execCommandApproval":
        return { decision: "decline" };
      case "item/fileChange/requestApproval":
      case "applyPatchApproval":
        return { decision: "decline" };
      case "item/permissions/requestApproval":
        return { permissions: { network: null, fileSystem: null }, scope: "turn" };
      case "mcpServer/elicitation/request":
        // Our own LMS server may confirm a tool call; anything else is refused.
        return { action: params.serverName === "openlms" ? "accept" : "decline", content: params.serverName === "openlms" ? {} : null, _meta: null };
      case "item/tool/requestUserInput":
        return { answers: {} };
      default:
        throw new Error(`OpenLMS does not handle ${method}`);
    }
  }

  onNotification(method, params) {
    if (method === "account/login/completed" && this.loginFlow && (!params.loginId || params.loginId === this.loginFlow.loginId)) {
      this.loginFlow.phase = params.success ? "succeeded" : "failed";
      if (params.error) this.loginFlow.error = params.error;
      this.modelCache = null;
    }
    if (method === "account/updated") {
      this.modelCache = null;
      this.rateLimits = null;
    }
    if (method === "account/rateLimits/updated" && params?.rateLimits) {
      // Sparse update: keep what it leaves out.
      const next = { ...(this.rateLimits || {}) };
      for (const [key, value] of Object.entries(params.rateLimits)) if (value !== null && value !== undefined) next[key] = value;
      this.rateLimits = next;
    }
  }

  /**
   * Whether this account can run a turn now: `{limited, resetsAt}`. Signed in with an API
   * key, Codex reports no plan limits, so it counts as available.
   */
  async usage() {
    const client = await this.connection();
    const result = await client.request("account/rateLimits/read", { excludeResetCreditDetails: true }, { timeoutMs: 15_000 });
    if (result?.rateLimits) this.rateLimits = result.rateLimits;
    const limited = codexLimited(result?.rateLimits, result?.ordinaryUsageAllowed ?? null);
    return { limited, resetsAt: limited ? codexResetsAt(result?.rateLimits) : null };
  }

  /**
   * Run one agent turn. Resolves when the turn ends.
   * @param {import("../../runs.mjs").Run} run
   */
  async runTurn(run, { prompt, model, effort, policy, mcpServer, systemPrompt, sessionId }) {
    const client = await this.connection();
    const config = codexRunConfig({
      policy,
      mcpServer,
      toolchain: [
        ...toolchainReadRoots([this.which(this.config.codexBinary), this.config.nodeBinary]),
        ...docToolchainRoots(this.config),
      ],
    });
    const threadParams = {
      cwd: policy.workspace,
      approvalPolicy: "never",
      config,
      ...(model ? { model } : {}),
      ...(systemPrompt ? { developerInstructions: systemPrompt } : {}),
    };
    const thread = sessionId
      ? await client.request("thread/resume", { threadId: sessionId, ...threadParams, excludeTurns: true }, { timeoutMs: 60_000 })
      : await client.request("thread/start", { ...threadParams, serviceName: "openlms" }, { timeoutMs: 60_000 });
    const threadId = thread.thread?.id;
    run.emit({ type: "session", sessionId: threadId, model: thread.model, effort: effort || thread.reasoningEffort || null });
    if (run.cancelRequested) return { sessionId: threadId, status: "cancelled", error: null };

    let onNotification;
    let onExit;
    let usageError = null;
    const done = new Promise((resolve) => {
      onNotification = (method, params) => {
        if (params.threadId !== threadId) return;
        const active = this.activeTurns.get(run.id);
        if (active && params.turnId && active.turnId && params.turnId !== active.turnId) return;
        switch (method) {
          case "item/agentMessage/delta":
            run.emit({ type: "text.delta", text: params.delta });
            break;
          case "item/reasoning/summaryTextDelta":
            run.emit({ type: "reasoning.delta", text: params.delta });
            break;
          case "item/started":
            this.emitItem(run, params.item, "started");
            break;
          case "item/completed":
            this.emitItem(run, params.item, "completed");
            break;
          case "thread/tokenUsage/updated":
            run.emit({ type: "usage", usage: params.tokenUsage });
            break;
          case "error":
            run.emit({ type: "error", message: params.error?.message || "Codex error", willRetry: Boolean(params.willRetry) });
            if (isUsageLimit(params.error) && !params.willRetry) usageError = params.error;
            break;
          case "turn/completed": {
            const turn = params.turn || {};
            const status = turn.status === "completed" ? "completed" : turn.status === "interrupted" ? "cancelled" : "failed";
            const limit = status === "failed" && (isUsageLimit(turn.error) ? turn.error : usageError);
            resolve({
              status,
              error: turn.error?.message || null,
              ...(limit ? { usageLimit: { resetsAt: codexResetsAt(this.rateLimits), message: limit.message || null } } : {}),
            });
            break;
          }
          default:
            break;
        }
      };
      onExit = () => resolve({ status: "failed", error: "codex app-server exited during the turn" });
      client.on("notification", onNotification);
      client.once("exit", onExit);
    });

    try {
      const started = await client.request("turn/start", {
        threadId,
        input: textInput(prompt),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
      this.activeTurns.set(run.id, { threadId, turnId: started.turn?.id });
      // Cancelled while the turn was starting: interrupt it now that it has an id.
      if (run.cancelRequested) await this.interrupt(run);
      const outcome = await done;
      if (run.cancelRequested && outcome.status !== "completed") return { sessionId: threadId, status: "cancelled", error: null };
      return { sessionId: threadId, ...outcome };
    } finally {
      client.off("notification", onNotification);
      client.off("exit", onExit);
      this.activeTurns.delete(run.id);
    }
  }

  /** One short tool-less answer on an ephemeral, read-only thread (thread titles). */
  async generateText({ system, prompt, model, effort }) {
    const client = await this.connection();
    let onNotification;
    let timer;
    try {
      const { thread } = await client.request("thread/start", { cwd: os.tmpdir(), model, approvalPolicy: "never", sandbox: "read-only", ephemeral: true, baseInstructions: system, config: { web_search: "disabled" } });
      const done = new Promise((resolve, reject) => {
        let text = "";
        timer = setTimeout(() => reject(new Error("Codex took too long")), 20_000);
        onNotification = (method, params) => {
          if (params.threadId !== thread.id) return;
          if (method === "item/completed" && params.item?.type === "agentMessage") text = params.item.text;
          if (method === "turn/completed") (params.turn?.status === "completed" ? resolve(text) : reject(new Error(params.turn?.error?.message || "Codex did not answer")));
        };
        client.on("notification", onNotification);
      });
      done.catch(() => {}); // still thrown by the await below
      await client.request("turn/start", { threadId: thread.id, input: textInput(prompt), model, effort });
      return await done;
    } finally {
      clearTimeout(timer);
      if (onNotification) client.off("notification", onNotification);
    }
  }

  emitItem(run, item, phase) {
    if (!item) return;
    switch (item.type) {
      case "agentMessage":
        if (phase === "completed") run.emit({ type: "message", id: item.id, text: item.text });
        break;
      case "reasoning":
        if (phase === "completed" && item.summary?.length) run.emit({ type: "reasoning", id: item.id, text: item.summary.join("\n") });
        break;
      case "commandExecution":
        run.emit({
          type: phase === "started" ? "tool.started" : "tool.completed",
          id: item.id,
          tool: "shell",
          input: { command: item.command, cwd: item.cwd },
          ...(phase === "completed" ? { output: (item.aggregatedOutput || "").slice(-4000), exitCode: item.exitCode, isError: item.exitCode !== 0 } : {}),
        });
        break;
      case "fileChange":
        if (phase === "completed") {
          run.emit({ type: "files.changed", id: item.id, paths: (item.changes || []).map((c) => c.path), status: item.status });
        }
        break;
      case "mcpToolCall":
        run.emit({
          type: phase === "started" ? "tool.started" : "tool.completed",
          id: item.id,
          tool: `mcp:${item.server}/${item.tool}`,
          input: item.arguments,
          ...(phase === "completed" ? { isError: Boolean(item.error), output: item.error?.message || summarizeMcpResult(item.result) } : {}),
        });
        break;
      case "webSearch":
        run.emit({ type: phase === "started" ? "tool.started" : "tool.completed", id: item.id, tool: "web_search", input: { query: item.query } });
        break;
      default:
        break;
    }
  }

  which(binary) {
    if (path.isAbsolute(binary)) return binary;
    for (const dir of (process.env.PATH || "").split(":")) {
      const candidate = path.join(dir, binary);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // keep looking
      }
    }
    return null;
  }

  async interrupt(run) {
    const active = this.activeTurns.get(run.id);
    if (!active?.turnId || !this.client) return false;
    await this.client.request("turn/interrupt", { threadId: active.threadId, turnId: active.turnId }).catch(() => {});
    return true;
  }

  async dispose() {
    this.client?.close();
    this.client = null;
  }
}

function summarizeMcpResult(result) {
  const content = result?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text")
    .map((part) => part.text)
    .join("\n")
    .slice(0, 2000);
}
