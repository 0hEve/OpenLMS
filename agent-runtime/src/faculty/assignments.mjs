// Persistent assignment ledger for faculty-to-faculty coordination, modeled on
// OpenMausBot's runtime-contract.md (append-only JSONL, restart reconciliation,
// depth/cycle/budget guards, and event-driven waiting).
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ensureDir } from "../config.mjs";

export const MAX_DEPTH = 2;
export const MAX_ASSIGNMENTS_PER_ROOT = 6;
export const MAX_CONCURRENT_WORK_PER_ROOT = 2;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export class CoordinationError extends Error {
  constructor(status, message, code = "coordination_refused") {
    super(message);
    this.name = "CoordinationError";
    this.status = status;
    this.code = code;
  }
}

function normalizeMessage(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export class AssignmentLedger extends EventEmitter {
  constructor({ file, log = () => {} }) {
    super();
    this.file = file;
    this.log = log;
    this.records = new Map();
    this.setMaxListeners(100);
    if (this.file) {
      ensureDir(path.dirname(this.file));
      this.reload();
    }
  }

  reload() {
    if (!this.file || !fs.existsSync(this.file)) return;
    const raw = fs.readFileSync(this.file, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed);
        if (entry?.id) this.records.set(entry.id, entry);
      } catch {
        // Ignore partial trailing line after an unclean shutdown.
      }
    }
    // Reconcile runs interrupted by a runtime restart (§5 of runtime-contract.md).
    const now = new Date().toISOString();
    for (const rec of this.records.values()) {
      if (!TERMINAL.has(rec.status)) {
        const reconciled = {
          ...rec,
          status: "failed",
          error: "The agent runtime restarted before this assignment finished.",
          finishedAt: now,
          updatedAt: now,
        };
        this.records.set(rec.id, reconciled);
        this.append(reconciled);
      }
    }
  }

  append(record) {
    if (!this.file) return;
    fs.appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  }

  get(id) {
    return this.records.get(id) || null;
  }

  list({ rootLane = null, requesterBot = null, unreported = false, activeOnly = false } = {}) {
    let items = [...this.records.values()];
    if (rootLane) items = items.filter((r) => r.rootLane === rootLane);
    if (requesterBot) items = items.filter((r) => r.requesterBot === requesterBot);
    if (activeOnly) items = items.filter((r) => !TERMINAL.has(r.status));
    if (unreported) {
      items = items.filter((r) => TERMINAL.has(r.status) && !r.reported && !r.inlineDelivered);
    }
    return items.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  }

  /**
   * Validate guards and create (or dedupe) an assignment record.
   * Returns { assignment, deduped }.
   */
  enqueue({
    bot,
    botLabel,
    mode,
    message,
    doneWhen = null,
    caller,
  }) {
    if (mode !== "consult" && mode !== "work") {
      throw new CoordinationError(422, "mode must be 'consult' or 'work'.");
    }
    const cleanMessage = String(message || "").trim();
    if (!cleanMessage) {
      throw new CoordinationError(422, "message is required.");
    }
    if (caller.role === "consult") {
      throw new CoordinationError(403, "Consultations are read-only leaves and cannot call other faculty bots.");
    }
    if (mode === "work" && caller.role !== "dean") {
      throw new CoordinationError(403, "Only the Dean of Faculty may assign work; course professors may only consult.");
    }
    const nextDepth = (caller.depth || 0) + 1;
    if (nextDepth > MAX_DEPTH) {
      throw new CoordinationError(422, `Delegation depth limit (${MAX_DEPTH}) reached.`);
    }
    const ancestors = Array.isArray(caller.ancestors) ? caller.ancestors : [caller.botId];
    if (bot === caller.botId) {
      throw new CoordinationError(422, `Refusing loop: ${bot} cannot coordinate itself.`);
    }
    // Consults are read-only leaves (cannot delegate further), so a course
    // professor may consult the Dean even though the Dean started its work run.
    if (mode === "work" && ancestors.includes(bot)) {
      throw new CoordinationError(422, `Refusing loop: ${bot} is already in the caller chain.`);
    }

    const rootRunId = caller.rootRunId || caller.runId || "manual";
    const rootLane = caller.rootLane || "office-hours";
    const norm = normalizeMessage(cleanMessage);

    // Dedupe identical active (bot, mode, message) under the same root.
    for (const existing of this.records.values()) {
      if (
        !TERMINAL.has(existing.status) &&
        existing.bot === bot &&
        existing.mode === mode &&
        existing.rootLane === rootLane &&
        existing.normalizedMessage === norm
      ) {
        return { assignment: existing, deduped: true };
      }
    }

    // Per-root budgets.
    const rootItems = [...this.records.values()].filter((r) => r.rootRunId === rootRunId);
    if (rootItems.length >= MAX_ASSIGNMENTS_PER_ROOT) {
      throw new CoordinationError(
        429,
        `Too many faculty coordinations in one turn (limit ${MAX_ASSIGNMENTS_PER_ROOT}). Wait for current work to finish.`,
      );
    }
    if (mode === "work") {
      const activeWork = rootItems.filter((r) => r.mode === "work" && !TERMINAL.has(r.status));
      if (activeWork.length >= MAX_CONCURRENT_WORK_PER_ROOT) {
        throw new CoordinationError(
          429,
          `At most ${MAX_CONCURRENT_WORK_PER_ROOT} concurrent course work assignments may run from one turn.`,
        );
      }
    }

    const now = new Date().toISOString();
    const assignment = {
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
    };
    this.records.set(assignment.id, assignment);
    this.append(assignment);
    this.emit("changed", assignment);
    return { assignment, deduped: false };
  }

  attachRun(id, runId) {
    const rec = this.records.get(id);
    if (!rec || TERMINAL.has(rec.status)) return rec;
    const updated = { ...rec, runId, status: "running", updatedAt: new Date().toISOString() };
    this.records.set(id, updated);
    this.append(updated);
    this.emit("changed", updated);
    return updated;
  }

  complete(id, { status, summary = null, error = null }) {
    const rec = this.records.get(id);
    if (!rec || TERMINAL.has(rec.status)) return rec;
    const now = new Date().toISOString();
    const updated = {
      ...rec,
      status: TERMINAL.has(status) ? status : "failed",
      summary: summary ? String(summary).trim().slice(0, 12_000) : null,
      error: error ? String(error).trim().slice(0, 2000) : null,
      updatedAt: now,
      finishedAt: now,
    };
    this.records.set(id, updated);
    this.append(updated);
    this.emit("changed", updated);
    this.emit(`settled:${id}`, updated);
    return updated;
  }

  markInlineDelivered(id) {
    const rec = this.records.get(id);
    if (!rec || rec.inlineDelivered) return rec;
    const updated = { ...rec, inlineDelivered: true, reported: true, updatedAt: new Date().toISOString() };
    this.records.set(id, updated);
    this.append(updated);
    return updated;
  }

  markReported(id) {
    const rec = this.records.get(id);
    if (!rec) return null;
    if (rec.reported) return rec;
    const updated = { ...rec, reported: true, updatedAt: new Date().toISOString() };
    this.records.set(id, updated);
    this.append(updated);
    this.emit("changed", updated);
    return updated;
  }

  activeConsultsForParent(parentRunId) {
    if (!parentRunId) return [];
    return [...this.records.values()].filter(
      (r) => r.parentRunId === parentRunId && r.mode === "consult" && !TERMINAL.has(r.status),
    );
  }

  /** Wait event-driven (no polling) until an assignment settles or timeout elapses. */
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

  publicView(rec) {
    return {
      id: rec.id,
      bot: rec.bot,
      bot_label: rec.botLabel,
      mode: rec.mode,
      status: rec.status,
      requester: rec.requesterBot,
      summary: rec.summary ? rec.summary.slice(0, 600) : null,
      error: rec.error || null,
      reported: !!rec.reported,
      created_at: rec.createdAt,
      finished_at: rec.finishedAt,
    };
  }
}
