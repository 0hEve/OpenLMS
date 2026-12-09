import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildSandboxPolicy, canRead, canWrite, SandboxError, tooBroad } from "../src/sandbox.mjs";
import { claudeSandboxSettings, globBase, pathViolation, toolViolation } from "../src/providers/claude/claude-provider.mjs";
import { codexRunConfig, DISABLED_FEATURES, toolchainReadRoots } from "../src/providers/codex/codex-provider.mjs";

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-sandbox-")));
  const home = path.join(root, "home");
  const facultyRoot = path.join(home, "Library", "Application Support", "OpenLMS", "faculty");
  const materials = path.join(home, "Studies", "MATH242");
  fs.mkdirSync(facultyRoot, { recursive: true });
  fs.mkdirSync(materials, { recursive: true });
  fs.writeFileSync(path.join(materials, "notes.tex"), "x");
  return { root, home, facultyRoot, materials, workspace: path.join(facultyRoot, "courses", "42") };
}

test("builds a policy with the workspace writable and materials read only", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [f.materials] }, { facultyRoot: f.facultyRoot, home: f.home });
  assert.equal(policy.workspace, f.workspace);
  assert.deepEqual(policy.readRoots, [f.materials]);
  assert.deepEqual(policy.writeRoots, [f.workspace]);
  assert.ok(fs.statSync(f.workspace).isDirectory(), "workspace is created");

  assert.ok(canRead(policy, path.join(f.materials, "notes.tex")));
  assert.ok(canWrite(policy, path.join(f.workspace, "syllabus.tex")));
  assert.ok(canWrite(policy, "relative/inside.md"));
  assert.ok(!canWrite(policy, path.join(f.materials, "notes.tex")));
  assert.ok(!canRead(policy, path.join(f.home, ".zshrc")));
  assert.ok(!canRead(policy, path.join(f.workspace, "..", "43", "solution_keys", "a.md")));
});

test("rejects a workspace outside the faculty root", () => {
  const f = fixture();
  assert.throws(
    () => buildSandboxPolicy({ workspace: path.join(f.home, "elsewhere") }, { facultyRoot: f.facultyRoot, home: f.home }),
    SandboxError,
  );
  assert.throws(() => buildSandboxPolicy({ workspace: f.facultyRoot }, { facultyRoot: f.facultyRoot, home: f.home }), SandboxError);
  assert.throws(() => buildSandboxPolicy({ workspace: "relative" }, { facultyRoot: f.facultyRoot, home: f.home }), SandboxError);
});

test("rejects material folders that are too broad or missing", () => {
  const f = fixture();
  const config = { facultyRoot: f.facultyRoot, home: f.home };
  for (const bad of ["/", f.home, path.join(f.home, "Library"), path.dirname(f.facultyRoot), path.join(f.home, "missing")]) {
    assert.throws(() => buildSandboxPolicy({ workspace: f.workspace, readRoots: [bad] }, config), SandboxError, bad);
  }
});

test("an attached file is readable on its own, never its folder, and never writable", () => {
  const f = fixture();
  const file = path.join(f.materials, "notes.tex");
  fs.writeFileSync(path.join(f.materials, "other.tex"), "y");
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [file] }, { facultyRoot: f.facultyRoot, home: f.home });
  assert.deepEqual(policy.readRoots, [file]);
  assert.ok(canRead(policy, file));
  assert.ok(!canRead(policy, path.join(f.materials, "other.tex")));
  assert.ok(!canWrite(policy, file));
  assert.throws(
    () => buildSandboxPolicy({ workspace: f.workspace, readRoots: [path.join(f.home, ".ssh", "id_ed25519")] }, { facultyRoot: f.facultyRoot, home: f.home }),
    SandboxError,
  );
});

test("a symlink inside the workspace cannot widen the box", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace }, { facultyRoot: f.facultyRoot, home: f.home });
  fs.symlinkSync(f.home, path.join(f.workspace, "escape"));
  assert.ok(!canRead(policy, path.join(f.workspace, "escape", "Studies")));
  assert.ok(!canWrite(policy, path.join(f.workspace, "escape", "x.txt")));
});

test("Claude path guard denies file tools outside the box", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [f.materials] }, { facultyRoot: f.facultyRoot, home: f.home });
  assert.equal(pathViolation(policy, "Read", { file_path: path.join(f.materials, "notes.tex") }), null);
  assert.equal(pathViolation(policy, "Write", { file_path: path.join(f.workspace, "a.md") }), null);
  assert.match(pathViolation(policy, "Read", { file_path: path.join(f.home, ".ssh", "id_ed25519") }), /outside/);
  assert.match(pathViolation(policy, "Edit", { file_path: path.join(f.materials, "notes.tex") }), /workspace/);
  assert.match(pathViolation(policy, "Glob", { pattern: `${f.home}/**/*.pdf` }), /outside/);
  assert.equal(pathViolation(policy, "Glob", { pattern: "**/*.tex" }), null);
  assert.equal(pathViolation(policy, "WebSearch", { query: "linear algebra syllabus" }), null);
});

test("Claude sandbox settings keep materials read only and home unreadable", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [f.materials] }, { facultyRoot: f.facultyRoot, home: f.home });
  const sandbox = claudeSandboxSettings(policy, []);
  assert.equal(sandbox.enabled, true);
  assert.equal(sandbox.allowUnsandboxedCommands, false);
  assert.ok(sandbox.filesystem.allowWrite.includes(f.workspace));
  assert.ok(!sandbox.filesystem.allowWrite.includes(f.materials));
  assert.ok(sandbox.filesystem.denyWrite.includes(f.materials));
  assert.ok(sandbox.filesystem.allowRead.includes(f.materials));
});

test("Claude shells cannot read an install that lives outside home", () => {
  const f = fixture();
  const install = path.join(f.root, "Volumes", "Study", "OpenLMS");
  const facultyRoot = path.join(install, "faculty");
  const policy = buildSandboxPolicy(
    { workspace: path.join(facultyRoot, "courses", "1"), readRoots: [f.materials] },
    { facultyRoot, home: f.home },
  );
  const { denyRead, allowRead } = claudeSandboxSettings(policy, []).filesystem;
  assert.ok(denyRead.includes(install), "secrets.env, tokens and other courses are denied");
  assert.ok(denyRead.includes("/Volumes"));
  assert.ok(allowRead.includes(policy.workspace), "the run's own workspace is reopened");
  assert.ok(!allowRead.includes(install));
});

test("Codex config maps the policy to a permission profile and the MCP server", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [f.materials] }, { facultyRoot: f.facultyRoot, home: f.home });
  const config = codexRunConfig({
    policy,
    mcpServer: { command: "/usr/bin/node", args: ["/repo/mcp/bin/openlms-mcp"], env: { OPENLMS_URL: "http://127.0.0.1:3939" } },
    toolchain: ["/opt/homebrew"],
  });
  const fsRules = config.permissions[config.default_permissions].filesystem;
  assert.equal(fsRules[":minimal"], "read");
  assert.equal(fsRules[f.materials], "read");
  assert.equal(fsRules[f.workspace], "write");
  assert.equal(fsRules["/opt/homebrew"], "read");
  assert.equal(fsRules[f.home], undefined);
  assert.equal(config.mcp_servers.openlms.command, "/usr/bin/node");
});

test("system folders are refused under their macOS real paths too", () => {
  const f = fixture();
  const build = (dir) => () => buildSandboxPolicy({ workspace: f.workspace, readRoots: [dir] }, { facultyRoot: f.facultyRoot, home: f.home });
  for (const dir of ["/etc", "/private/etc", "/var", "/private/var", "/tmp", "/Library/Keychains", os.tmpdir()]) {
    if (!fs.existsSync(dir)) continue;
    assert.throws(build(dir), /too broad/, dir);
  }
  assert.ok(tooBroad("/Users/someone-else/Documents", "/Users/me"), "another account's home");
  assert.ok(!tooBroad("/Users/me/Documents/MATH242", "/Users/me"));
  assert.ok(tooBroad("/Users/me/.local/share/keys", "/Users/me"));
});

test("folders inside a cloud drive can be shared, but not a whole drive or the rest of ~/Library", () => {
  const home = "/Users/me";
  const lib = (...p) => path.join(home, "Library", ...p);
  for (const ok of [
    lib("CloudStorage", "OneDrive-Uni", "Documents", "MIT 1.050"),
    lib("CloudStorage", "GoogleDrive-me@example.com", "My Drive", "notes.pdf"),
    lib("Mobile Documents", "com~apple~CloudDocs", "Physics"),
    lib("Mobile Documents", "iCloud~md~obsidian", "Documents", "Vault"),
  ]) {
    assert.ok(!tooBroad(ok, home), ok);
  }
  for (const bad of [
    lib("CloudStorage"),
    lib("CloudStorage", "OneDrive-Uni"),
    lib("Mobile Documents"),
    lib("Mobile Documents", "com~apple~CloudDocs"),
    lib("Mobile Documents", "iCloud~md~obsidian"),
    lib("Mobile Documents", "iCloud~md~obsidian", "Documents"),
    lib("Mobile Documents", "iCloud~md~obsidian", "Library", "state"),
    lib("Keychains"),
    lib("Application Support", "Notes"),
  ]) {
    assert.ok(tooBroad(bad, home), bad);
  }
});

test("material folders inside OPENLMS_HOME are refused even with a custom faculty root", () => {
  const f = fixture();
  const openlmsHome = path.join(f.root, "olhome");
  const tokens = path.join(openlmsHome, "tokens");
  fs.mkdirSync(tokens, { recursive: true });
  assert.throws(
    () => buildSandboxPolicy({ workspace: f.workspace, readRoots: [tokens] }, { facultyRoot: f.facultyRoot, home: f.home, openlmsHome }),
    /too broad/,
  );
});

test("a department folder under ~/Library is a valid internal read root; the rest of the install is not", () => {
  const f = fixture();
  const config = { facultyRoot: f.facultyRoot, home: f.home };
  const departments = path.join(f.facultyRoot, "departments");
  const dept = path.join(departments, "civil-engineering");
  fs.mkdirSync(dept, { recursive: true });
  const policy = buildSandboxPolicy({ workspace: f.workspace, internalReadRoots: [dept] }, config);
  assert.deepEqual(policy.internalReadRoots, [dept]);
  assert.ok(canRead(policy, path.join(dept, "CONTEXT.md")));
  assert.ok(!canWrite(policy, path.join(dept, "CONTEXT.md")));

  fs.mkdirSync(path.join(f.facultyRoot, "courses", "43"), { recursive: true });
  fs.mkdirSync(path.join(f.home, "Library", "Keychains"), { recursive: true });
  for (const bad of [departments, f.facultyRoot, path.join(f.facultyRoot, "courses", "43"), path.join(f.home, "Library", "Keychains")]) {
    assert.throws(() => buildSandboxPolicy({ workspace: f.workspace, internalReadRoots: [bad] }, config), /not permitted/, bad);
  }
});

test("Glob patterns cannot escape through wildcards or ..", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace, readRoots: [f.materials] }, { facultyRoot: f.facultyRoot, home: f.home });
  assert.equal(globBase("/*/.ssh/*"), "/");
  assert.equal(globBase("/[U]sers/me/.ssh/*"), "/");
  assert.equal(globBase("notes/*.md"), "notes");
  assert.ok(pathViolation(policy, "Glob", { pattern: "/*/.ssh/*" }));
  assert.ok(pathViolation(policy, "Glob", { pattern: "/[U]sers/me/.ssh/*" }));
  assert.ok(pathViolation(policy, "Glob", { pattern: "../../../../etc/*" }));
  assert.ok(pathViolation(policy, "Glob", { pattern: "../../../../etc/*", path: f.workspace }));
  assert.ok(pathViolation(policy, "Glob", { pattern: "**/*.tex", path: f.home }));
  assert.equal(pathViolation(policy, "Glob", { pattern: "**/*.tex", path: f.materials }), null);
  assert.equal(pathViolation(policy, "Glob", { pattern: "notes/*.md" }), null);
  assert.equal(pathViolation(policy, "Grep", { pattern: "theorem", glob: "*.tex", path: f.materials }), null);
});

test("Codex shells get no network by default", () => {
  const f = fixture();
  const policy = buildSandboxPolicy({ workspace: f.workspace }, { facultyRoot: f.facultyRoot, home: f.home });
  const config = codexRunConfig({ policy, mcpServer: { command: "node", args: [], env: {} }, toolchain: [] });
  assert.equal(config.permissions[config.default_permissions].network.enabled, false);
  assert.equal(config.mcp_servers.openlms.default_tools_approval_mode, "approve", "runs never prompt, so MCP writes must be pre-approved");
});

test("toolchain roots never open the home folder or the whole disk", () => {
  const f = fixture();
  const install = (rel) => {
    const file = path.join(f.home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "#!/bin/sh\n", { mode: 0o755 });
    return file;
  };
  const roots = toolchainReadRoots([install("bin/node"), install(".volta/tools/node/bin/node"), "/bin/sh"], { HOME: f.home });
  assert.ok(!roots.includes(f.home), "~/bin/node does not expose home");
  assert.ok(!roots.includes("/"), "/bin/sh does not expose /");
  assert.ok(roots.some((root) => root.startsWith(path.join(f.home, ".volta"))), "known toolchain managers are kept");
  const settings = claudeSandboxSettings(buildSandboxPolicy({ workspace: f.workspace }, { facultyRoot: f.facultyRoot, home: f.home }), roots);
  assert.ok(!settings.filesystem.allowRead.includes(f.home));
});

test("agents never inherit the install's secrets or database settings", async () => {
  const { harnessEnv } = await import("../src/harness-env.mjs");
  const { ClaudeProvider } = await import("../src/providers/claude/claude-provider.mjs");
  const { CodexProvider } = await import("../src/providers/codex/codex-provider.mjs");
  const secrets = { OPENLMS_ENCRYPTION_KEY: "e", OPENLMS_JWT_KEY: "j", OPENLMS_ADMIN_PASSWORD: "p", PGPASSWORD: "pg", DATABASE_URL: "postgres://x" };
  const saved = { ...process.env };
  Object.assign(process.env, secrets);
  try {
    assert.deepEqual(harnessEnv({ ...secrets, HOME: "/h", PATH: "/bin" }), { HOME: "/h", PATH: "/bin" });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-env-"));
    const config = { agentsHome: root, secretsDir: root, codexHome: path.join(root, "codex"), codexBinary: "codex" };
    for (const env of [new ClaudeProvider(config).env(), new CodexProvider(config).env()]) {
      for (const key of Object.keys(secrets)) assert.equal(env[key], undefined, key);
      assert.equal(env.PATH, process.env.PATH);
    }
  } finally {
    for (const key of Object.keys(secrets)) if (!(key in saved)) delete process.env[key];
  }
});

test("Claude WebFetch cannot reach loopback or private networks", async () => {
  const policy = { workspace: "/w", readable: ["/w"], writeRoots: ["/w"] };
  for (const url of ["http://127.0.0.1:3939/api/v1/courses", "http://localhost:3941/runs", "http://[::1]/", "http://169.254.169.254/latest", "http://10.0.0.5/", "http://[::ffff:127.0.0.1]/", "file:///etc/passwd", "http://openlms.local/"]) {
    assert.match(await toolViolation(policy, "WebFetch", { url }), /WebFetch refused/, url);
  }
  assert.equal(await toolViolation(policy, "WebFetch", { url: "https://93.184.215.14/notes.pdf" }), null);
});

test("Codex faculty runs switch off connectors, plugins, browser and computer use", () => {
  for (const feature of ["apps", "plugins", "hooks", "memories", "browser_use", "computer_use", "multi_agent"]) {
    assert.ok(DISABLED_FEATURES.includes(feature), feature);
  }
});
