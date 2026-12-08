// Persistent JSONL assignment ledger for faculty coordination:
// restart reconciliation, depth/cycle/budget/dedupe guards, event-driven waiting.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ensureDir } from "../config.mjs";

export const MAX_DEPTH = 2;
export const MAX_ASSIGNMENTS_PER_ROOT = 6;
export const MAX_CONCURRENT_WORK_PER_ROOT = 2;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const normText = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export class CoordinationError extends Error {
  constructor(status, message, code = "coordination_refused") {
    super(message);
    this.name = "CoordinationError";
    this.status = status;
    this.code = code;
  }
}

export class AssignmentLedger extends EventEmitter {
  constructor({ file, log = () => {} }) {
    super();
    this.file = file;
    this.log = log;
    this.records = new Map();
    this.setMaxListeners(100);
    if (file) {
      ensureDir(path.dirname(file));
      this.reload();
    }
  }

  reload() {
    if (!this.file || !fs.existsSync(this.file)) return;
    for (const line of fs.readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry?.id) this.records.set(entry.id, entry);
      } catch {
        // Ignore truncated trailing line after an unclean shutdown.
      }
    }
    const now = new Date().toISOString();
    for (const rec of this.records.values()) {
      if (!TERMINAL.has(rec.status)) {
        this.save({ ...rec, status: "failed", error: "The agent runtime restarted before this assignment finished.", finishedAt: now, updatedAt: now });
      }
    }
  }

  save(rec) {
    this.records.set(rec.id, rec);
    if (this.file) fs.appendFileSync(this.file, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
    this.emit("changed", rec);
    return rec;
  }

  get(id) {
    return this.records.get(id) || null;
  }

  list({ rootLane = null, requesterBot = null, unreported = false, activeOnly = false } = {}) {
    return [...this.records.values()]
      .filter((r) => (!rootLane || r.rootLane === rootLane) && (!requesterBot || r.requesterBot === requesterBot))
      .filter((r) => (!activeOnly || !TERMINAL.has(r.status)) && (!unreported || (TERMINAL.has(r.status) && !r.reported && !r.inlineDelivered)))
      .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  }

  enqueue({ bot, botLabel, mode, message, doneWhen = null, caller }) {
    if (mode !== "consult" && mode !== "work") throw new CoordinationError(422, "mode must be 'consult' or 'work'.");
    const cleanMessage = String(message || "").trim();
    if (!cleanMessage) throw new CoordinationError(422, "message is required.");
    if (caller.role === "consult") throw new CoordinationError(403, "Consultations are read-only leaves and cannot call other faculty bots.");
    if (mode === "work" && caller.role !== "dean") throw new CoordinationError(403, "Only the Dean of Faculty may assign work; course professors may only consult.");

    const nextDepth = (caller.depth || 0) + 1;
    if (nextDepth > MAX_DEPTH) throw new CoordinationError(422, `Delegation depth limit (${MAX_DEPTH}) reached.`);

    const ancestors = Array.isArray(caller.ancestors) ? caller.ancestors : [caller.botId];
    if (bot === caller.botId) throw new CoordinationError(422, `Refusing loop: ${bot} cannot coordinate itself.`);
    if (mode === "work" && ancestors.includes(bot)) throw new CoordinationError(422, `Refusing loop: ${bot} is already in the caller chain.`);

    const rootRunId = caller.rootRunId || caller.runId || "manual";
    const rootLane = caller.rootLane || "office-hours";
    const norm = normText(cleanMessage);

    for (const existing of this.records.values()) {
      if (!TERMINAL.has(existing.status) && existing.bot === bot && existing.mode === mode && existing.rootLane === rootLane && existing.normalizedMessage === norm) {
        return { assignment: existing, deduped: true };
      }
    }

    const rootItems = [...this.records.values()].filter((r) => r.rootRunId === rootRunId);
    if (rootItems.length >= MAX_ASSIGNMENTS_PER_ROOT) {
      throw new CoordinationError(429, `Too many faculty coordinations in one turn (limit ${MAX_ASSIGNMENTS_PER_ROOT}).`);
    }
    if (mode === "work" && rootItems.filter((r) => r.mode === "work" && !TERMINAL.has(r.status)).length >= MAX_CONCURRENT_WORK_PER_ROOT) {
      throw new CoordinationError(429, `At most ${MAX_CONCURRENT_WORK_PER_ROOT} concurrent course work assignments may run from one turn.`);
    }

    const now = new Date().toISOString();
    const assignment = this.save({
      id: `as_${crypto.randomBytes(6).toString("hex")}`,
      bot,
      botLabel: botLabel || bot,
      mode,
      message: cleanMessage.slice(0, 8000),
      normalizedMessage: norm,
      doneWhen: doneWhen ? String(doneWhen).trim().slice(0, 1000) : null,
      requesterBot: caller.botId,
      requesterLabel: caller.botLabel || caller.botId,
      rootRunId,
      rootLane,
      parentRunId: caller.runId || null,
      depth: nextDepth,
      ancestors: [...ancestors, bot],
      runId: null,
      status: "queued",
      summary: null,
      error: null,
      inlineDelivered: false,
      reported: false,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    });
    return { assignment, deduped: false };
  }

  attachRun(id, runId) {
    const rec = this.records.get(id);
    if (!rec || TERMINAL.has(rec.status)) return rec;
    return this.save({ ...rec, runId, status: "running", updatedAt: new Date().toISOString() });
  }

  complete(id, { status, summary = null, error = null }) {
    const rec = this.records.get(id);
    if (!rec || TERMINAL.has(rec.status)) return rec;
    const now = new Date().toISOString();
    const updated = this.save({
      ...rec,
      status: TERMINAL.has(status) ? status : "failed",
      summary: summary ? String(summary).trim().slice(0, 12_000) : null,
      error: error ? String(error).trim().slice(0, 2000) : null,
      updatedAt: now,
      finishedAt: now,
    });
    this.emit(`settled:${id}`, updated);
    return updated;
  }

  markInlineDelivered(id) {
    const rec = this.records.get(id);
    return !rec || rec.inlineDelivered ? rec : this.save({ ...rec, inlineDelivered: true, reported: true, updatedAt: new Date().toISOString() });
  }

  markReported(id) {
    const rec = this.records.get(id);
    return !rec || rec.reported ? rec : this.save({ ...rec, reported: true, updatedAt: new Date().toISOString() });
  }

  activeConsultsForParent(parentRunId) {
    return parentRunId
      ? [...this.records.values()].filter((r) => r.parentRunId === parentRunId && r.mode === "consult" && !TERMINAL.has(r.status))
      : [];
  }

  waitFor(id, timeoutMs) {
    const existing = this.records.get(id);
    if (!existing) return Promise.resolve(null);
    if (TERMINAL.has(existing.status)) return Promise.resolve({ assignment: existing, timedOut: false });
    return new Promise((resolve) => {
      const onSettled = (settled) => {
        clearTimeout(timer);
        resolve({ assignment: settled, timedOut: false });
      };
      const timer = setTimeout(() => {
        this.off(`settled:${id}`, onSettled);
        resolve({ assignment: this.records.get(id), timedOut: true });
      }, timeoutMs);
      this.once(`settled:${id}`, onSettled);
    });
  }

  publicView(r) {
    return {
      id: r.id,
      bot: r.bot,
      bot_label: r.botLabel,
      mode: r.mode,
      status: r.status,
      requester: r.requesterBot,
      summary: r.summary ? r.summary.slice(0, 600) : null,
      error: r.error || null,
      reported: !!r.reported,
      created_at: r.createdAt,
      finished_at: r.finishedAt,
    };
  }
}
