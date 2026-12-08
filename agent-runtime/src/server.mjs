// HTTP API of the local agent runtime, on 127.0.0.1 only. Rails (and the
// faculty orchestrator) call it with the bearer token in tokens/agents.token;
// browsers never reach it directly.
import crypto from "node:crypto";
import http from "node:http";

import { buildSandboxPolicy, SandboxError } from "./sandbox.mjs";
import { facultyInstructions, openlmsMcpServer } from "./mcp.mjs";
import { effectiveEnabledModels, PROVIDER_IDS, resolveSelection } from "./settings-store.mjs";

const MAX_BODY = 256 * 1024;
const STATUS_TTL_MS = 30_000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "request body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    throw new HttpError(400, "body must be a JSON object");
  }
}

function tokenMatches(expected, header) {
  const match = /^Bearer\s+(\S+)$/i.exec(header || "");
  if (!match) return false;
  const a = Buffer.from(match[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createAgentServer({ config, token, providers, settings, runs, log = () => {} }) {
  const statusCache = new Map();

  function provider(id) {
    const found = providers[id];
    if (!found) throw new HttpError(404, `unknown provider ${id}`);
    return found;
  }

  async function describe(p, { fresh = false } = {}) {
    const cached = statusCache.get(p.id);
    if (!fresh && cached && Date.now() - cached.at < STATUS_TTL_MS) return cached.value;
    const status = await p.status().catch((error) => ({ installed: false, auth: { status: "unknown" }, error: error.message }));
    let models = [];
    let modelsError = null;
    if (status.installed) {
      try {
        models = await p.listModels({ refresh: fresh });
      } catch (error) {
        modelsError = error.message;
      }
    }
    const value = {
      id: p.id,
      label: p.label,
      harness: p.harness,
      ...status,
      models,
      modelsError,
    };
    statusCache.set(p.id, { at: Date.now(), value });
    return value;
  }

  async function overview({ fresh = false } = {}) {
    const current = settings.read();
    const list = await Promise.all(PROVIDER_IDS.map((id) => describe(providers[id], { fresh })));
    return {
      providers: list.map((p) => ({ ...p, enabledModels: effectiveEnabledModels(current, p.id, p.models) })),
      settings: current,
    };
  }

  function invalidate(id) {
    statusCache.delete(id);
  }

  async function startRun(body) {
    if (typeof body.prompt !== "string" || !body.prompt.trim()) throw new HttpError(422, "prompt is required");
    const current = settings.read();
    const p = provider(body.provider || current.selection.provider);
    // The model list lets the run honour Settings; without it (signed out) the selection stands.
    const models = await p.listModels().catch(() => null);
    const selection = resolveSelection(current, body, models);
    let policy;
    try {
      policy = buildSandboxPolicy(
        { workspace: body.workspace, readRoots: body.materials || body.readRoots || [], writeRoots: body.writeRoots || [] },
        config,
      );
    } catch (error) {
      if (error instanceof SandboxError) throw new HttpError(422, error.message);
      throw error;
    }
    const systemPrompt = facultyInstructions(policy, typeof body.systemPrompt === "string" ? body.systemPrompt : "");
    const mcpServer = openlmsMcpServer(config, policy);
    return runs.start(
      {
        provider: p.id,
        model: selection.model,
        effort: selection.effort,
        lane: typeof body.lane === "string" ? body.lane.slice(0, 120) : null,
        label: typeof body.label === "string" ? body.label.slice(0, 200) : null,
        workspace: policy.workspace,
      },
      (run) =>
        p.runTurn(run, {
          prompt: body.prompt,
          model: selection.model,
          effort: selection.effort,
          policy,
          mcpServer,
          systemPrompt,
          sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
        }),
    );
  }

  function stream(req, res, run, after) {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const write = (event) => res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    for (const event of run.events) if (event.seq > after) write(event);
    if (run.finished) {
      res.end();
      return;
    }
    const onEvent = (event) => write(event);
    const onFinished = () => {
      cleanup();
      res.end();
    };
    const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
    const cleanup = () => {
      clearInterval(heartbeat);
      run.off("event", onEvent);
      run.off("finished", onFinished);
    };
    run.on("event", onEvent);
    run.on("finished", onFinished);
    req.on("close", cleanup);
  }

  async function route(req, res) {
    const url = new URL(req.url, `http://${config.host}`);
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method;

    if (method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, version: "0.1.0" });

    // Loopback only, from a server, with the token. A browser page that
    // guessed the port still fails: it sends an Origin and has no token.
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) throw new HttpError(403, "forbidden host");
    if (req.headers.origin) throw new HttpError(403, "browser requests are not accepted");
    if (!tokenMatches(token, req.headers.authorization)) throw new HttpError(401, "missing or invalid token");

    const fresh = url.searchParams.get("fresh") === "1";

    if (parts[0] === "providers") {
      if (method === "GET" && parts.length === 1) return send(res, 200, await overview({ fresh }));
      const p = provider(parts[1]);
      if (method === "GET" && parts.length === 2) {
        const current = settings.read();
        const described = await describe(p, { fresh });
        return send(res, 200, { ...described, enabledModels: effectiveEnabledModels(current, p.id, described.models) });
      }
      if (parts[2] === "login") {
        if (method === "POST" && parts.length === 3) {
          const body = await readJson(req);
          const flow = await p.startLogin({ method: body.method, apiKey: body.apiKey });
          invalidate(p.id);
          return send(res, 200, flow);
        }
        if (method === "POST" && parts[3] === "cancel") {
          await p.cancelLogin();
          return send(res, 200, { ok: true });
        }
        if (method === "GET" && parts.length === 4) {
          const flow = p.getLogin(parts[3]);
          if (!flow) throw new HttpError(404, "sign-in not found");
          if (flow.phase !== "waiting") invalidate(p.id);
          return send(res, 200, flow);
        }
        if (method === "POST" && parts[4] === "code") {
          if (typeof p.submitLoginCode !== "function") throw new HttpError(404, "this provider does not take a code");
          const body = await readJson(req);
          return send(res, 200, p.submitLoginCode(parts[3], body.code));
        }
      }
      if (method === "POST" && parts[2] === "logout") {
        await p.logout();
        invalidate(p.id);
        return send(res, 200, { ok: true });
      }
    }

    if (parts[0] === "settings" && parts.length === 1) {
      if (method === "GET") return send(res, 200, settings.read());
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson(req);
        return send(res, 200, settings.update(body));
      }
    }

    if (parts[0] === "runs") {
      if (method === "GET" && parts.length === 1) return send(res, 200, { runs: runs.list() });
      if (method === "POST" && parts.length === 1) {
        const run = await startRun(await readJson(req));
        return send(res, 202, run.toJSON());
      }
      const run = runs.get(parts[1]);
      if (!run) throw new HttpError(404, "run not found");
      if (method === "GET" && parts.length === 2) {
        const after = Number(url.searchParams.get("after") || 0);
        const body = run.toJSON();
        if (url.searchParams.get("events") === "1") body.events = run.events.filter((e) => e.seq > after);
        return send(res, 200, body);
      }
      if (method === "GET" && parts[2] === "stream") return stream(req, res, run, Number(url.searchParams.get("after") || 0));
      if (method === "POST" && parts[2] === "cancel") {
        run.cancelRequested = true;
        if (run.status === "running") await providers[run.provider].interrupt(run);
        return send(res, 202, run.toJSON());
      }
    }

    throw new HttpError(404, "not found");
  }

  return http.createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
      if (status >= 500) log(`[http] ${req.method} ${req.url}: ${error.stack || error.message}`);
      if (!res.headersSent) send(res, status, { error: error.message });
      else res.end();
    });
  });
}
