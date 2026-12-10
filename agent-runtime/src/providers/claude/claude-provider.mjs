// Anthropic connector: the official Claude Agent SDK (`query()`), as t3code's
// ClaudeAdapter and OpenMausBot's claude driver use it.
//
// - Auth: the person's own Claude Code sign-in (claude.ai subscription or
//   Console), linked from Settings through the `claude auth login` relay, or an
//   Anthropic API key kept in OPENLMS_HOME/agents/secrets (0600).
// - Isolation: settingSources [] and strictMcpConfig, so no personal
//   CLAUDE.md, hooks, plugins or MCP servers leak into a faculty agent; the
//   OpenLMS MCP server is its only LMS access.
// - Sandbox: Claude Code's seatbelt sandbox confines Bash (reads limited to the
//   box, writes to the workspace), and a PreToolUse hook holds Read/Write/
//   Edit/Glob/Grep to the same box.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";

import { ensureDir, writePrivateFile } from "../../config.mjs";
import { latestPerFamily, MODEL_FAMILIES } from "../../models.mjs";
import { docToolchainRoots, withDocToolchain, workspaceCacheEnv } from "../../doc-toolchain.mjs";
import { harnessEnv } from "../../harness-env.mjs";
import { canRead, canWrite, canonicalPath, isInside } from "../../sandbox.mjs";
import { toolchainReadRoots } from "../codex/codex-provider.mjs";
import { ClaudeLoginController, claudeAuthStatus } from "./claude-login.mjs";
import { urlViolation } from "../../../../mcp/src/net-guard.mjs";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

// Claude Code's built-in tools a faculty agent gets; OpenLMS MCP tools come on
// top. Left out: plan mode, worktrees, schedules, notifications and subagents
// (which run on Claude Code's coding prompt). ToolSearch stays because it loads
// the deferred openlms MCP tools.
export const FACULTY_TOOLS = ["Bash", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite", "ToolSearch"];

/** Used until the SDK reports the account's own list (or if it cannot start). */
export const FALLBACK_CLAUDE_MODELS = [
  { id: "claude-fable-5-2", displayName: "Fable 5.2", description: "Most capable", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high", isDefault: false },
  { id: "claude-opus-5-5", displayName: "Opus 5.5", description: "Deep reasoning for course design", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high", isDefault: true },
  { id: "claude-sonnet-5-5", displayName: "Sonnet 5.5", description: "Fast, strong all-rounder", efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium", isDefault: false },
  { id: "claude-haiku-5-5", displayName: "Haiku 5.5", description: "Quick grading and small edits", efforts: ["low", "medium", "high"], defaultEffort: "low", isDefault: false },
];

// What Claude Code says when a plan's usage is used up (the SDK's
// USAGE_LIMIT_ERROR_PREFIXES, used when an SDK build does not export them).
const USAGE_LIMIT_PREFIXES = ["You've hit your", "You've reached your", "You're out of usage credits", "You're out of extra usage"];

/**
 * The usage limit a failed turn ran into, or null when it failed for another
 * reason. `rateLimit` is the turn's last rate_limit_event; `text` its error.
 */
export function claudeUsageLimit({ rateLimit, text, prefixes = USAGE_LIMIT_PREFIXES }) {
  const message = typeof text === "string" ? text.trim() : "";
  const rejected = rateLimit?.status === "rejected";
  if (!rejected && !prefixes.some((prefix) => message.startsWith(prefix))) return null;
  return { resetsAt: rateLimit?.resetsAt ?? null, message: message || null };
}

const FILE_TOOLS = {
  Read: { key: "file_path", access: "read" },
  Write: { key: "file_path", access: "write" },
  Edit: { key: "file_path", access: "write" },
  MultiEdit: { key: "file_path", access: "write" },
  NotebookEdit: { key: "notebook_path", access: "write" },
  Glob: { key: "path", access: "read", pattern: "pattern" },
  Grep: { key: "path", access: "read", pattern: "glob" },
  LS: { key: "path", access: "read" },
};

/**
 * The fixed directory prefix of a glob: "/Users/me/**\/*.pdf" -> "/Users/me",
 * "/*\/.ssh/*" -> "/", "notes/*.md" -> "notes".
 */
export function globBase(pattern) {
  const parts = pattern.split("/");
  const fixed = [];
  for (const part of parts) {
    if (/[*?[\]{}]/.test(part)) break;
    fixed.push(part);
  }
  const base = fixed.join("/");
  if (base) return base;
  return pattern.startsWith("/") ? "/" : ".";
}

/** Why this tool call leaves the box, or null when it stays inside. */
export function pathViolation(policy, toolName, input) {
  const rule = FILE_TOOLS[toolName];
  if (!rule) return null;
  const targets = [];
  const value = input?.[rule.key];
  if (typeof value === "string" && value) targets.push(value);
  const pattern = rule.pattern ? input?.[rule.pattern] : null;
  if (typeof pattern === "string" && pattern) {
    // A pattern can climb out of its search folder ("../../etc/*"), so its
    // fixed prefix is checked against that folder, and ".." is refused outright.
    if (pattern.split(/[\\/]/).includes("..")) {
      return `${pattern} climbs out of the folders this course may read.`;
    }
    const searchRoot = typeof value === "string" && value ? path.resolve(policy.workspace, value) : policy.workspace;
    targets.push(path.resolve(searchRoot, globBase(pattern)));
  }
  for (const target of targets) {
    const allowed = rule.access === "write" ? canWrite(policy, target) : canRead(policy, target);
    if (!allowed) {
      return rule.access === "write"
        ? `${target} is outside this course's workspace. Write only inside ${policy.workspace}.`
        : `${target} is outside the folders this course may read (its workspace and the learner's material folders).`;
    }
  }
  return null;
}

/**
 * Why this tool call is refused, or null. File tools stay in the box; WebFetch
 * runs outside the shell sandbox, so it may not reach loopback (Canvas,
 * Postgres, Redis, this runtime) or private networks.
 */
export async function toolViolation(policy, toolName, input) {
  if (toolName === "WebFetch") {
    const problem = await urlViolation(String(input?.url || ""));
    return problem ? `WebFetch refused: ${problem}` : null;
  }
  return pathViolation(policy, toolName, input);
}

export function claudeSandboxSettings(policy, toolchain) {
  const home = canonicalPath(os.homedir());
  const denyWrite = [
    ...new Set([
      ...policy.readRoots,
      ...(policy.internalReadRoots || []),
      ...(policy.mode === "consult" ? [policy.workspace] : []),
    ]),
  ];
  const denyRead = [...new Set([home, policy.openlmsHome, "/Volumes"])];
  return {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: {
      allowWrite: [...policy.writeRoots, policy.tmpdir],
      // Material folders, internal read roots, and consult workspaces stay read only even for shell commands.
      denyWrite,
      // Claude's sandbox denies by list, not by default, so also deny the
      // install wherever it lives (it may sit outside home) and other
      // volumes. allowRead reopens this run's folders and the toolchains
      // that sit inside a denied folder (home, or OPENLMS_HOME/toolchain).
      denyRead,
      allowRead: [...policy.readable, ...toolchain.filter((root) => denyRead.some((denied) => isInside(root, denied)))],
    },
    network: { allowLocalBinding: false },
  };
}

export class ClaudeProvider {
  constructor(config, { log = () => {} } = {}) {
    this.id = "anthropic";
    this.label = "Anthropic";
    this.harness = "claude-agent-sdk";
    this.config = config;
    this.log = log;
    this.sdk = null;
    this.probeCache = null;
    this.activeQueries = new Map();
    this.apiKeyFile = path.join(config.secretsDir, "anthropic-api-key");
    this.login = new ClaudeLoginController({ cli: () => this.cli(), env: () => this.env({ forCli: true }) });
  }

  async loadSdk() {
    if (!this.sdk) this.sdk = await import("@anthropic-ai/claude-agent-sdk");
    return this.sdk;
  }

  /** The Claude Code binary: an override, the SDK's bundled build, or `claude` on PATH. */
  cli() {
    if (this.config.claudeBinary) return this.config.claudeBinary;
    try {
      const pkg = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`);
      const bundled = path.join(path.dirname(pkg), "claude");
      if (fs.existsSync(bundled)) return bundled;
    } catch {
      // not installed for this platform
    }
    return "claude";
  }

  apiKey() {
    try {
      return fs.readFileSync(this.apiKeyFile, "utf8").trim() || null;
    } catch {
      return null;
    }
  }

  env({ forCli = false } = {}) {
    const env = withDocToolchain(harnessEnv(), this.config);
    // Never let a stray shell key silently bill a different account.
    delete env.ANTHROPIC_API_KEY;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const key = this.apiKey();
    if (key && !forCli) env.ANTHROPIC_API_KEY = key;
    env.CLAUDE_AGENT_SDK_CLIENT_APP = "openlms/0.1.0";
    return env;
  }

  async status() {
    const key = this.apiKey();
    const cli = this.cli();
    let version = null;
    try {
      const { stdout } = await execFileAsync(cli, ["--version"], { env: this.env({ forCli: true }), timeout: 10_000 });
      version = stdout.trim().replace(/\s*\(Claude Code\)$/, "");
    } catch {
      return { installed: false, version: null, auth: { status: "unknown" }, error: "Claude Code was not found. Run `npm install` in agent-runtime/." };
    }
    if (key) {
      return { installed: true, version, auth: { status: "authenticated", method: "apiKey", keyHint: `…${key.slice(-4)}` } };
    }
    const auth = await claudeAuthStatus(cli, this.env({ forCli: true }));
    return { installed: true, version, auth };
  }

  /** Start the CLI with a prompt that never yields to read its models without sending a request. */
  async probe() {
    if (this.probeCache && Date.now() - this.probeCache.at < 10 * 60_000) return this.probeCache;
    // Settings and the Faculty tab load together; one CLI start serves both.
    if (!this.probing) {
      this.probing = this.probeOnce().finally(() => {
        this.probing = null;
      });
    }
    return this.probing;
  }

  async probeOnce() {
    const { query } = await this.loadSdk();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-claude-probe-"));
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 25_000);
    async function* neverYields() {
      await new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true }));
    }
    let q = null;
    try {
      q = query({
        prompt: neverYields(),
        options: {
          cwd,
          env: this.env(),
          abortController: abort,
          persistSession: false,
          strictMcpConfig: true,
          settingSources: [],
          tools: [],
          ...(this.config.claudeBinary ? { pathToClaudeCodeExecutable: this.config.claudeBinary } : {}),
        },
      });
      const init = await q.initializationResult();
      const models = (init.models || [])
        .filter((m) => m.value && m.value !== "default")
        .map((m) => ({
          id: m.value,
          displayName: m.displayName || m.value,
          description: m.description || "",
          efforts: m.supportedEffortLevels || (m.supportsEffort ? ["low", "medium", "high"] : []),
          defaultEffort: m.supportedEffortLevels?.includes("high") ? "high" : (m.supportedEffortLevels?.[0] ?? null),
          isDefault: false,
        }));
      this.probeCache = { at: Date.now(), models, account: init.account || null };
      return this.probeCache;
    } finally {
      clearTimeout(timer);
      try {
        q?.close();
      } catch {
        // already closed
      }
      abort.abort();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }

  async listModels({ refresh = false } = {}) {
    if (refresh) this.probeCache = null;
    try {
      const { models } = await this.probe();
      const latest = latestPerFamily(models, MODEL_FAMILIES.anthropic);
      return latest.length ? latest : FALLBACK_CLAUDE_MODELS;
    } catch (error) {
      this.log(`[claude] model probe failed: ${error.message}`);
      return FALLBACK_CLAUDE_MODELS;
    }
  }

  // ---- sign in -----------------------------------------------------------

  async startLogin({ method = "claudeai", apiKey } = {}) {
    if (method === "apiKey") {
      const key = typeof apiKey === "string" ? apiKey.trim() : "";
      if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) {
        throw Object.assign(new Error("Enter an Anthropic API key (it starts with sk-ant-)."), { status: 422 });
      }
      ensureDir(this.config.secretsDir);
      writePrivateFile(this.apiKeyFile, `${key}\n`);
      this.probeCache = null;
      return { flowId: `apikey-${Date.now()}`, method, phase: "succeeded" };
    }
    return this.login.start(method === "console" ? "console" : "claudeai");
  }

  getLogin(flowId) {
    return this.login.get(flowId);
  }

  submitLoginCode(flowId, code) {
    return this.login.submitCode(flowId, code);
  }

  async cancelLogin() {
    this.login.cancel();
  }

  async logout() {
    this.probeCache = null;
    if (this.apiKey()) {
      fs.rmSync(this.apiKeyFile, { force: true });
      return;
    }
    await this.login.logout();
  }

  // ---- runs ----------------------------------------------------------------

  async runTurn(run, { prompt, model, effort, policy, mcpServer, systemPrompt, sessionId }) {
    const { query } = await this.loadSdk();
    const toolchain = [...toolchainReadRoots([this.config.nodeBinary]), ...docToolchainRoots(this.config)];
    const guard = async (input) => {
      const reason = await toolViolation(policy, input.tool_name, input.tool_input);
      if (!reason) return { continue: true };
      run.emit({ type: "sandbox.denied", tool: input.tool_name, reason });
      return {
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
      };
    };
    const abortController = new AbortController();
    const options = {
      cwd: policy.workspace,
      // Claude Code treats its working directories as writable, so only the
      // writable roots go here. Materials are read through the guard below.
      additionalDirectories: policy.writeRoots.filter((root) => root !== policy.workspace),
      env: { ...this.env(), ...workspaceCacheEnv(policy) },
      abortController,
      settingSources: [],
      strictMcpConfig: true,
      // settingSources [] does not reach the person's own skills (~/.claude,
      // plugins, claude.ai account skills) or Claude Code's auto-memory under
      // ~/.claude/projects. Faculty playbooks reach the agent through the
      // system prompt instead.
      skills: [],
      settings: { autoMemoryEnabled: false },
      mcpServers: {
        openlms: { type: "stdio", command: mcpServer.command, args: mcpServer.args, env: mcpServer.env },
      },
      permissionMode: "default",
      // The hook below and the sandbox are the boundary; inside them the agent works unattended.
      canUseTool: async (toolName, input) => {
        const reason = await toolViolation(policy, toolName, input);
        return reason ? { behavior: "deny", message: reason } : { behavior: "allow", updatedInput: input };
      },
      hooks: { PreToolUse: [{ hooks: [guard] }] },
      sandbox: claudeSandboxSettings(policy, toolchain),
      // The faculty prompt replaces Claude Code's coding-assistant prompt, so
      // agents act as teachers, not as engineers in a repo. It is rendered
      // fresh each turn: a resumed course session sees today's learner
      // profile and playbooks, not the ones from its first run.
      ...(systemPrompt
        ? { systemPrompt: { type: "custom", prompt: systemPrompt, snapshot: false }, tools: FACULTY_TOOLS }
        : { systemPrompt: { type: "preset", preset: "claude_code" } }),
      includePartialMessages: true,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(sessionId ? { resume: sessionId } : {}),
      ...(this.config.claudeBinary ? { pathToClaudeCodeExecutable: this.config.claudeBinary } : {}),
      stderr: (line) => this.log(`[claude] ${line.trimEnd()}`),
    };

    if (run.cancelRequested) return { sessionId: sessionId || null, status: "cancelled", error: null };
    const q = query({ prompt, options });
    this.activeQueries.set(run.id, { q, abortController });
    // Cancelled while the SDK was loading: stop before the first request.
    if (run.cancelRequested) abortController.abort();
    let resultSessionId = sessionId || null;
    let outcome = { status: "failed", error: "Claude ended without a result" };
    const toolNames = new Map();
    let rateLimit = null;
    try {
      for await (const message of q) {
        switch (message.type) {
          case "system":
            if (message.subtype === "init") {
              resultSessionId = message.session_id;
              run.emit({ type: "session", sessionId: message.session_id, model: message.model, effort: effort || null, mcpServers: message.mcp_servers });
            }
            break;
          case "stream_event": {
            const event = message.event;
            if (event?.type === "content_block_delta") {
              if (event.delta?.type === "text_delta") run.emit({ type: "text.delta", text: event.delta.text });
              else if (event.delta?.type === "thinking_delta") run.emit({ type: "reasoning.delta", text: event.delta.thinking });
            }
            break;
          }
          case "assistant":
            for (const block of message.message?.content || []) {
              if (block.type === "text" && block.text) run.emit({ type: "message", id: message.uuid, text: block.text });
              else if (block.type === "tool_use") {
                toolNames.set(block.id, block.name);
                run.emit({ type: "tool.started", id: block.id, tool: toolLabel(block.name), input: block.input });
              }
            }
            break;
          case "user":
            for (const block of Array.isArray(message.message?.content) ? message.message.content : []) {
              if (block.type === "tool_result") {
                run.emit({
                  type: "tool.completed",
                  id: block.tool_use_id,
                  tool: toolLabel(toolNames.get(block.tool_use_id) || "tool"),
                  isError: Boolean(block.is_error),
                  output: toolResultText(block.content),
                });
              }
            }
            break;
          case "rate_limit_event":
            rateLimit = message.rate_limit_info || null;
            break;
          case "result":
            run.emit({ type: "usage", usage: message.usage, costUsd: message.total_cost_usd ?? null, durationMs: message.duration_ms });
            outcome =
              message.subtype === "success" && !message.is_error
                ? { status: "completed", error: null, result: message.result }
                : { status: "failed", error: (message.errors || []).join("; ") || message.result || message.subtype };
            break;
          default:
            break;
        }
      }
    } catch (error) {
      outcome = abortController.signal.aborted ? { status: "cancelled", error: null } : { status: "failed", error: error.message };
    } finally {
      this.activeQueries.delete(run.id);
    }
    if (run.cancelRequested && outcome.status !== "completed") outcome = { status: "cancelled", error: null };
    if (outcome.status === "failed") {
      const { USAGE_LIMIT_ERROR_PREFIXES: prefixes } = await this.loadSdk();
      const usageLimit = claudeUsageLimit({ rateLimit, text: outcome.error, ...(Array.isArray(prefixes) ? { prefixes } : {}) });
      if (usageLimit) outcome.usageLimit = usageLimit;
    }
    return { sessionId: resultSessionId, ...outcome };
  }

  /** One short tool-less answer with no saved session (thread titles). */
  async generateText({ system, prompt, model, effort }) {
    const { query } = await this.loadSdk();
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), 20_000);
    try {
      const options = { cwd: os.tmpdir(), env: this.env(), abortController, persistSession: false, settingSources: [], strictMcpConfig: true, tools: [], maxTurns: 1, systemPrompt: system, model, effort };
      if (this.config.claudeBinary) options.pathToClaudeCodeExecutable = this.config.claudeBinary;
      for await (const message of query({ prompt, options })) {
        if (message.type === "result") return message.subtype === "success" ? message.result : "";
      }
      return "";
    } finally {
      clearTimeout(timer);
    }
  }

  async interrupt(run) {
    const active = this.activeQueries.get(run.id);
    if (!active) return false;
    try {
      await active.q.interrupt();
    } catch {
      active.abortController.abort();
    }
    return true;
  }

  async dispose() {
    for (const { abortController } of this.activeQueries.values()) abortController.abort();
    this.login.cancel();
  }
}

function toolLabel(name) {
  // mcp__openlms__create_quiz -> mcp:openlms/create_quiz
  const match = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name);
  return match ? `mcp:${match[1]}/${match[2]}` : name;
}

function toolResultText(content) {
  if (typeof content === "string") return content.slice(0, 2000);
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text")
    .map((part) => part.text)
    .join("\n")
    .slice(0, 2000);
}
