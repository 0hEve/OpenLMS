// Work a usage limit cut off waits here, and runs again once the faculty's
// provider has usage: when its limit resets, or at once when the learner
// switches to a provider that has some. Only interrupted work is queued, so
// idle agents are never woken.
const RECHECK_MS = 15 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export class Resumer {
  constructor({ limits, settings, log = () => {}, now = () => Date.now() }) {
    this.limits = limits;
    this.settings = settings;
    this.log = log;
    this.now = now;
    this.waiting = new Map(); // key -> resume()
    this.timer = null;
  }

  /** Run `resume` once usage is back. A key already waiting keeps its first resume. */
  whenUsageBack(key, resume) {
    if (!this.waiting.has(key)) this.waiting.set(key, resume);
    this.check();
  }

  /** Resume everything waiting if the faculty's provider has usage now, else wait for its reset. */
  check() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.waiting.size) return;
    const provider = this.settings.read().selection.provider;
    const limit = this.limits.get(provider);
    if (!limit) {
      const due = [...this.waiting.entries()];
      this.waiting.clear();
      this.log(`[resume] ${provider} has usage: resuming ${due.length} interrupted turn(s)`);
      for (const [key, resume] of due) {
        Promise.resolve()
          .then(resume)
          .catch((error) => this.log(`[resume] ${key}: ${error.message}`));
      }
      return;
    }
    // A known reset (plus a little slack), else look again now and then.
    const wait = limit.resetsAt ? Date.parse(limit.resetsAt) - this.now() + 5_000 : RECHECK_MS;
    this.timer = setTimeout(() => this.check(), Math.min(Math.max(wait, 1_000), MAX_TIMER_MS));
    this.timer.unref?.();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The note an interrupted turn runs again with, ahead of its original task. */
export const INTERRUPTED_NOTE =
  "Your last turn on this was cut off when the model ran out of usage. Continue where you left off: first check what you already did (grades, comments, published or edited items, messages sent), do none of it twice, then finish the rest.";
