import crypto from "node:crypto";
import { buildClaudeSandboxConfig, buildCodexSandboxConfig } from "./sandbox.mjs";
import { DEFAULT_MCP_BINARY } from "./workspace.mjs";

function makeRunId(prefix = "turn") {
  return `${prefix}-${crypto.randomBytes(4).toString("hex")}`;
}

/**
 * Provider adapter for Claude Code CLI / Claude Agent SDK.
 *
 * By default this runs in placeholder/dry-run mode so it can be integrated
 * directly with the parallel Claude Agent SDK backend PR: pass an `executor`
 * function `async ({ spec, prompt, systemPrompt, workspace, policy, onEvent }) => { output, sessionId }`
 * to wire live execution without changing any sandboxing, workspace, or dreaming code.
 */
export class ClaudeCodeProviderAdapter {
  constructor({
    model = "claude-sonnet-4-6",
    mcpBinaryPath = DEFAULT_MCP_BINARY,
    executor = null,
  } = {}) {
    this.name = "claude-code";
    this.model = model;
    this.mcpBinaryPath = mcpBinaryPath;
    this.executor = executor;
  }

  buildTurnSpec({ policy, prompt, systemPrompt = "", resumeSessionId = null }) {
    const sandbox = buildClaudeSandboxConfig(policy, {
      mcpBinaryPath: this.mcpBinaryPath,
    });

    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--model",
      this.model,
      ...sandbox.cliArgs,
      ...(resumeSessionId ? ["--resume", resumeSessionId] : []),
      ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
    ];

    return {
      provider: this.name,
      model: this.model,
      cwd: sandbox.cwd,
      addDirs: sandbox.addDirs,
      args,
      mcpConfig: sandbox.mcpConfig,
      settingsLocalJson: sandbox.settingsLocalJson,
      resumeSessionId,
      prompt,
      systemPrompt,
    };
  }

  async runTurn({
    botId,
    phase = "awake",
    workspace,
    policy,
    prompt,
    systemPrompt = "",
    resumeSessionId = null,
    metadata = {},
    onEvent = null,
  }) {
    const runId = makeRunId("claude");
    const spec = this.buildTurnSpec({ policy, prompt, systemPrompt, resumeSessionId });

    if (typeof this.executor === "function") {
      const result = await this.executor({
        runId,
        botId,
        phase,
        spec,
        workspace,
        policy,
        metadata,
        onEvent,
      });
      return {
        runId,
        provider: this.name,
        placeholder: false,
        spec,
        output: result?.output ?? "",
        sessionId: result?.sessionId ?? resumeSessionId,
        metadata,
      };
    }

    return {
      runId,
      provider: this.name,
      placeholder: true,
      spec,
      output: `[placeholder:claude-code] Prepared sandboxed ${phase} turn for ${botId} in ${spec.cwd}`,
      sessionId: resumeSessionId || `placeholder-claude-${botId}`,
      metadata,
    };
  }
}

/**
 * Provider adapter for Codex App-Server (`codex app-server` JSON-RPC / `codex exec`).
 *
 * Emits ready-to-send `thread/start` and `turn/start` JSON-RPC payloads carrying
 * the course's OS-level `workspaceWrite` sandbox policy. Pass an `executor`
 * callback once the parallel Codex App-Server backend PR lands.
 */
export class CodexAppServerProviderAdapter {
  constructor({
    model = "gpt-5.4",
    mcpBinaryPath = DEFAULT_MCP_BINARY,
    executor = null,
  } = {}) {
    this.name = "codex-app-server";
    this.model = model;
    this.mcpBinaryPath = mcpBinaryPath;
    this.executor = executor;
  }

  buildTurnSpec({ policy, prompt, systemPrompt = "", resumeThreadId = null }) {
    const sandbox = buildCodexSandboxConfig(policy, {
      mcpBinaryPath: this.mcpBinaryPath,
    });

    const threadStartParams = {
      cwd: sandbox.cwd,
      model: this.model,
      approvalPolicy: sandbox.approvalPolicy,
      sandbox: sandbox.sandboxMode,
      sandboxPolicy: sandbox.appServerSandboxPolicy,
      ...(systemPrompt ? { developerInstructions: systemPrompt } : {}),
    };

    const turnStartParams = {
      threadId: resumeThreadId || "<pending-thread-id>",
      input: [{ type: "text", text: prompt }],
      cwd: sandbox.cwd,
      sandboxPolicy: sandbox.appServerSandboxPolicy,
      approvalPolicy: sandbox.approvalPolicy,
    };

    return {
      provider: this.name,
      model: this.model,
      cwd: sandbox.cwd,
      sandboxMode: sandbox.sandboxMode,
      approvalPolicy: sandbox.approvalPolicy,
      sandboxPolicy: sandbox.appServerSandboxPolicy,
      execArgs: sandbox.execArgs,
      configToml: sandbox.configToml,
      rpc: {
        threadStart: { method: "thread/start", params: threadStartParams },
        turnStart: { method: "turn/start", params: turnStartParams },
      },
      resumeThreadId,
      prompt,
      systemPrompt,
    };
  }

  async runTurn({
    botId,
    phase = "awake",
    workspace,
    policy,
    prompt,
    systemPrompt = "",
    resumeSessionId = null,
    metadata = {},
    onEvent = null,
  }) {
    const runId = makeRunId("codex");
    const spec = this.buildTurnSpec({
      policy,
      prompt,
      systemPrompt,
      resumeThreadId: resumeSessionId,
    });

    if (typeof this.executor === "function") {
      const result = await this.executor({
        runId,
        botId,
        phase,
        spec,
        workspace,
        policy,
        metadata,
        onEvent,
      });
      return {
        runId,
        provider: this.name,
        placeholder: false,
        spec,
        output: result?.output ?? "",
        sessionId: result?.sessionId ?? result?.threadId ?? resumeSessionId,
        metadata,
      };
    }

    return {
      runId,
      provider: this.name,
      placeholder: true,
      spec,
      output: `[placeholder:codex-app-server] Prepared sandboxed ${phase} turn for ${botId} in ${spec.cwd}`,
      sessionId: resumeSessionId || `placeholder-codex-${botId}`,
      metadata,
    };
  }
}

/**
 * Deterministic in-process provider adapter for tests and local dry runs.
 */
export class MockProviderAdapter {
  constructor({ handler = null, name = "mock" } = {}) {
    this.name = name;
    this.handler = handler;
    this.calls = [];
  }

  async runTurn(input) {
    const runId = makeRunId("mock");
    this.calls.push({ runId, ...input });
    if (typeof this.handler === "function") {
      const res = await this.handler({ runId, ...input });
      return {
        runId,
        provider: this.name,
        placeholder: false,
        output: res?.output ?? "ok",
        sessionId: res?.sessionId ?? `mock-session-${input.botId}`,
        metadata: input.metadata || {},
      };
    }
    return {
      runId,
      provider: this.name,
      placeholder: false,
      output: `[mock] completed ${input.phase || "awake"} for ${input.botId}`,
      sessionId: `mock-session-${input.botId}`,
      metadata: input.metadata || {},
    };
  }
}

export function createProviderAdapter(providerName = "claude-code", options = {}) {
  switch (providerName) {
    case "claude-code":
    case "claude":
      return new ClaudeCodeProviderAdapter(options);
    case "codex-app-server":
    case "codex":
      return new CodexAppServerProviderAdapter(options);
    case "mock":
      return new MockProviderAdapter(options);
    default:
      throw new Error(
        `Unknown faculty provider "${providerName}" (expected: claude-code, codex-app-server, mock)`,
      );
  }
}
