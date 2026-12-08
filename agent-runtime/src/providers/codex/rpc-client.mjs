// JSON-RPC 2.0 client for `codex app-server` over stdio (one JSON object per line).
// Same transport t3code's effect-codex-app-server drives: requests, responses,
// server notifications, and server-initiated requests (approvals, elicitations).
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import readline from "node:readline";

export class CodexRpcError extends Error {
  constructor(method, error) {
    super(`${method}: ${error?.message || "request failed"}`);
    this.name = "CodexRpcError";
    this.code = error?.code;
    this.data = error?.data;
  }
}

export class CodexAppServerClient extends EventEmitter {
  /**
   * @param {{binary: string, args?: string[], env?: NodeJS.ProcessEnv, cwd?: string, requestTimeoutMs?: number, log?: (line: string) => void}} options
   */
  constructor(options) {
    super();
    this.options = options;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.stderrTail = [];
    /** Answers server requests (approvals etc). Returns the JSON-RPC result. */
    this.serverRequestHandler = async (method) => {
      throw new Error(`unhandled server request ${method}`);
    };
  }

  start() {
    if (this.child) return;
    const child = spawn(this.options.binary, ["app-server", ...(this.options.args || [])], {
      env: this.options.env,
      cwd: this.options.cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.on("error", (error) => this.fail(error));
    // A write racing the child's exit raises EPIPE here; the exit handler reports it.
    child.stdin.on("error", (error) => this.options.log?.(`stdin: ${error.message}`));
    child.on("exit", (code, signal) => {
      this.fail(new Error(`codex app-server exited (${signal || code})${this.stderrSummary()}`));
      this.emit("exit", { code, signal });
    });
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.onLine(line));
    readline.createInterface({ input: child.stderr }).on("line", (line) => {
      this.stderrTail.push(line);
      if (this.stderrTail.length > 20) this.stderrTail.shift();
      this.options.log?.(line);
    });
  }

  stderrSummary() {
    const tail = this.stderrTail.slice(-3).join(" | ").trim();
    return tail ? `: ${tail}` : "";
  }

  onLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.options.log?.(`unparseable app-server line: ${line.slice(0, 200)}`);
      return;
    }
    if (message.id !== undefined && message.method) {
      this.answerServerRequest(message);
    } else if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new CodexRpcError(pending.method, message.error));
      else pending.resolve(message.result);
    } else if (message.method) {
      this.emit("notification", message.method, message.params || {});
    }
  }

  async answerServerRequest(message) {
    let reply;
    try {
      const result = await this.serverRequestHandler(message.method, message.params || {});
      reply = { jsonrpc: "2.0", id: message.id, result };
    } catch (error) {
      reply = { jsonrpc: "2.0", id: message.id, error: { code: -32603, message: error.message } };
    }
    if (this.closed) return;
    try {
      this.write(reply);
    } catch (error) {
      this.options.log?.(`could not answer ${message.method}: ${error.message}`);
    }
  }

  write(message) {
    if (!this.child || this.closed) throw new Error("codex app-server is not running");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method, params, { timeoutMs } = {}) {
    this.start();
    if (this.closed) return Promise.reject(new Error("codex app-server is not running"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs ?? this.options.requestTimeoutMs ?? 30_000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  fail(error) {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close() {
    this.fail(new Error("codex app-server closed"));
    if (this.child && this.child.exitCode === null) {
      this.child.stdin.end();
      this.child.kill("SIGTERM");
      const child = this.child;
      setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 2_000).unref();
    }
  }
}
