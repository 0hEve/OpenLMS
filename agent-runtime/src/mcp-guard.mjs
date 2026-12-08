// The OpenLMS MCP server runs outside both providers' sandboxes, so every
// tool argument that names a local file is checked here against the run's
// policy before the request reaches it, and replaced with its canonical path.
//
//   read     must be inside the run's readable folders
//   publish  goes to the learner: only artifacts/ or the learner's own
//            material folders, and never bytes that carry the private marker
//            or match a solution key. Releasing solutions after grading opens
//            only solution_keys/<that assignment id>/. The checked bytes' hash travels with the call so
//            the server uploads exactly what was checked.
//   write    the server creates files there: must be inside a writable folder
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { canRead, canWrite, canonicalPath, isInside, isInsideAny } from "./sandbox.mjs";

/** Put this string in any solution or mark-scheme build so it can never be published by mistake. */
export const PRIVATE_MARKER = "OPENLMS-PRIVATE-SOLUTIONS";

const RULES = {
  upload_file: { file_path: "publish" },
  faculty_open_course: { materials: "read" },
  download_file: { dest_dir: "write" },
  fetch_url: { dest_dir: "write" },
};
const DEFAULT_DIRS = { download_file: "inbox", fetch_url: "research" };
const MAX_PUBLISH_BYTES = 200 * 1024 * 1024;
const MAX_KEY_FILES = 2_000;
const MAX_KEY_BYTES = 50 * 1024 * 1024;

class GuardRefusal extends Error {}

// PDF metadata written by hyperref/xdvipdfmx is UTF-16BE, usually as hex.
const UTF16_HEX = [...PRIVATE_MARKER].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
const MARKER_FORMS = [
  Buffer.from(PRIVATE_MARKER),
  Buffer.from(UTF16_HEX),
  Buffer.from(UTF16_HEX.toUpperCase()),
  Buffer.from(PRIVATE_MARKER, "utf16le").swap16(),
];
const hasMarker = (buffer) => MARKER_FORMS.some((form) => buffer.includes(form));

const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");

/**
 * Does this file carry the private marker? Checks the raw bytes and, for
 * PDFs, every Flate-compressed stream (document metadata and text usually
 * sit inside one).
 */
export function containsPrivateMarker(buffer) {
  if (hasMarker(buffer)) return true;
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return false;
  const text = buffer.toString("latin1");
  const re = /stream\r?\n/g;
  let match;
  while ((match = re.exec(text))) {
    const start = match.index + match[0].length;
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    try {
      if (hasMarker(zlib.inflateSync(buffer.subarray(start, end), { maxOutputLength: 64 * 1024 * 1024 }))) return true;
    } catch {
      // not a Flate stream (images, fonts, other filters)
    }
    re.lastIndex = end + "endstream".length;
  }
  return false;
}

/** Hashes of every file under the workspace's solution_keys/ (symlinks skipped). */
function solutionKeyHashes(policy) {
  const hashes = new Set();
  const stack = [path.join(policy.workspace, "solution_keys")];
  let seen = 0;
  while (stack.length && seen < MAX_KEY_FILES) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && (seen += 1) <= MAX_KEY_FILES) {
        try {
          if (fs.statSync(full).size > MAX_KEY_BYTES) continue;
          hashes.add(sha256(fs.readFileSync(full)));
        } catch {
          // unreadable: skip
        }
      }
    }
  }
  return hashes;
}

function refusePrivate(policy, buffer, label) {
  if (containsPrivateMarker(buffer)) {
    throw new GuardRefusal(`${label} is marked ${PRIVATE_MARKER}. Publish the student version, or pass release_after_assignment_id once that assignment is graded.`);
  }
  if (solutionKeyHashes(policy).has(sha256(buffer))) {
    throw new GuardRefusal(`${label} is a copy of a file in solution_keys/. Publish the student version, or pass release_after_assignment_id once that assignment is graded.`);
  }
}

function checkRead(policy, name, key, raw) {
  if (typeof raw !== "string" || !canRead(policy, raw)) {
    throw new GuardRefusal(`${name}: ${key} is outside your workspace and material folders: ${raw}`);
  }
  return canonicalPath(path.resolve(policy.workspace, raw));
}

function checkWrite(policy, name, key, raw) {
  if (typeof raw !== "string" || !canWrite(policy, raw)) {
    throw new GuardRefusal(`${name}: ${key} must be a folder inside your workspace: ${raw}`);
  }
  return canonicalPath(path.resolve(policy.workspace, raw));
}

/** The folder a release may publish from: solution_keys/<assignment id>/. */
function releaseFolder(policy, args) {
  const id = String(args.release_after_assignment_id);
  if (!/^[1-9]\d*$/.test(id)) throw new GuardRefusal("release_after_assignment_id must be an assignment id");
  return path.join(policy.workspace, "solution_keys", id);
}

function checkPublish(policy, name, key, raw, args) {
  const file = checkRead(policy, name, key, raw);
  const releasing = args.release_after_assignment_id != null;
  const artifacts = path.join(policy.workspace, "artifacts");
  const solutions = path.join(policy.workspace, "solution_keys");
  if (releasing) {
    const folder = releaseFolder(policy, args);
    if (!isInside(file, folder)) {
      throw new GuardRefusal(`${name}: release_after_assignment_id publishes only from ${folder}: ${raw}`);
    }
  } else if (!(isInside(file, artifacts) || isInsideAny(file, policy.readRoots))) {
    throw new GuardRefusal(
      `${name}: only files under ${artifacts} or the learner's material folders can be published` +
        (isInside(file, solutions) ? " (solutions: put them in solution_keys/<assignment id>/ and pass release_after_assignment_id)" : "") +
        `: ${raw}`,
    );
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new GuardRefusal(`${name}: no such file: ${raw}`);
  }
  if (!stat.isFile()) throw new GuardRefusal(`${name}: not a file: ${raw}`);
  if (stat.size > MAX_PUBLISH_BYTES) throw new GuardRefusal(`${name}: ${raw} is larger than 200 MB`);
  const buffer = fs.readFileSync(file);
  if (!releasing) refusePrivate(policy, buffer, raw);
  return { pinned: file, sha256: sha256(buffer) };
}

function checkArguments(policy, name, rules, args) {
  const checked = { ...args };
  delete checked.file_sha256; // only the guard sets this
  // An empty path is "no path": drop it so the server cannot read it differently.
  for (const key of Object.keys(rules)) {
    if (checked[key] === "" || checked[key] === null) delete checked[key];
  }
  if (rules.dest_dir && (checked.dest_dir === undefined || checked.dest_dir === null || checked.dest_dir === "")) {
    checked.dest_dir = DEFAULT_DIRS[name];
  }
  for (const [key, access] of Object.entries(rules)) {
    const value = checked[key];
    if (value === undefined) continue;
    if (access === "read") {
      checked[key] = Array.isArray(value) ? value.map((item) => checkRead(policy, name, key, item)) : checkRead(policy, name, key, value);
    } else if (access === "write") {
      checked[key] = checkWrite(policy, name, key, value);
    } else {
      const { pinned, sha256: digest } = checkPublish(policy, name, key, value, args);
      checked[key] = pinned;
      checked.file_sha256 = digest;
    }
  }
  if (name === "upload_file" && checked.file_path === undefined && checked.content !== undefined) {
    if (typeof checked.content !== "string") throw new GuardRefusal(`${name}: content must be a string`);
    if (checked.release_after_assignment_id != null) {
      throw new GuardRefusal(`${name}: release solutions from a file in solution_keys/<assignment id>/, not inline content`);
    }
    refusePrivate(policy, Buffer.from(checked.content, checked.encoding === "base64" ? "base64" : "utf8"), "this content");
  }
  return checked;
}

function toolError(id, text) {
  return { jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text }] } };
}

/**
 * Check one client -> server JSON-RPC message.
 * Returns { forward } with the message to send on (local paths made absolute
 * and canonical), or { reply } to send back instead.
 */
export function guardMessage(policy, message) {
  // A batch would carry tools/call requests past the per-message checks below.
  if (Array.isArray(message)) {
    return { reply: { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batch requests are not supported" } } };
  }
  if (message?.method !== "tools/call") return { forward: message };
  const name = message.params?.name;
  const rules = RULES[name];
  const args = message.params?.arguments ?? {};
  if (!rules || typeof args !== "object" || Array.isArray(args)) return { forward: message };
  try {
    const checked = checkArguments(policy, name, rules, args);
    return { forward: { ...message, params: { ...message.params, arguments: checked } } };
  } catch (error) {
    if (error instanceof GuardRefusal) return { reply: toolError(message.id, error.message) };
    return { reply: toolError(message.id, `${name}: ${error.message}`) };
  }
}

/** The env value a guarded MCP server reads its policy from. */
export function encodePolicy(policy) {
  return JSON.stringify({
    workspace: policy.workspace,
    readable: policy.readable,
    readRoots: policy.readRoots,
    writeRoots: policy.writeRoots,
  });
}

export function decodePolicy(raw) {
  const parsed = JSON.parse(raw || "null");
  if (!parsed || typeof parsed.workspace !== "string" || !Array.isArray(parsed.readable)) {
    throw new Error("OPENLMS_MCP_POLICY is missing or invalid");
  }
  return { readRoots: [], writeRoots: [], ...parsed };
}
