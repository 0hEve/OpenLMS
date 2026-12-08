import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class SandboxViolationError extends Error {
  constructor(message, { botId = null, targetPath = null, mode = null, reason = null } = {}) {
    super(message);
    this.name = "SandboxViolationError";
    this.botId = botId;
    this.targetPath = targetPath;
    this.mode = mode;
    this.reason = reason;
  }
}

export const DEFAULT_OPENLMS_HOME = path.join(os.homedir(), "Library", "Application Support", "OpenLMS");

export const DEFAULT_SENSITIVE_DENY_SEGMENTS = Object.freeze([
  ".ssh", ".aws", ".gnupg", ".kube", ".npmrc", ".netrc", ".env",
]);

/**
 * Resolve a path safely even if the leaf does not exist yet: walk up to the
 * nearest existing ancestor, call fs.realpathSync, and re-attach missing segments.
 * Defeats both `../` traversal and symlink escapes.
 */
export function resolveCanonicalPath(targetPath, baseDir = process.cwd()) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new SandboxViolationError("Target path must be a non-empty string", {
      targetPath,
      reason: "invalid_path",
    });
  }

  const absolute = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(baseDir, targetPath);
  const tail = [];
  let cursor = absolute;

  while (true) {
    try {
      const real = fs.realpathSync(cursor);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        const parent = path.dirname(cursor);
        if (parent === cursor) return absolute;
        tail.push(path.basename(cursor));
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
}

export function isPathWithin(candidatePath, rootPath) {
  const rel = path.relative(rootPath, candidatePath);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function dedupePaths(paths = []) {
  const seen = new Set();
  const out = [];
  for (const raw of paths) {
    if (!raw) continue;
    const canonical = resolveCanonicalPath(raw);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

function sensitiveDeniedPaths(openlmsHome) {
  const home = os.homedir();
  const denied = DEFAULT_SENSITIVE_DENY_SEGMENTS.map((seg) => path.join(home, seg));
  if (openlmsHome) {
    denied.push(
      path.join(openlmsHome, "secrets.env"),
      path.join(openlmsHome, "tokens"),
      path.join(openlmsHome, "postgres"),
    );
  }
  return dedupePaths(denied);
}

/**
 * Per-course filesystem & tool policy:
 * - Writable: ONLY this course's own workspace directory.
 * - Read-only: attached learner folders, optional shared knowledge library, and dean/.
 * - Denied: sibling courses, OpenLMS secrets/tokens/postgres, host credentials.
 */
export function createCourseSandboxPolicy({
  botId,
  courseId,
  courseDir,
  coursesRoot,
  deanDir,
  sourceFolders = [],
  libraryRoot = null,
  openlmsHome = process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
  networkAccess = "none",
}) {
  if (!botId || !courseDir || !coursesRoot) {
    throw new Error("createCourseSandboxPolicy requires botId, courseDir, and coursesRoot");
  }

  const workingDirectory = resolveCanonicalPath(courseDir);
  const canonicalSources = dedupePaths(sourceFolders);
  const readOnlyRoots = dedupePaths([deanDir, libraryRoot, ...canonicalSources]);

  return Object.freeze({
    role: "course",
    botId,
    courseId: String(courseId),
    workingDirectory,
    coursesRoot: resolveCanonicalPath(coursesRoot),
    writableRoots: Object.freeze([workingDirectory]),
    readOnlyRoots: Object.freeze(readOnlyRoots),
    sourceFolders: Object.freeze(canonicalSources),
    deniedPaths: Object.freeze(sensitiveDeniedPaths(openlmsHome)),
    networkAccess,
  });
}

export function createDeanSandboxPolicy({
  deanDir,
  coursesRoot,
  openlmsHome = process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
}) {
  const workingDirectory = resolveCanonicalPath(deanDir);
  const canonicalCoursesRoot = resolveCanonicalPath(coursesRoot);

  return Object.freeze({
    role: "dean",
    botId: "faculty-dean",
    courseId: null,
    workingDirectory,
    coursesRoot: canonicalCoursesRoot,
    writableRoots: Object.freeze([workingDirectory]),
    readOnlyRoots: Object.freeze([canonicalCoursesRoot]),
    sourceFolders: Object.freeze([]),
    deniedPaths: Object.freeze(sensitiveDeniedPaths(openlmsHome)),
    networkAccess: "none",
  });
}

export function evaluatePathAccess(policy, targetPath, mode = "read") {
  if (mode !== "read" && mode !== "write") {
    return { allowed: false, resolvedPath: null, reason: `Unsupported access mode: ${mode}`, scope: "denied" };
  }

  let resolved;
  try {
    resolved = resolveCanonicalPath(targetPath, policy.workingDirectory);
  } catch (err) {
    return { allowed: false, resolvedPath: null, reason: err.message, scope: "denied" };
  }

  for (const denied of policy.deniedPaths) {
    if (isPathWithin(resolved, denied)) {
      return { allowed: false, resolvedPath: resolved, reason: `Path is inside protected directory (${denied})`, scope: "denied" };
    }
  }

  if (
    policy.role === "course" &&
    policy.coursesRoot &&
    isPathWithin(resolved, policy.coursesRoot) &&
    !isPathWithin(resolved, policy.workingDirectory)
  ) {
    return {
      allowed: false,
      resolvedPath: resolved,
      reason: `Cross-course access blocked for ${policy.botId} outside ${policy.workingDirectory}`,
      scope: "cross_course_denied",
    };
  }

  if (policy.writableRoots.some((root) => isPathWithin(resolved, root))) {
    return { allowed: true, resolvedPath: resolved, reason: "Inside writable workspace", scope: "workspace_write" };
  }

  const roRoot = policy.readOnlyRoots.find((root) => isPathWithin(resolved, root));
  if (roRoot) {
    return mode === "read"
      ? { allowed: true, resolvedPath: resolved, reason: "Inside read-only mounted root", scope: "read_only" }
      : { allowed: false, resolvedPath: resolved, reason: `Write denied inside read-only root (${roRoot})`, scope: "read_only_violation" };
  }

  return {
    allowed: false,
    resolvedPath: resolved,
    reason: `Path is outside sandbox boundaries for ${policy.botId}`,
    scope: "outside_sandbox",
  };
}

export function assertPathAccess(policy, targetPath, mode = "read") {
  const verdict = evaluatePathAccess(policy, targetPath, mode);
  if (!verdict.allowed) {
    throw new SandboxViolationError(verdict.reason, {
      botId: policy.botId,
      targetPath: verdict.resolvedPath || targetPath,
      mode,
      reason: verdict.scope,
    });
  }
  return verdict.resolvedPath;
}

const DANGEROUS_SHELL_PATTERNS = Object.freeze([
  /\brm\s+-[^\s]*r[^\s]*f/i,
  /\bsudo\b/i,
  /\bchmod\b.*\b777\b/i,
  /\bcurl\b.*\|\s*(sh|bash|zsh)\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  />\s*\/(etc|usr|System|Library)\b/i,
]);

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "file_read"]);
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "file_write"]);

/**
 * OpenMausBot-inspired permission broker for a single bot:
 * - File read/write calls are validated against canonical sandbox paths.
 * - OpenLMS MCP calls are restricted to course bots and their assigned course_id.
 * - Shell commands hard-deny destructive patterns and otherwise require approval + OS sandbox.
 */
export class PermissionBroker {
  constructor(policy, { onApprovalRequest = null } = {}) {
    this.policy = policy;
    this.onApprovalRequest = onApprovalRequest;
    this.auditLog = [];
  }

  async authorize(request) {
    let decision = this.evaluate(request);

    if (decision.action === "ask") {
      if (typeof this.onApprovalRequest === "function") {
        const approved = await this.onApprovalRequest({
          botId: this.policy.botId,
          request,
          reason: decision.reason,
        });
        decision = {
          action: approved ? "allow" : "deny",
          reason: approved ? "Approved by user broker callback" : "Denied by user broker callback",
          escalated: true,
        };
      } else {
        decision = {
          action: "deny",
          reason: `${decision.reason} (no interactive approval handler configured)`,
          escalated: true,
        };
      }
    }

    this.auditLog.push({
      timestamp: new Date().toISOString(),
      botId: this.policy.botId,
      tool: request.tool,
      action: decision.action,
      reason: decision.reason,
      escalated: Boolean(decision.escalated),
    });
    return decision;
  }

  evaluate(request) {
    const tool = String(request?.tool || "");

    if (READ_TOOLS.has(tool)) {
      const verdict = evaluatePathAccess(this.policy, request.path || this.policy.workingDirectory, "read");
      return { action: verdict.allowed ? "allow" : "deny", reason: verdict.reason, resolvedPath: verdict.resolvedPath };
    }

    if (WRITE_TOOLS.has(tool)) {
      const verdict = evaluatePathAccess(this.policy, request.path, "write");
      return { action: verdict.allowed ? "allow" : "deny", reason: verdict.reason, resolvedPath: verdict.resolvedPath };
    }

    if (tool.startsWith("mcp__openlms_faculty__") || tool.startsWith("openlms_faculty:")) {
      if (this.policy.role !== "course") {
        return { action: "deny", reason: "Dean runs have no Canvas MCP access" };
      }
      const requested = request.args?.course_id != null ? String(request.args.course_id) : null;
      if (requested && requested !== this.policy.courseId) {
        return {
          action: "deny",
          reason: `Course bot ${this.policy.botId} cannot invoke OpenLMS MCP tool for course ${requested} (assigned: ${this.policy.courseId})`,
        };
      }
      return { action: "allow", reason: "Authorized OpenLMS Faculty MCP tool within course scope" };
    }

    if (tool === "Bash" || tool === "shell") {
      const command = String(request.command || "").trim();
      const cwdVerdict = evaluatePathAccess(this.policy, request.cwd || this.policy.workingDirectory, "write");
      if (!cwdVerdict.allowed) return { action: "deny", reason: `Shell cwd denied: ${cwdVerdict.reason}` };
      for (const pattern of DANGEROUS_SHELL_PATTERNS) {
        if (pattern.test(command)) return { action: "deny", reason: `Command matched forbidden pattern (${pattern})` };
      }
      return { action: "ask", reason: "Shell execution requires approval and an enforced sandbox" };
    }

    return { action: "ask", reason: `Tool "${tool}" requires explicit approval` };
  }
}
