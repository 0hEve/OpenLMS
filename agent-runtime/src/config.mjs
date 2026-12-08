// Paths, ports and the shared secret the runtime needs. Everything lives under
// OPENLMS_HOME (~/Library/Application Support/OpenLMS) next to the database and files.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(here, "..", "..");
export const RUNTIME_ROOT = path.resolve(here, "..");

export function resolveConfig(env = process.env) {
  const openlmsHome =
    env.OPENLMS_HOME || path.join(os.homedir(), "Library", "Application Support", "OpenLMS");
  const agentsHome = path.join(openlmsHome, "agents");
  return {
    openlmsHome,
    agentsHome,
    // Course agents work inside this tree (faculty/courses/<id>/...). Their
    // writable workspace must live under it.
    facultyRoot: env.OPENLMS_FACULTY_ROOT || path.join(openlmsHome, "faculty"),
    skillsRoot: env.OPENLMS_SKILLS_ROOT || path.join(REPO_ROOT, "faculty", "skills"),
    // Document tools (openlms-doc, openlms-materials, house LaTeX class) and
    // what `script/openlms/setup toolchain` installs for them.
    toolchainDir: path.join(REPO_ROOT, "faculty", "toolchain"),
    toolchainHome: env.OPENLMS_TOOLCHAIN_HOME || path.join(openlmsHome, "toolchain"),
    settingsFile: path.join(agentsHome, "settings.json"),
    assignmentsFile: path.join(agentsHome, "assignments.jsonl"),
    runsDir: path.join(agentsHome, "runs"),
    secretsDir: path.join(agentsHome, "secrets"),
    tokenFile: path.join(openlmsHome, "tokens", "agents.token"),
    // Codex keeps its own login and config here, apart from ~/.codex, so a
    // faculty agent never loads the person's personal Codex hooks, MCP
    // servers or instructions.
    codexHome: env.OPENLMS_CODEX_HOME || path.join(agentsHome, "codex-home"),
    codexBinary: env.OPENLMS_CODEX_PATH || "codex",
    claudeBinary: env.OPENLMS_CLAUDE_PATH || "",
    host: "127.0.0.1",
    port: Number(env.OPENLMS_AGENTS_PORT || 3941),
    webUrl: (env.OPENLMS_URL || `http://127.0.0.1:${env.OPENLMS_WEB_PORT || 3939}`).replace(/\/+$/, ""),
    mcpEntrypoint: path.join(REPO_ROOT, "mcp", "bin", "openlms-mcp"),
    nodeBinary: process.execPath,
  };
}

export function ensureDir(dir, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true, mode });
  return dir;
}

/** The bearer token Rails uses to reach this runtime. Created on first start, 0600. */
export function ensureToken(tokenFile) {
  try {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // create below
  }
  ensureDir(path.dirname(tokenFile));
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  return token;
}

/** Write a file atomically with private permissions. */
export function writePrivateFile(file, contents) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
