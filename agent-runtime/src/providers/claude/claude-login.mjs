// Signs Claude Code in from OpenLMS Settings, following OpenMausBot's relay:
// the unmodified `claude auth login` runs with pipes, we show only its
// sign-in link, a pasted code goes to its stdin, and `claude auth status
// --json` confirms. No OAuth client code lives here: Anthropic permits an end
// user signing in to the unmodified binary, not apps that broker claude.ai
// credentials themselves.
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { stripVTControlCharacters, promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SIGN_IN_HOSTS = ["claude.com", "claude.ai", "console.anthropic.com", "platform.claude.com", "anthropic.com"];
const FLOW_LIFETIME_MS = 15 * 60_000;

export function claudeSignInLink(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const trusted = SIGN_IN_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    return url.protocol === "https:" && trusted && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** The first trusted sign-in link in the CLI's output. */
export function findSignInLink(output) {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const match = /(https:\/\/\S+)/.exec(line.trim());
    const link = match ? claudeSignInLink(match[1].replace(/[),.;]+$/, "")) : null;
    if (link) return link;
  }
  return null;
}

/** What Anthropic's page shows after sign-in: a code, sometimes with `#state`. */
export function claudeLoginCode(value) {
  const code = String(value || "").trim();
  return /^[A-Za-z0-9_\-#.:]{8,1024}$/.test(code) && !/^\d{1,8}$/.test(code) ? code : null;
}

export async function claudeAuthStatus(cli, env) {
  try {
    const { stdout } = await execFileAsync(cli, ["auth", "status", "--json"], { env, timeout: 15_000 });
    const parsed = JSON.parse(stdout);
    return {
      status: parsed.loggedIn ? "authenticated" : "unauthenticated",
      method: parsed.authMethod || null,
      email: parsed.email || null,
      plan: parsed.subscriptionType || parsed.planTier || null,
      organization: parsed.orgName || null,
      expiresAt: parsed.loginExpiresAt || null,
    };
  } catch (error) {
    // `auth status` exits non-zero when signed out but still prints JSON.
    const stdout = error?.stdout;
    if (stdout) {
      try {
        const parsed = JSON.parse(stdout);
        if (parsed.loggedIn === false) return { status: "unauthenticated", method: null };
      } catch {
        // fall through
      }
    }
    return { status: "unknown", error: error.message };
  }
}

export class ClaudeLoginController {
  constructor({ cli, env }) {
    this.cli = cli;
    this.env = env;
    this.flow = null;
  }

  /** @param {"claudeai" | "console"} method */
  start(method = "claudeai") {
    const current = this.flow;
    if (current?.phase === "waiting") {
      // Re-opening Settings resumes the same sign-in; picking the other method replaces it.
      if (current.method === method && current.authUrl) return Promise.resolve(this.publicFlow());
      this.finish(current, "cancelled", "Sign-in cancelled.");
    }
    const args = ["auth", "login", method === "console" ? "--console" : "--claudeai"];
    const child = spawn(this.cli(), args, { env: this.env(), stdio: ["pipe", "pipe", "pipe"] });
    // A code written as the CLI exits raises EPIPE; the exit handler reports the outcome.
    child.stdin.on("error", () => {});
    const flow = {
      flowId: crypto.randomUUID(),
      method,
      phase: "waiting",
      authUrl: null,
      needsCode: true,
      codeSent: false,
      error: null,
      output: "",
      child,
      exited: false,
      timers: [],
      settle: null,
      expiresAt: new Date(Date.now() + FLOW_LIFETIME_MS).toISOString(),
    };
    this.flow = flow;
    const expiry = setTimeout(() => this.finish(flow, "expired", "This sign-in link expired. Start again."), FLOW_LIFETIME_MS);
    expiry.unref();
    flow.timers.push(expiry);

    return new Promise((resolve, reject) => {
      let settled = false;
      // Settles the POST /login request once: with the link, or with why there is none.
      flow.settle = (error) => {
        if (settled) return;
        settled = true;
        if (error && !flow.authUrl && flow.phase !== "succeeded") reject(error);
        else resolve(this.publicFlow(flow));
      };
      const startup = setTimeout(() => {
        this.finish(flow, "failed", "Claude Code did not show a sign-in link in time.");
      }, 30_000);
      startup.unref();
      flow.timers.push(startup);
      const onData = (chunk) => {
        if (flow.output.length < 32_768) flow.output += chunk.toString();
        if (!flow.authUrl) {
          const link = findSignInLink(flow.output);
          if (link) {
            flow.authUrl = link;
            clearTimeout(startup);
            flow.settle();
          }
        }
        if (flow.codeSent && /invalid|error|failed/i.test(chunk.toString())) flow.lastMessage = stripVTControlCharacters(chunk.toString()).trim().slice(0, 300);
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("error", (error) => this.finish(flow, "failed", error.message));
      child.on("exit", async (code) => {
        flow.exited = true;
        if (flow.phase !== "waiting") return;
        // The CLI also completes on its own when the browser hands the code to
        // its local callback, so a clean exit is confirmed against auth status.
        const status = await claudeAuthStatus(this.cli(), this.env());
        if (code === 0 && status.status === "authenticated") this.finish(flow, "succeeded");
        else this.finish(flow, "failed", flow.lastMessage || (flow.authUrl ? "Claude Code did not finish signing in." : "Claude Code exited before showing a sign-in link."));
      });
    });
  }

  submitCode(flowId, pasted) {
    const flow = this.flow;
    if (!flow || flow.flowId !== flowId || flow.phase !== "waiting" || flow.exited || flow.child.stdin.destroyed) {
      throw Object.assign(new Error("This sign-in is no longer available. Start again."), { status: 409 });
    }
    const code = claudeLoginCode(pasted);
    if (!code) {
      throw Object.assign(new Error("That is not the code from Claude's page. Copy the full code Claude shows after you authorize."), { status: 422 });
    }
    if (flow.codeSent) throw Object.assign(new Error("A code was already sent. Wait for the result."), { status: 409 });
    flow.codeSent = true;
    flow.child.stdin.write(`${code}\n`);
    return this.publicFlow();
  }

  get(flowId) {
    if (!this.flow || this.flow.flowId !== flowId) return null;
    return this.publicFlow();
  }

  cancel() {
    if (this.flow?.phase === "waiting") this.finish(this.flow, "cancelled", "Sign-in cancelled.");
  }

  finish(flow, phase, error = null) {
    if (flow.phase !== "waiting") return;
    flow.phase = phase;
    flow.error = error;
    flow.output = "";
    for (const timer of flow.timers) clearTimeout(timer);
    flow.timers = [];
    if (flow.child && flow.child.exitCode === null) {
      flow.child.kill("SIGTERM");
    }
    flow.settle?.(
      phase === "succeeded"
        ? null
        : Object.assign(new Error(error || "Sign-in did not start."), { status: phase === "cancelled" ? 409 : 502 }),
    );
  }

  publicFlow(flow = this.flow) {
    const { flowId, method, phase, authUrl, needsCode, codeSent, error, expiresAt } = flow;
    return { flowId, method, phase, authUrl, needsCode, codeSent, error, expiresAt };
  }

  async logout() {
    this.cancel();
    await execFileAsync(this.cli(), ["auth", "logout"], { env: this.env(), timeout: 15_000 });
  }
}
