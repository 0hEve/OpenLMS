// HTTP API of the local agent runtime, on 127.0.0.1 only. Rails (and the
// faculty orchestrator) call it with the bearer token in tokens/agents.token;
// browsers never reach it directly.
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";

import { buildSandboxPolicy, SandboxError } from "./sandbox.mjs";
import { createCourseFeed } from "./course-feed.mjs";
import { facultyInstructions, openlmsMcpServer } from "./mcp.mjs";
import { findModel } from "./models.mjs";
import { effectiveEnabledModels, PROVIDER_IDS, resolveDreamSelection, resolveSelection } from "./settings-store.mjs";
import { UsageLimits } from "./usage-limits.mjs";
import { Resumer } from "./resumer.mjs";
import { FacultyNetwork } from "./faculty/network.mjs";
import { createMemoryKeeper } from "./faculty/memory-keeper.mjs";
import { createMissedWorkCheck } from "./faculty/missed-work.mjs";
import { createProfessors, ProfessorError } from "./faculty/professors.mjs";
import { CoordinationError, turnsOf } from "./faculty/assignments.mjs";
import { reportEnvelope } from "./faculty/envelope.mjs";
import { OpenLMSClient } from "../../mcp/src/client.mjs";

const MAX_BODY = 256 * 1024;
const TITLE_PROMPT =
  "You write titles for a learner's chats with their study Dean. Never answer the message. Reply with only a 3 to 8 word title, under 40 characters, naming its subject: no quotes or trailing punctuation.";
// A Dean thread in a professor's chat is named after the learner's request that led to it.
const RELAY_TITLE_PROMPT =
  "You write titles for threads in which a learner's study Dean passes the learner's request on to one course professor. Never answer or act on it. From the learner's words, name what they want from this professor: reply with only a 3 to 8 word title, under 40 characters, with no quotes or trailing punctuation.";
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

export function createAgentServer({ config, token, providers, settings, runs, usageLimits = null, memoryOptions = {}, professorOptions = {}, canvas = null, log = () => {} }) {
  const statusCache = new Map();
  // Canvas as the AI professor (tokens/professor.token), like the faculty's MCP server.
  const canvasClient = canvas || new OpenLMSClient({ baseUrl: config.webUrl, openlmsHome: config.openlmsHome });
  const limits = usageLimits || new UsageLimits(path.join(config.agentsHome, "usage-limits.json"));
  const resumer = new Resumer({ limits, settings, log });
  const whenUsageBack = (key, resume) => resumer.whenUsageBack(key, resume);
  const courseFeed = createCourseFeed({ webUrl: config.webUrl });
  let server;
  const getAgentsUrl = () => {
    const addr = server?.address?.();
    const port = typeof addr === "object" && addr?.port ? addr.port : config.port;
    return `http://${config.host}:${port}`;
  };
  const network = new FacultyNetwork({
    config,
    runs,
    startRunCallback: (body) => startRun(body),
    getAgentsUrl,
    continueBuild: (courseId) => professors.continueBuild(courseId),
    whenUsageBack,
    log,
  });
  const professors = createProfessors({ config, runs, startRun: (body) => startRun(body), cancelRun: (id) => cancelRunById(id), whenUsageBack, log, ...professorOptions });
  const dreamHour = () => settings.read().dreaming.hour;
  const missedWork = createMissedWorkCheck({
    professors,
    canvas: canvasClient,
    dreamHour,
    log,
  });
  const memoryKeeper = createMemoryKeeper({ config, runs, professors, missedWork, dreamHour, log, ...memoryOptions });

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
    // The saved dreaming model as its provider lists it ("claude-opus-5-5" is listed as "opus").
    const dreamer = findModel(list.find((p) => p.id === current.dreaming.provider)?.models, current.dreaming.model);
    if (dreamer) current.dreaming.model = dreamer.id;
    return {
      providers: list.map((p) => ({ ...p, enabledModels: effectiveEnabledModels(current, p.id, p.models) })),
      settings: current,
    };
  }

  function invalidate(id) {
    statusCache.delete(id);
  }

  /** Remember a provider running out of usage, or getting it back. */
  async function noteUsage(p, run, outcome) {
    if (outcome?.usageLimit) {
      let { resetsAt, message } = outcome.usageLimit;
      if (!resetsAt && typeof p.usage === "function") resetsAt = (await p.usage().catch(() => null))?.resetsAt ?? null;
      const limit = limits.record(p.id, { resetsAt, message });
      outcome.usageLimit = { provider: p.id, resetsAt: limit.resetsAt, message: limit.message };
      run.emit({ type: "usage.limit", ...outcome.usageLimit });
      log(`[usage] ${p.id} is out of usage until ${limit.resetsAt || "an unknown time"}`);
      // The learner's chats (office hours, a Professor tab) keep their turns in OpenLMS, which resumes them.
      if (isChatLane(run.lane)) whenUsageBack("chats", resumeChats);
    } else if (outcome?.status === "completed") {
      limits.clear(p.id);
      resumer.check();
    }
    return outcome;
  }

  const isChatLane = (lane) => typeof lane === "string" && (lane === "office-hours" || lane.startsWith("office-hours:") || /^course-\d+:chat(:|$)/.test(lane));

  /** Ask OpenLMS to resume the chat turns a usage limit cut off. Retries a few times while it is down. */
  async function resumeChats(attempt = 1) {
    try {
      const { resumed = [] } = (await canvasClient.post("/api/v1/openlms/faculty/resume", {})) || {};
      if (resumed.length) log(`[resume] OpenLMS resumed ${resumed.length} chat turn(s): ${resumed.join(", ")}`);
    } catch (error) {
      log(`[resume] OpenLMS could not resume chats (${error.message})`);
      if (attempt < 5) setTimeout(() => resumeChats(attempt + 1), attempt * 60_000).unref?.();
    }
  }

  /**
   * Whether the faculty's provider is out of usage, and if so the other
   * provider's enabled models when that one is signed in and has usage left.
   */
  async function usageOverview() {
    const current = settings.read();
    const provider = current.selection.provider;
    const limit = limits.get(provider);
    if (!limit) return { provider, limit: null, alternative: null };
    const otherId = PROVIDER_IDS.find((id) => id !== provider);
    return { provider, limit: { resetsAt: limit.resetsAt, message: limit.message }, alternative: await alternative(otherId, current) };
  }

  async function alternative(id, current) {
    const p = providers[id];
    if (!p || limits.get(id)) return null;
    const described = await describe(p);
    if (described.auth?.status !== "authenticated") return null;
    const enabled = effectiveEnabledModels(current, id, described.models);
    const models = described.models.filter((m) => enabled.includes(m.id));
    if (!models.length) return null;
    // Codex can say whether the account has usage left; Claude only says so when a turn hits the limit.
    if (typeof p.usage === "function") {
      const usage = await p.usage().catch((error) => {
        log(`[usage] reading ${id} usage failed: ${error.message}`);
        return null;
      });
      if (usage?.limited) {
        limits.record(id, { resetsAt: usage.resetsAt });
        return null;
      }
    }
    return {
      provider: id,
      models: models.map(({ id: modelId, displayName, efforts, defaultEffort }) => ({ id: modelId, displayName, efforts, defaultEffort })),
    };
  }

  async function startRun(body) {
    if (typeof body.prompt !== "string" || !body.prompt.trim()) throw new HttpError(422, "prompt is required");
    const current = settings.read();
    // Dreams run on the dreaming model, in a fresh session.
    const memory = body.memory === true;
    const p = provider(memory ? current.dreaming.provider : body.provider || current.selection.provider);
    // The model list lets the run honour Settings; without it (signed out) the selection stands.
    const models = await p.listModels().catch(() => null);
    const selection = memory ? resolveDreamSelection(current, models) : resolveSelection(current, body, models);

    let policy;
    let systemPrompt;
    let mcpServer;
    let lane;
    let pool = "work";
    let label;
    let sessionId = typeof body.sessionId === "string" ? body.sessionId : null;
    let runToken = null;
    let tokenCtx = null;
    let onFinish = null;
    let resolveSession = null;

    if (body.agent && typeof body.agent === "object") {
      let prepared;
      try {
        prepared = network.prepareAgentRun(body.agent, {
          materials: body.materials || body.readRoots || [],
          extraSystemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : "",
          label: typeof body.label === "string" ? body.label.slice(0, 200) : null,
          lane: typeof body.lane === "string" ? body.lane.slice(0, 120) : null,
          sessionId,
          providerId: p.id,
          memory,
        });
      } catch (error) {
        if (error instanceof SandboxError || error instanceof CoordinationError) {
          throw new HttpError(error.status || 422, error.message);
        }
        throw error;
      }
      policy = prepared.policy;
      systemPrompt = prepared.systemPrompt;
      lane = prepared.lane;
      pool = prepared.pool;
      label = prepared.label;
      sessionId = prepared.sessionId;
      resolveSession = prepared.resolveSession || null;
      onFinish = prepared.onFinish;

      const coord = body._coordination || null;
      tokenCtx = {
        runId: null,
        role: prepared.role,
        botId: prepared.botId,
        botLabel: prepared.botLabel,
        courseId: prepared.courseId,
        allowedReadRoots: policy.readRoots,
        rootRunId: coord?.rootRunId || null,
        rootLane: coord?.rootLane || lane,
        parentRunId: coord?.parentRunId || null,
        depth: coord?.depth || 0,
        ancestors: coord?.ancestors || [prepared.botId],
        assignmentId: coord?.assignmentId || null,
      };
      runToken = network.mintRunToken(tokenCtx);
      mcpServer = network.buildMcpForRun(policy, {
        role: prepared.role,
        scopedCourseId: prepared.scopedCourseId,
        runToken,
        lane,
      });
    } else {
      try {
        policy = buildSandboxPolicy(
          { workspace: body.workspace, readRoots: body.materials || body.readRoots || [], writeRoots: body.writeRoots || [] },
          config,
        );
      } catch (error) {
        if (error instanceof SandboxError) throw new HttpError(422, error.message);
        throw error;
      }
      systemPrompt = facultyInstructions(policy, typeof body.systemPrompt === "string" ? body.systemPrompt : "");
      // Legacy non-agent runs default to read-only MCP so they can never access
      // account-level or unscoped Canvas write tools.
      mcpServer = openlmsMcpServer(config, policy, { role: "consult" });
      lane = typeof body.lane === "string" ? body.lane.slice(0, 120) : null;
      label = typeof body.label === "string" ? body.label.slice(0, 200) : null;
    }

    const run = runs.start(
      {
        provider: p.id,
        model: selection.model,
        effort: selection.effort,
        lane,
        pool,
        label,
        memory,
        workspace: policy.workspace,
      },
      (r) =>
        p
          .runTurn(r, {
            prompt: body.prompt,
            model: selection.model,
            effort: selection.effort,
            policy,
            mcpServer,
            systemPrompt,
            sessionId: resolveSession ? resolveSession() : sessionId,
          })
          .then((outcome) => noteUsage(p, r, outcome)),
    );

    if (tokenCtx) {
      tokenCtx.runId = run.id;
      if (!tokenCtx.rootRunId) tokenCtx.rootRunId = run.id;
    }
    const cleanup = () => {
      network.revokeRunToken(runToken);
      if (onFinish) onFinish(run);
    };
    if (run.finished) cleanup();
    else run.once("finished", cleanup);

    return run;
  }

  async function cancelRunById(runId) {
    const run = runs.get(runId);
    if (!run) return null;
    run.cancelRequested = true;
    if (run.status === "running") await providers[run.provider].interrupt(run);
    // Cancel in-flight consults spawned by this run; durable work keeps running.
    for (const consult of network.ledger.activeConsultsForParent(run.id)) {
      if (consult.runId) {
        const child = runs.get(consult.runId);
        if (child && !child.finished) {
          child.cancelRequested = true;
          if (child.status === "running") await providers[child.provider].interrupt(child);
        }
      }
    }
    return run;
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

    // Loopback only, from a server or MCP process. A browser page that
    // guessed the port still fails: it sends an Origin and has no token.
    const host = (req.headers.host || "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) throw new HttpError(403, "forbidden host");

    // The one stream a browser page may open: the sidebar's course-change events.
    // They carry no data, and only OpenLMS's own pages may read them.
    if (method === "GET" && url.pathname === "/events/courses") {
      if (!courseFeed.allows(req.headers.origin)) throw new HttpError(403, "origin not allowed");
      return courseFeed.subscribe(req, res);
    }
    if (req.headers.origin) throw new HttpError(403, "browser requests are not accepted");

    const isAdminToken = tokenMatches(token, req.headers.authorization);
    const runCtx = isAdminToken ? null : network.resolveRunToken(req.headers.authorization);

    // Faculty network endpoints accept per-run tokens (from MCP) or admin token (from Rails).
    if (parts[0] === "faculty") {
      if (!isAdminToken && !runCtx) throw new HttpError(401, "missing or invalid token");
      try {
        if (parts[1] === "roster" && method === "GET" && parts.length === 2) {
          return send(res, 200, network.roster({ callerCtx: runCtx }));
        }
        if (parts[1] === "courses" && method === "POST" && parts.length === 2) {
          const body = await readJson(req);
          return send(res, 201, await network.openCourse(body, runCtx));
        }
        // The Dean dropped or completed a course: retire its professor and stop its work.
        if (parts[1] === "courses" && method === "POST" && parts.length === 4 && parts[3] === "close") {
          const closed = network.closeCourse(parts[2], await readJson(req), runCtx);
          if (closed.bot) {
            for (const rec of network.ledger.list({ activeOnly: true }).filter((r) => r.bot === closed.bot && r.runId !== runCtx?.runId)) {
              if (rec.runId) await cancelRunById(rec.runId);
              network.ledger.complete(rec.id, { status: "cancelled", error: `Course ${closed.closed_as}.` });
            }
            for (const run of runs.list()) {
              if (run.id !== runCtx?.runId && !run.finishedAt && (run.lane === closed.bot || run.lane === `${closed.bot}:events`)) await cancelRunById(run.id);
            }
          }
          return send(res, 200, closed);
        }
        if (parts[1] === "courses" && method === "PATCH" && parts.length === 3) {
          return send(res, 200, network.renameCourse(parts[2], await readJson(req), runCtx));
        }
        // Canvas events for a course's professor. Rails sends these, never an agent.
        if (parts[1] === "courses" && method === "POST" && parts.length === 4 && parts[3] === "events") {
          if (!isAdminToken) throw new HttpError(403, "admin token required");
          return send(res, 202, professors.dispatch(parts[2], await readJson(req)));
        }
        if (parts[1] === "coordinate" && method === "POST" && parts.length === 2) {
          const body = await readJson(req);
          const uniqueRoot = `admin_${crypto.randomUUID()}`;
          const caller = runCtx || {
            role: "dean",
            botId: "dean",
            botLabel: "Dean of Faculty",
            runId: uniqueRoot,
            rootRunId: uniqueRoot,
            rootLane: "office-hours",
            depth: 0,
            ancestors: ["dean"],
          };
          return send(res, 200, await network.coordinate(body, caller));
        }
        if (parts[1] === "ask-dean" && method === "POST" && parts.length === 2) {
          return send(res, 200, network.askDean(await readJson(req), runCtx));
        }
        if (parts[1] === "course" && (method === "PATCH" || method === "PUT") && parts.length === 2) {
          if (!runCtx) throw new HttpError(403, "course updates require a course run token");
          const body = await readJson(req);
          return send(res, 200, network.updateCourseState(body, runCtx));
        }
        if (parts[1] === "assignments") {
          if (method === "GET" && parts.length === 2) {
            if (!isAdminToken) throw new HttpError(403, "admin token required");
            const rootLane = url.searchParams.get("root") || null;
            const requesterBot = url.searchParams.get("requester") || null;
            const bot = url.searchParams.get("bot") || null;
            const unreported = url.searchParams.get("unreported") === "1";
            const activeOnly = url.searchParams.get("active") === "1";
            const items = network.ledger.list({ rootLane, requesterBot, bot, unreported, activeOnly }).map((r) => ({
              ...network.ledger.publicView(r),
              // The whole exchange, for the professor's chat (requested by bot only: it can be long).
              ...(bot ? { turns: turnsOf(r) } : {}),
              envelope: reportEnvelope({
                from: `${r.botLabel} (bot)`,
                assignmentId: r.id,
                mode: r.mode,
                status: r.status,
                summary: r.summary,
                error: r.error,
              }),
            }));
            return send(res, 200, { assignments: items });
          }
          if (method === "POST" && parts.length === 4 && parts[3] === "reported") {
            if (!isAdminToken) throw new HttpError(403, "admin token required");
            const rec = network.ledger.markReported(parts[2]);
            if (!rec) throw new HttpError(404, "assignment not found");
            return send(res, 200, { assignment: network.ledger.publicView(rec) });
          }
          if (method === "POST" && parts.length === 4 && parts[3] === "cancel") {
            if (!isAdminToken && runCtx?.role !== "dean") throw new HttpError(403, "only the Dean may cancel assignments");
            const rec = network.ledger.get(parts[2]);
            if (!rec) throw new HttpError(404, "assignment not found");
            if (rec.runId) await cancelRunById(rec.runId);
            const cancelled = network.ledger.complete(rec.id, { status: "cancelled", error: "Cancelled by Dean." });
            return send(res, 200, { assignment: network.ledger.publicView(cancelled) });
          }
        }
      } catch (error) {
        if (error instanceof SandboxError || error instanceof CoordinationError || error instanceof ProfessorError) {
          throw new HttpError(error.status || 422, error.message);
        }
        throw error;
      }
      throw new HttpError(404, "not found");
    }

    if (!isAdminToken) throw new HttpError(401, "missing or invalid token");

    // Rails: the learner's course list changed.
    if (method === "POST" && url.pathname === "/events/courses") return send(res, 200, { pages: courseFeed.notify() });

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

    // A short title for an office-hours thread: GPT Luna, else Claude Haiku, at low effort. With
    // `professor`, `text` is the learner's request the Dean relayed to that professor as `relayed`.
    if (parts[0] === "titles" && method === "POST" && parts.length === 1) {
      const { text, professor, relayed } = await readJson(req);
      if (typeof text !== "string" || !text.trim()) throw new HttpError(422, "text is required");
      const relay = typeof professor === "string" && professor.trim() ? professor.trim().slice(0, 200) : null;
      const system = relay ? RELAY_TITLE_PROMPT : TITLE_PROMPT;
      const prompt = relay
        ? [
            "Title this thread. Do not answer it.",
            `<learner_request>\n${text.slice(0, 4000)}\n</learner_request>`,
            `<professor>${relay}</professor>`,
            typeof relayed === "string" && relayed.trim() && `<dean_to_professor>\n${relayed.slice(0, 2000)}\n</dean_to_professor>`,
          ]
            .filter(Boolean)
            .join("\n")
        : `Title this message. Do not answer it.\n<message>\n${text.slice(0, 4000)}\n</message>`;
      for (const [id, model] of [["openai", "gpt-6-luna"], ["anthropic", "claude-haiku-5-5"]]) {
        try {
          const title = await providers[id].generateText({ system, prompt, model, effort: "low" });
          if (title.trim()) return send(res, 200, { title: title.trim().split("\n")[0].replace(/^["'*\s]+|["'*.\s]+$/g, "").slice(0, 60) });
        } catch (error) {
          log(`[titles] ${model}: ${error.message}`);
        }
      }
      return send(res, 200, { title: null });
    }

    // The banner shown while the faculty's provider is out of usage.
    if (method === "GET" && url.pathname === "/usage") return send(res, 200, await usageOverview());

    if (parts[0] === "settings" && parts.length === 1) {
      if (method === "GET") return send(res, 200, settings.read());
      if (method === "PATCH" || method === "PUT") {
        const body = await readJson(req);
        const saved = settings.update(body);
        // A switch to a provider with usage resumes interrupted work now.
        if (body.selection) resumer.check();
        return send(res, 200, saved);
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
        await cancelRunById(run.id);
        return send(res, 202, run.toJSON());
      }
    }

    throw new HttpError(404, "not found");
  }

  server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      const status = error.status && error.status >= 400 && error.status < 600 ? error.status : 500;
      if (status >= 500) log(`[http] ${req.method} ${req.url}: ${error.stack || error.message}`);
      if (!res.headersSent) send(res, status, { error: error.message });
      else res.end();
    });
  });
  server.memoryKeeper = memoryKeeper;
  server.missedWork = missedWork;
  server.professors = professors;
  server.usageLimits = limits;
  server.resumer = resumer;
  /** At startup: work a usage limit paused before the last quit. */
  server.resumeInterrupted = () => {
    network.resumePaused();
    whenUsageBack("chats", resumeChats);
  };
  return server;
}
