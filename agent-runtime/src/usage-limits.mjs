// Which providers have run out of usage (a plan's 5-hour or weekly limit), and
// when each one resets. Providers report a limit with the run that hit it; a
// later completed run on that provider clears it. Kept in
// OPENLMS_HOME/agents/usage-limits.json so a restart still knows.
import fs from "node:fs";

import { writePrivateFile } from "./config.mjs";

// A limit without a reset time is trusted this long: plan windows are 5 hours.
const UNKNOWN_RESET_MS = 5 * 60 * 60 * 1000;

/** A reset time as epoch ms: harnesses send seconds, milliseconds or ISO text. */
export function resetTime(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? null : parsed;
}

export class UsageLimits {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.limits = {};
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      if (saved && typeof saved.limits === "object") this.limits = saved.limits;
    } catch {
      // first run or unreadable: no limits known
    }
  }

  /** The provider's limit while it still holds: `{resetsAt, message, at}`, else null. */
  get(provider) {
    const limit = this.limits[provider];
    if (!limit) return null;
    const until = limit.resetsAt ? Date.parse(limit.resetsAt) : Date.parse(limit.at) + UNKNOWN_RESET_MS;
    return until > this.now() ? limit : null;
  }

  record(provider, { resetsAt = null, message = null } = {}) {
    const ms = resetTime(resetsAt);
    const previous = this.get(provider);
    this.limits[provider] = {
      // A later report without a time keeps the one we already know.
      resetsAt: ms ? new Date(ms).toISOString() : previous?.resetsAt || null,
      message: typeof message === "string" && message.trim() ? message.trim().slice(0, 300) : previous?.message || null,
      at: new Date(this.now()).toISOString(),
    };
    this.save();
    return this.limits[provider];
  }

  clear(provider) {
    if (!this.limits[provider]) return;
    delete this.limits[provider];
    this.save();
  }

  save() {
    try {
      writePrivateFile(this.file, `${JSON.stringify({ limits: this.limits }, null, 2)}\n`);
    } catch {
      // the in-memory state still serves this process
    }
  }
}
