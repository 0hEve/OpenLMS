// The box a faculty agent works in, shared by both providers:
//
//   workspace   read + write   the course agent's own folder under OPENLMS_HOME/faculty
//   readRoots   read only      the learner's material folders and files (lecture notes, books, past papers)
//   writeRoots  read + write   extra folders under the faculty root (rare)
//
// Everything else on disk is out of bounds. Each provider turns this policy
// into its own enforcement: a Codex permission profile, or Claude's sandbox
// settings plus a tool-call guard.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class SandboxError extends Error {
  constructor(message) {
    super(message);
    this.name = "SandboxError";
    this.status = 422;
  }
}

/** Resolve symlinks for the longest existing prefix, so `ln -s / material/x` cannot widen the box. */
export function canonicalPath(input) {
  const absolute = path.resolve(input);
  let current = absolute;
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

export function isInside(target, root) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function isInsideAny(target, roots) {
  return roots.some((root) => isInside(target, root));
}

// System trees an agent never reads, at any depth. Canonical forms are added
// too, so /etc (really /private/etc on macOS) cannot slip through.
const SYSTEM_TREES = ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/opt", "/etc", "/private/etc", "/private/var/db", "/private/var/root", "/dev", "/cores"];
// Containers that are fine to read below but too broad to hand over whole.
const CONTAINERS = ["/", "/Users", "/Volumes", "/private", "/var", "/private/var", "/tmp", "/private/tmp", "/private/var/folders"];
const HOME_SECRETS = [".ssh", ".aws", ".gnupg", ".config", ".codex", ".claude", ".local", ".docker", ".kube", "Library"];

function withCanonical(paths) {
  return [...new Set(paths.flatMap((p) => [p, canonicalPath(p)]))];
}

/**
 * Folders that are too broad (or too private) to hand an agent, even read only.
 * Exported so toolchain read roots get the same check.
 */
export function tooBroad(dir, home, { tmpdir = os.tmpdir() } = {}) {
  if (withCanonical(SYSTEM_TREES).some((root) => root !== "/" && isInside(dir, root))) return true;
  if (withCanonical([...CONTAINERS, home, tmpdir]).includes(dir)) return true;
  // Another account's home folder.
  if (isInside(dir, "/Users") && !isInside(dir, home) && dir !== "/Users/Shared" && !isInside(dir, "/Users/Shared")) return true;
  if (inCloudDrive(dir, home)) return false;
  const secrets = HOME_SECRETS.map((d) => path.join(home, d));
  return secrets.some((s) => isInside(dir, s) || isInside(s, dir));
}

/**
 * Cloud drives live under ~/Library, which stays closed: OneDrive, Google Drive
 * and Dropbox in ~/Library/CloudStorage/<drive>/, iCloud Drive in
 * ~/Library/Mobile Documents/com~apple~CloudDocs/ and an app's iCloud folder in
 * ~/Library/Mobile Documents/<app>/Documents/. Learners keep course material
 * there, so anything below one drive may be shared; a whole drive may not.
 */
function inCloudDrive(dir, home) {
  const below = (root) => (isInside(dir, root) ? path.relative(root, dir).split(path.sep).filter(Boolean) : null);
  const storage = below(path.join(home, "Library", "CloudStorage"));
  if (storage) return storage.length >= 2;
  const mobile = below(path.join(home, "Library", "Mobile Documents"));
  if (!mobile) return false;
  if (mobile[0] === "com~apple~CloudDocs") return mobile.length >= 2;
  return mobile[1] === "Documents" && mobile.length >= 3;
}

/**
 * Validate one learner-supplied material folder, or a single file the learner
 * attached, against sandbox boundaries. A file grants read access to itself only.
 */
export function validateMaterialDir(raw, { home, facultyRoot, openlmsHome }) {
  if (typeof raw !== "string" || !path.isAbsolute(raw)) {
    throw new SandboxError(`material path must be absolute: ${raw}`);
  }
  const dir = canonicalPath(raw);
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new SandboxError(`material path does not exist: ${raw}`);
  }
  if (!stat.isDirectory() && !stat.isFile()) throw new SandboxError(`material path is not a folder or file: ${raw}`);
  if (
    tooBroad(dir, home) ||
    isInside(facultyRoot, dir) ||
    isInside(dir, facultyRoot) ||
    isInside(openlmsHome, dir) ||
    isInside(dir, openlmsHome)
  ) {
    throw new SandboxError(`material path is too broad or private to share with an agent: ${raw}`);
  }
  return dir;
}

/**
 * Validate and normalise a run's filesystem policy.
 * @param {{workspace: string, readRoots?: string[], writeRoots?: string[], internalReadRoots?: string[], mode?: "work"|"consult"}} input
 * @param {{facultyRoot: string, home?: string, openlmsHome?: string}} config
 */
export function buildSandboxPolicy(input, config) {
  const home = canonicalPath(config.home || os.homedir());
  fs.mkdirSync(config.facultyRoot, { recursive: true, mode: 0o700 });
  const facultyRoot = canonicalPath(config.facultyRoot);
  // OPENLMS_HOME holds tokens, secrets and every course; never a material folder.
  const openlmsHome = canonicalPath(config.openlmsHome || path.dirname(facultyRoot));
  const mode = input?.mode === "consult" ? "consult" : "work";

  if (!input?.workspace || typeof input.workspace !== "string" || !path.isAbsolute(input.workspace)) {
    throw new SandboxError("workspace must be an absolute path");
  }
  const workspace = canonicalPath(input.workspace);
  if (!isInside(workspace, facultyRoot) || workspace === facultyRoot) {
    throw new SandboxError(`workspace must be a folder inside ${facultyRoot}`);
  }
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });

  const readRoots = [];
  for (const raw of input.readRoots || []) {
    const dir = validateMaterialDir(raw, { home, facultyRoot, openlmsHome });
    if (!readRoots.includes(dir)) readRoots.push(dir);
  }

  // Trusted runtime-only read roots (departments/<slug>/, repo skillsRoot).
  // Never allowed to touch courses/, state/, dean/, or broad system/home paths.
  const forbiddenInternal = [
    path.join(facultyRoot, "courses"),
    path.join(facultyRoot, "state"),
    path.join(facultyRoot, "dean"),
  ];
  const departmentsDir = path.join(facultyRoot, "departments");
  const internalReadRoots = [];
  for (const raw of input.internalReadRoots || []) {
    if (typeof raw !== "string" || !path.isAbsolute(raw)) {
      throw new SandboxError(`internal read root must be an absolute path: ${raw}`);
    }
    const dir = canonicalPath(raw);
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch {
      throw new SandboxError(`internal read root does not exist: ${raw}`);
    }
    if (!stat.isDirectory()) throw new SandboxError(`internal read root is not a folder: ${raw}`);
    // A department folder sits under ~/Library/Application Support/OpenLMS, which
    // tooBroad refuses as a home secret; the runtime made it, so it is safe to read.
    const inDepartments = isInside(dir, departmentsDir) && dir !== departmentsDir;
    if (
      (!inDepartments && tooBroad(dir, home)) ||
      dir === facultyRoot ||
      dir === openlmsHome ||
      isInside(openlmsHome, dir) ||
      isInside(facultyRoot, dir) ||
      forbiddenInternal.some((bad) => isInside(dir, bad) || isInside(bad, dir)) ||
      (isInside(dir, openlmsHome) && !inDepartments)
    ) {
      throw new SandboxError(`internal read root is not permitted: ${raw}`);
    }
    if (!internalReadRoots.includes(dir)) internalReadRoots.push(dir);
  }

  const writeRoots = [];
  if (mode === "work") {
    writeRoots.push(workspace);
    for (const raw of input.writeRoots || []) {
      if (typeof raw !== "string" || !path.isAbsolute(raw)) {
        throw new SandboxError(`write folder must be an absolute path: ${raw}`);
      }
      const dir = canonicalPath(raw);
      if (!isInside(dir, facultyRoot) || dir === facultyRoot) {
        throw new SandboxError(`extra write folders must be inside ${facultyRoot}`);
      }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!writeRoots.includes(dir)) writeRoots.push(dir);
    }
  }

  const readable = [...new Set([workspace, ...writeRoots, ...readRoots, ...internalReadRoots])];

  return Object.freeze({
    mode,
    workspace,
    // The install (tokens, secrets.env, every course); shells must not read it.
    openlmsHome,
    readRoots: Object.freeze(readRoots),
    internalReadRoots: Object.freeze(internalReadRoots),
    writeRoots: Object.freeze(writeRoots),
    // Everything an agent may read: its own folders plus materials and internal read roots.
    readable: Object.freeze(readable),
    // Shell commands (LaTeX, Python) may use the system temp dir; file tools may not.
    tmpdir: canonicalPath(os.tmpdir()),
  });
}

/** May the agent read this path? Accepts relative paths against the workspace. */
export function canRead(policy, target) {
  const resolved = canonicalPath(path.resolve(policy.workspace, target));
  return isInsideAny(resolved, policy.readable);
}

/** May the agent write this path? */
export function canWrite(policy, target) {
  const resolved = canonicalPath(path.resolve(policy.workspace, target));
  return isInsideAny(resolved, policy.writeRoots);
}
