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

export const DEFAULT_OPENLMS_HOME = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  "OpenLMS",
);

export const DEFAULT_SENSITIVE_DENY_SEGMENTS = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".npmrc",
  ".netrc",
  ".env",
]);

/**
 * Resolve a path safely even when the leaf does not exist yet:
 * walks up until an existing ancestor is found, resolves symlinks on that
 * ancestor with fs.realpathSync, and re-attaches the remaining relative tail.
 * This closes both `../` traversal and symlink-escape bypasses.
 */
export function resolveCanonicalPath(targetPath, baseDir = process.cwd()) {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new SandboxViolationError("Target path must be a non-empty string", {
      targetPath,
      reason: "invalid_path",
    });
  }

  const absolute = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(baseDir, targetPath);

  const missingSegments = [];
  let cursor = absolute;

  while (true) {
    try {
      const real = fs.realpathSync(cursor);
      return missingSegments.length > 0
        ? path.join(real, ...missingSegments.reverse())
        : real;
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
        const parent = path.dirname(cursor);
        if (parent === cursor) {
          return absolute;
        }
        missingSegments.push(path.basename(cursor));
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
}

export function isPathWithin(candidatePath, rootPath) {
  const rel = path.relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function dedupeCanonicalPaths(paths = []) {
  const seen = new Set();
  const result = [];
  for (const raw of paths) {
    if (!raw) continue;
    const canonical = resolveCanonicalPath(raw);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
    }
  }
  return result;
}

function buildDefaultSensitiveDeniedPaths(openlmsHome) {
  const home = os.homedir();
  const denied = DEFAULT_SENSITIVE_DENY_SEGMENTS.map((seg) => path.join(home, seg));
  if (openlmsHome) {
    denied.push(
      path.join(openlmsHome, "secrets.env"),
      path.join(openlmsHome, "tokens"),
      path.join(openlmsHome, "postgres"),
    );
  }
  return dedupeCanonicalPaths(denied);
}

/**
 * Build an explicit filesystem & tool sandbox policy for a single course bot.
 *
 * Isolation model (inspired by OpenMausBot's per-bot working-folder boundary):
 * - Writable: ONLY this course's own workspace directory.
 * - Read-only: attached student source folders + dean summary directory.
 * - Denied: sibling course directories, OpenLMS secrets/tokens/postgres, and
 *   host credential directories.
 */
export function createCourseSandboxPolicy({
  botId,
  courseId,
  courseDir,
  coursesRoot,
  deanDir,
  sourceFolders = [],
  openlmsHome = process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
  mcpServerCommand = null,
  networkAccess = "restricted",
}) {
  if (!botId) throw new Error("createCourseSandboxPolicy requires botId");
  if (!courseDir) throw new Error("createCourseSandboxPolicy requires courseDir");
  if (!coursesRoot) throw new Error("createCourseSandboxPolicy requires coursesRoot");

  const canonicalCourseDir = resolveCanonicalPath(courseDir);
  const canonicalCoursesRoot = resolveCanonicalPath(coursesRoot);
  const canonicalDeanDir = deanDir ? resolveCanonicalPath(deanDir) : null;
  const canonicalSources = dedupeCanonicalPaths(sourceFolders);

  const readOnlyRoots = dedupeCanonicalPaths([
    ...(canonicalDeanDir ? [canonicalDeanDir] : []),
    ...canonicalSources,
  ]);

  const deniedPaths = dedupeCanonicalPaths([
    ...buildDefaultSensitiveDeniedPaths(openlmsHome),
  ]);

  return Object.freeze({
    role: "course",
    botId,
    courseId: String(courseId),
    workingDirectory: canonicalCourseDir,
    coursesRoot: canonicalCoursesRoot,
    writableRoots: Object.freeze([canonicalCourseDir]),
    readOnlyRoots: Object.freeze(readOnlyRoots),
    sourceFolders: Object.freeze(canonicalSources),
    deniedPaths: Object.freeze(deniedPaths),
    networkAccess,
    mcpServerCommand,
  });
}

/**
 * Build a sandbox policy for the faculty-wide Dean consolidation agent.
 * - Writable: ONLY the dean/ directory.
 * - Read-only: all courses' dreamed memories and class-memory.md (under courses/).
 */
export function createDeanSandboxPolicy({
  deanDir,
  coursesRoot,
  openlmsHome = process.env.OPENLMS_HOME || DEFAULT_OPENLMS_HOME,
  mcpServerCommand = null,
}) {
  const canonicalDeanDir = resolveCanonicalPath(deanDir);
  const canonicalCoursesRoot = resolveCanonicalPath(coursesRoot);

  return Object.freeze({
    role: "dean",
    botId: "faculty-dean",
    courseId: null,
    workingDirectory: canonicalDeanDir,
    coursesRoot: canonicalCoursesRoot,
    writableRoots: Object.freeze([canonicalDeanDir]),
    readOnlyRoots: Object.freeze([canonicalCoursesRoot]),
    sourceFolders: Object.freeze([]),
    deniedPaths: Object.freeze(buildDefaultSensitiveDeniedPaths(openlmsHome)),
    networkAccess: "none",
    mcpServerCommand,
  });
}

/**
 * Evaluate whether `targetPath` can be accessed in `mode` ("read" | "write").
 * Returns `{ allowed, resolvedPath, reason, scope }`.
 */
export function evaluatePathAccess(policy, targetPath, mode = "read") {
  if (mode !== "read" && mode !== "write") {
    return {
      allowed: false,
      resolvedPath: null,
      reason: `Unsupported access mode: ${mode}`,
      scope: "denied",
    };
  }

  let resolved;
  try {
    resolved = resolveCanonicalPath(targetPath, policy.workingDirectory);
  } catch (err) {
    return {
      allowed: false,
      resolvedPath: null,
      reason: err.message,
      scope: "denied",
    };
  }

  // 1. Explicit deny list always wins.
  for (const denied of policy.deniedPaths) {
    if (isPathWithin(resolved, denied)) {
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `Path is inside protected directory (${denied})`,
        scope: "denied",
      };
    }
  }

  // 2. Cross-course isolation: a course bot may never read or write a sibling course.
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

  // 3. Writable roots allow both read and write.
  for (const root of policy.writableRoots) {
    if (isPathWithin(resolved, root)) {
      return {
        allowed: true,
        resolvedPath: resolved,
        reason: "Inside writable workspace",
        scope: "workspace_write",
      };
    }
  }

  // 4. Read-only roots allow read only.
  for (const root of policy.readOnlyRoots) {
    if (isPathWithin(resolved, root)) {
      if (mode === "read") {
        return {
          allowed: true,
          resolvedPath: resolved,
          reason: "Inside read-only mounted root",
          scope: "read_only",
        };
      }
      return {
        allowed: false,
        resolvedPath: resolved,
        reason: `Write denied inside read-only root (${root})`,
        scope: "read_only_violation",
      };
    }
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

const DEFAULT_SAFE_SHELL_PREFIXES = Object.freeze([
  "rg ",
  "rg\t",
  "ls",
  "find ",
  "cat ",
  "head ",
  "tail ",
  "wc ",
  "git status",
  "git diff",
  "git log",
  "tectonic ",
  "typst ",
  "pdftotext ",
  "pdftoppm ",
  "pdfinfo ",
  "python3 ",
]);

const DEFAULT_DANGEROUS_SHELL_PATTERNS = Object.freeze([
  /\brm\s+-[^\s]*r[^\s]*f/i,
  /\bsudo\b/i,
  /\bchmod\b.*\b777\b/i,
  /\bcurl\b.*\|\s*(sh|bash|zsh)\b/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  />\s*\/(etc|usr|System|Library)\b/i,
]);

/**
 * OpenMausBot-inspired Permission Broker.
 * Evaluates tool calls for a specific bot against its SandboxPolicy:
 * - File read/write tools are checked against canonical paths.
 * - MCP tools are allowed when targeting the OpenLMS faculty MCP server (and,
 *   for course bots, scoped to their assigned course_id if supplied).
 * - Shell commands auto-allow safe in-sandbox study/build commands, hard-deny
 *   destructive patterns, and escalate everything else to `ask` (which invokes
 *   an optional approval callback, e.g. an inline Allow/Deny card in /faculty).
 */
export class PermissionBroker {
  constructor(policy, { onApprovalRequest = null } = {}) {
    this.policy = policy;
    this.onApprovalRequest = onApprovalRequest;
    this.auditLog = [];
  }

  async authorize(request) {
    const decision = this.evaluate(request);
    let finalDecision = decision;

    if (decision.action === "ask") {
      if (typeof this.onApprovalRequest === "function") {
        const approved = await this.onApprovalRequest({
          botId: this.policy.botId,
          request,
          reason: decision.reason,
        });
        finalDecision = {
          action: approved ? "allow" : "deny",
          reason: approved ? "Approved by user broker callback" : "Denied by user broker callback",
          escalated: true,
        };
      } else {
        finalDecision = {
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
      action: finalDecision.action,
      reason: finalDecision.reason,
      escalated: Boolean(finalDecision.escalated),
    });

    return finalDecision;
  }

  evaluate(request) {
    const tool = String(request?.tool || "");

    if (tool === "Read" || tool === "Glob" || tool === "Grep" || tool === "file_read") {
      const target = request.path || this.policy.workingDirectory;
      const verdict = evaluatePathAccess(this.policy, target, "read");
      return {
        action: verdict.allowed ? "allow" : "deny",
        reason: verdict.reason,
        resolvedPath: verdict.resolvedPath,
      };
    }

    if (tool === "Write" || tool === "Edit" || tool === "MultiEdit" || tool === "file_write") {
      const target = request.path;
      const verdict = evaluatePathAccess(this.policy, target, "write");
      return {
        action: verdict.allowed ? "allow" : "deny",
        reason: verdict.reason,
        resolvedPath: verdict.resolvedPath,
      };
    }

    if (tool.startsWith("mcp__openlms_faculty__") || tool.startsWith("openlms_faculty:")) {
      const requestedCourseId =
        request.args?.course_id !== undefined && request.args?.course_id !== null
          ? String(request.args.course_id)
          : null;
      if (
        this.policy.role === "course" &&
        requestedCourseId &&
        requestedCourseId !== this.policy.courseId
      ) {
        return {
          action: "deny",
          reason: `Course bot ${this.policy.botId} cannot invoke OpenLMS MCP tool for course ${requestedCourseId} (assigned course: ${this.policy.courseId})`,
        };
      }
      return {
        action: "allow",
        reason: "Authorized OpenLMS Faculty MCP tool within course scope",
      };
    }

    if (tool === "Bash" || tool === "shell") {
      const command = String(request.command || "").trim();
      const cwd = request.cwd || this.policy.workingDirectory;
      const cwdVerdict = evaluatePathAccess(this.policy, cwd, "write");
      if (!cwdVerdict.allowed) {
        return {
          action: "deny",
          reason: `Shell cwd denied: ${cwdVerdict.reason}`,
        };
      }
      for (const pattern of DEFAULT_DANGEROUS_SHELL_PATTERNS) {
        if (pattern.test(command)) {
          return {
            action: "deny",
            reason: `Command matched forbidden pattern (${pattern})`,
          };
        }
      }
      if (DEFAULT_SAFE_SHELL_PREFIXES.some((prefix) => command === prefix.trim() || command.startsWith(prefix))) {
        return {
          action: "allow",
          reason: "Safe in-sandbox inspection/build command",
        };
      }
      return {
        action: "ask",
        reason: `Unclassified shell command requires approval: ${command.slice(0, 80)}`,
      };
    }

    return {
      action: "ask",
      reason: `Tool "${tool}" requires explicit approval`,
    };
  }
}

function tomlString(value) {
  return JSON.stringify(String(value));
}

function tomlArray(values) {
  return `[${values.map(tomlString).join(", ")}]`;
}

/**
 * Compile a SandboxPolicy into Claude Code SDK / CLI launch & settings.local.json config.
 * Claude Code enforces:
 * - cwd confined to the bot's course directory
 * - --add-dir for read-only roots (mounted student folders + dean memory)
 * - explicit allow/deny rules in .claude/settings.local.json blocking writes to
 *   read-only roots and all access to denied/sibling paths
 * - --strict-mcp-config scoped exclusively to openlms_faculty
 */
export function buildClaudeSandboxConfig(policy, { mcpBinaryPath = null } = {}) {
  const writableGlob = `${policy.workingDirectory}/**`;
  const allow = [
    `Read(${writableGlob})`,
    `Edit(${writableGlob})`,
    `Write(${writableGlob})`,
    `Glob(${writableGlob})`,
    `Grep(${writableGlob})`,
    ...policy.readOnlyRoots.flatMap((root) => [
      `Read(${root}/**)`,
      `Glob(${root}/**)`,
      `Grep(${root}/**)`,
    ]),
    "Bash(rg *)",
    "Bash(ls *)",
    "Bash(tectonic *)",
    "Bash(typst *)",
    "Bash(pdftotext *)",
    "Bash(pdftoppm *)",
    "mcp__openlms_faculty__*",
  ];

  const deny = [
    // Never write into mounted read-only student folders or dean memory.
    ...policy.readOnlyRoots.flatMap((root) => [
      `Edit(${root}/**)`,
      `Write(${root}/**)`,
    ]),
    // Block protected host paths.
    ...policy.deniedPaths.flatMap((denied) => [
      `Read(${denied}/**)`,
      `Read(${denied})`,
      `Edit(${denied}/**)`,
      `Write(${denied}/**)`,
    ]),
    "Bash(rm -rf *)",
    "Bash(sudo *)",
  ];

  const mcpServers = mcpBinaryPath
    ? {
        openlms_faculty: {
          command: mcpBinaryPath,
          env: {
            ...(policy.courseId ? { OPENLMS_SCOPED_COURSE_ID: policy.courseId } : {}),
          },
        },
      }
    : {};

  const settingsLocalJson = {
    permissions: {
      defaultMode: "acceptEdits",
      allow,
      deny,
    },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
    },
  };

  const cliArgs = [
    "--permission-mode",
    "acceptEdits",
    "--strict-mcp-config",
    ...policy.readOnlyRoots.flatMap((dir) => ["--add-dir", dir]),
  ];

  return {
    provider: "claude-code",
    cwd: policy.workingDirectory,
    addDirs: [...policy.readOnlyRoots],
    cliArgs,
    mcpConfig: { mcpServers },
    settingsLocalJson,
  };
}

/**
 * Compile a SandboxPolicy into Codex App-Server / `codex exec` config & `.codex/config.toml`.
 * Codex enforces OS-level Seatbelt (macOS) / Landlock (Linux) sandboxing via
 * `sandbox_mode = "workspace-write"` with explicit writable_roots.
 */
export function buildCodexSandboxConfig(policy, { mcpBinaryPath = null } = {}) {
  const networkAllowed = policy.networkAccess !== "none";

  // Codex app-server `thread/start` and `turn/start` sandboxPolicy object.
  const appServerSandboxPolicy = {
    type: "workspaceWrite",
    writableRoots: [...policy.writableRoots],
    readableRoots: [...policy.writableRoots, ...policy.readOnlyRoots],
    networkAccess: networkAllowed,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };

  const tomlLines = [
    "# Auto-generated by OpenLMS Faculty Sandbox. Do not edit manually.",
    `# Bot: ${policy.botId} (${policy.role})`,
    `sandbox_mode = "workspace-write"`,
    `approval_policy = "on-request"`,
    "",
    "[sandbox_workspace_write]",
    `writable_roots = ${tomlArray(policy.writableRoots)}`,
    `network_access = ${networkAllowed ? "true" : "false"}`,
  ];

  if (mcpBinaryPath) {
    tomlLines.push(
      "",
      "[mcp_servers.openlms_faculty]",
      `command = ${tomlString(mcpBinaryPath)}`,
      "args = []",
    );
    if (policy.courseId) {
      tomlLines.push(
        "",
        "[mcp_servers.openlms_faculty.env]",
        `OPENLMS_SCOPED_COURSE_ID = ${tomlString(policy.courseId)}`,
      );
    }
  }

  tomlLines.push("");

  const execArgs = [
    "exec",
    "--cd",
    policy.workingDirectory,
    "--sandbox",
    "workspace-write",
    "--skip-git-repo-check",
    "--json",
  ];

  return {
    provider: "codex-app-server",
    cwd: policy.workingDirectory,
    sandboxMode: "workspace-write",
    approvalPolicy: "on-request",
    appServerSandboxPolicy,
    execArgs,
    configToml: tomlLines.join("\n"),
  };
}
