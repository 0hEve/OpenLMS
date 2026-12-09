// Course events on disk until a turn handles them. Rails stops retrying once the
// runtime accepts an event, so the runtime must not lose it: a signed-out provider,
// a failed turn or a quit app leaves the event here, and it runs again later.
//   <agentsHome>/inbox/course-<id>/<event id>.json   waiting or being handled
//   <agentsHome>/inbox/course-<id>/done.json         ids handled lately (a resend is a no-op)
//   <agentsHome>/inbox/course-<id>/failed/           events parked after repeated failed turns
import fs from "node:fs";
import path from "node:path";

const DONE_KEPT = 500;

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function createInbox(root) {
  const dir = (courseId) => path.join(root, `course-${courseId}`);
  const file = (courseId, id) => path.join(dir(courseId), `${id}.json`);
  const doneFile = (courseId) => path.join(dir(courseId), "done.json");

  return {
    /** Store a new event. Null when this id is already waiting or was handled. */
    add(courseId, id, event) {
      if (fs.existsSync(file(courseId, id)) || readJson(doneFile(courseId), []).includes(id)) return null;
      const entry = { id, courseId: String(courseId), event, receivedAt: new Date().toISOString(), attempts: 0, workAttempts: 0, started: false };
      writeJson(file(courseId, id), entry);
      return entry;
    },

    save(entry) {
      writeJson(file(entry.courseId, entry.id), entry);
    },

    /** Handled (or no longer wanted): forget it, but remember the id for resends. */
    done(entry) {
      const ids = readJson(doneFile(entry.courseId), []).filter((id) => id !== entry.id);
      ids.push(entry.id);
      writeJson(doneFile(entry.courseId), ids.slice(-DONE_KEPT));
      fs.rmSync(file(entry.courseId, entry.id), { force: true });
    },

    /** Out of retries: move it aside, where a person can still read it. */
    park(entry) {
      writeJson(path.join(dir(entry.courseId), "failed", `${entry.id}.json`), entry);
      this.done(entry);
    },

    /** Every waiting event, oldest first. */
    pending() {
      const entries = [];
      if (!fs.existsSync(root)) return entries;
      for (const course of fs.readdirSync(root, { withFileTypes: true })) {
        if (!course.isDirectory() || !course.name.startsWith("course-")) continue;
        for (const name of fs.readdirSync(path.join(root, course.name))) {
          if (!name.endsWith(".json") || name === "done.json") continue;
          const entry = readJson(path.join(root, course.name, name), null);
          if (entry?.id && entry.courseId && entry.event) entries.push(entry);
        }
      }
      return entries.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    },
  };
}
