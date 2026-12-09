import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertPathAccess } from "./sandbox.mjs";
import { DEFAULT_MCP_BINARY } from "./workspace.mjs";

function makeRunId(prefix = "turn") {
  return `${prefix}-${crypto.randomBytes(4).toString("hex")}`;
}

// The provider runtime owns the native sandbox and maps this contract to its
// SDK. Keep the workspace free of project settings that an agent could edit.
class FacultyProviderAdapter {
  constructor(name, { model, mcpBinaryPath = DEFAULT_MCP_BINARY, executor = null } = {}) {
    this.name = name;
    this.model = model;
    this.mcpBinaryPath = mcpBinaryPath;
    this.executor = executor;
  }

  async runTurn({
    botId,
    phase = "awake",
    workspace,
    policy,
    broker = null,
    prompt,
    systemPrompt = "",
    resumeSessionId = null,
    metadata = {},
    onEvent = null,
  }) {
    const runId = makeRunId(this.name);
    const instructionsPath = assertPathAccess(policy, path.join(policy.workingDirectory, "AGENTS.md"));
    const instructions = [systemPrompt, fs.readFileSync(instructionsPath, "utf8")]
      .filter(Boolean).join("\n\n");
    const spec = {
      provider: this.name,
      model: this.model,
      cwd: policy.workingDirectory,
      prompt,
      systemPrompt: instructions,
      resumeSessionId,
      mcpServer: policy.role === "course" && this.mcpBinaryPath ? {
        command: this.mcpBinaryPath,
        args: [],
        env: { OPENLMS_SCOPED_COURSE_ID: policy.courseId },
      } : null,
    };
    const result = this.executor
      ? await this.executor({ runId, botId, phase, spec, workspace, policy, broker, metadata, onEvent })
      : null;

    if (this.executor && (!result || ["failed", "cancelled", "interrupted"].includes(result.status))) {
      // `status` tells a turn cut short for live work ("cancelled") from one that failed.
      throw Object.assign(new Error(result?.error || `${this.name} executor did not complete the turn`), { status: result?.status || "failed" });
    }

    return {
      runId,
      provider: this.name,
      placeholder: !this.executor || Boolean(result?.placeholder),
      spec,
      output: result?.output ?? "",
      sessionId: result?.sessionId ?? result?.threadId ?? resumeSessionId,
      metadata,
    };
  }
}

export class ClaudeCodeProviderAdapter extends FacultyProviderAdapter {
  constructor(options) {
    super("claude-code", options);
  }
}

export class CodexAppServerProviderAdapter extends FacultyProviderAdapter {
  constructor(options) {
    super("codex-app-server", options);
  }
}

/** Whatever provider and model the learner picked in the Faculty tab (the agent runtime decides). */
export class RuntimeProviderAdapter extends FacultyProviderAdapter {
  constructor(options) {
    super("runtime", options);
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
    case "runtime":
      return new RuntimeProviderAdapter(options);
    case "mock":
      return new MockProviderAdapter(options);
    default:
      throw new Error(
        `Unknown faculty provider "${providerName}" (expected: runtime, claude-code, codex-app-server, mock)`,
      );
  }
}
