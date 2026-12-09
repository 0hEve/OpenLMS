// Agent runs: one turn of one provider in one sandbox. Events are normalised
// across providers, kept in memory for live streaming (SSE), and appended to
// OPENLMS_HOME/agents/runs/<id>.jsonl as the raw transcript course memory
// can later consolidate.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ensureDir } from "./config.mjs";

const MAX_EVENTS_IN_MEMORY = 2_000;
const MAX_FINISHED_RUNS = 50;

export class Run extends EventEmitter {
  constructor({ provider, model, effort, lane, label, workspace, memory = false, transcriptDir }) {
    super();
    this.id = `run_${crypto.randomUUID()}`;
    this.provider = provider;
    this.model = model;
    this.effort = effort;
    this.lane = lane || null;
    this.label = label || null;
    // Memory upkeep (a dream or compaction): it gives way to live work.
    this.memory = Boolean(memory);
    this.workspace = workspace;
    this.status = "queued";
    this.sessionId = null;
    this.error = null;
    this.result = null;
    this.createdAt = new Date().toISOString();
    this.startedAt = null;
    this.finishedAt = null;
    this.events = [];
    this.seq = 0;
    this.cancelRequested = false;
    this.text = "";
    this.transcript = transcriptDir ? path.join(transcriptDir, `${this.id}.jsonl`) : null;
    this.setMaxListeners(50);
  }

  emit(eventOrName, ...rest) {
    if (typeof eventOrName === "string") return super.emit(eventOrName, ...rest);
    const event = { seq: ++this.seq, at: new Date().toISOString(), ...eventOrName };
    if (event.type === "session" && event.sessionId) this.sessionId = event.sessionId;
    if (event.type === "message") this.text = event.text;
    // Deltas stream live but are not stored one by one: the completed message is.
    if (!event.type.endsWith(".delta")) {
      this.events.push(event);
      if (this.events.length > MAX_EVENTS_IN_MEMORY) this.events.splice(0, this.events.length - MAX_EVENTS_IN_MEMORY);
      if (this.transcript) {
        // One append stream per run keeps transcript lines in order.
        if (!this.transcriptStream) {
          this.transcriptStream = fs.createWriteStream(this.transcript, { flags: "a", mode: 0o600 });
          this.transcriptStream.on("error", () => {});
        }
        this.transcriptStream.write(`${JSON.stringify(event)}\n`);
      }
    }
    return super.emit("event", event);
  }

  toJSON({ includeEvents = false } = {}) {
    return {
      id: this.id,
      provider: this.provider,
      model: this.model,
      effort: this.effort,
      lane: this.lane,
      label: this.label,
      memory: this.memory,
      workspace: this.workspace,
      status: this.status,
      sessionId: this.sessionId,
      error: this.error,
      result: this.result,
      createdAt: this.createdAt,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      ...(includeEvents ? { events: this.events } : {}),
    };
  }

  get finished() {
    return ["completed", "failed", "cancelled"].includes(this.status);
  }
}

class Pool {
  constructor(limit) {
    this.limit = Math.max(1, limit);
    this.active = 0;
    this.waiters = [];
  }

  acquire() {
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  release() {
    const next = this.waiters.shift();
    if (next) next();
    else this.active = Math.max(0, this.active - 1);
  }
}

export class RunRegistry {
  constructor({ runsDir, maxConcurrent = 3, maxConsultConcurrent = 3, log = () => {} }) {
    this.runsDir = ensureDir(runsDir);
    this.runs = new Map();
    this.lanes = new Map();
    this.workPool = new Pool(maxConcurrent);
    this.consultPool = new Pool(maxConsultConcurrent);
    this.yielding = new Set();
    this.log = log;
  }

  /**
   * Memory upkeep holding `lane` gives way to live work: the first other run or
   * hold on the lane, or on a sub-lane such as a Dean side thread, calls
   * `onPreempt`, and memory runs the holder starts after that are cancelled
   * before they begin. Live runs on a sub-lane (which do not queue behind the
   * hold) wait until the upkeep has stopped and put memory back. Returns a
   * function that ends the yield.
   */
  yieldTo(lane, onPreempt) {
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    const entry = { lane, preempted: false, onPreempt, done };
    this.yielding.add(entry);
    return () => {
      this.yielding.delete(entry);
      resolve();
    };
  }

  /** Live work on `lane`: interrupt upkeep that yields to it. Returns what to wait for. */
  preempt(lane) {
    const waits = [];
    if (!lane) return waits;
    for (const entry of this.yielding) {
      if (lane !== entry.lane && !lane.startsWith(`${entry.lane}:`)) continue;
      waits.push(entry.done);
      if (entry.preempted) continue;
      entry.preempted = true;
      try {
        entry.onPreempt();
      } catch (error) {
        this.log(`[runs] preempting ${entry.lane} failed: ${error.message}`);
      }
    }
    return waits;
  }

  /** Upkeep already interrupted on the lane `run` belongs to. */
  preempted(lane) {
    if (!lane) return false;
    for (const entry of this.yielding) {
      if (entry.preempted && (lane === entry.lane || lane.startsWith(`${entry.lane}:`))) return true;
    }
    return false;
  }

  /**
   * Queue a run. Runs that share a lane (one course) run one after another, so
   * a course agent never races itself over the same workspace and memory.
   * Consult runs use a separate concurrency pool so they can never deadlock
   * behind work turns waiting on them.
   * @param {object} meta
   * @param {(run: Run) => Promise<{status: string, error?: string|null, sessionId?: string|null, result?: string}>} execute
   */
  start(meta, execute) {
    const run = new Run({ ...meta, transcriptDir: this.runsDir });
    // Live work interrupts memory upkeep on its lane; upkeep already interrupted does not start.
    let waits = [];
    if (run.memory) {
      if (this.preempted(run.lane)) run.cancelRequested = true;
    } else {
      waits = this.preempt(run.lane);
    }
    const pool = meta.pool === "consult" ? this.consultPool : this.workPool;
    this.runs.set(run.id, run);
    const previous = Promise.all([((run.lane && this.lanes.get(run.lane)) || Promise.resolve()).catch(() => {}), ...waits]);
    const job = previous
      .then(async () => {
        if (run.cancelRequested) {
          this.finish(run, { status: "cancelled" });
          return;
        }
        await pool.acquire();
        try {
          if (run.cancelRequested) {
            this.finish(run, { status: "cancelled" });
            return;
          }
          run.status = "running";
          run.startedAt = new Date().toISOString();
          run.emit({ type: "status", status: "running" });
          try {
            const outcome = await execute(run);
            this.finish(run, outcome);
          } catch (error) {
            this.log(`[runs] ${run.id} failed: ${error.stack || error.message}`);
            this.finish(run, { status: "failed", error: error.message });
          }
        } finally {
          pool.release();
        }
      });
    if (run.lane) {
      this.lanes.set(run.lane, job);
      job.finally(() => {
        if (this.lanes.get(run.lane) === job) this.lanes.delete(run.lane);
      });
    }
    this.prune();
    return run;
  }

  /**
   * Hold a lane for work that spans several runs (a course event: its turn, its
   * dreams and the memory writes between them). Runs queued on the lane meanwhile
   * start once `fn` settles. `fn` must queue its own runs on another lane, such
   * as `<lane>:events`, or it would wait for itself. A hold for live work
   * interrupts memory upkeep on the lane (see yieldTo); `memory` marks upkeep.
   */
  hold(lane, fn, { memory = false } = {}) {
    const waits = memory ? [] : this.preempt(lane);
    const previous = Promise.all([(this.lanes.get(lane) || Promise.resolve()).catch(() => {}), ...waits]);
    const job = previous.then(fn);
    const tail = job.catch(() => {});
    this.lanes.set(lane, tail);
    tail.finally(() => {
      if (this.lanes.get(lane) === tail) this.lanes.delete(lane);
    });
    return job;
  }

  laneState(lane) {
    let queued = false;
    for (const run of this.runs.values()) {
      // A course's event turns run in `<lane>:events` while they hold the lane.
      if ((run.lane !== lane && run.lane !== `${lane}:events`) || run.finished) continue;
      if (run.status === "running") return "working";
      if (run.status === "queued") queued = true;
    }
    return queued ? "queued" : "idle";
  }

  finish(run, outcome) {
    run.status = outcome.status || "failed";
    run.error = outcome.error || null;
    run.result = outcome.result ?? (run.text || null);
    if (outcome.sessionId) run.sessionId = outcome.sessionId;
    run.finishedAt = new Date().toISOString();
    run.emit({ type: "completed", status: run.status, error: run.error, sessionId: run.sessionId });
    run.transcriptStream?.end();
    run.emit("finished");
  }

  get(id) {
    return this.runs.get(id) || null;
  }

  list() {
    return [...this.runs.values()].map((run) => run.toJSON());
  }

  prune() {
    const finished = [...this.runs.values()].filter((run) => run.finished);
    for (const run of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_RUNS))) {
      this.runs.delete(run.id);
    }
  }
}
