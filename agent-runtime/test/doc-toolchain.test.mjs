import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { docToolchainRoots, withDocToolchain, workspaceCacheEnv } from "../src/doc-toolchain.mjs";
import { buildSandboxPolicy } from "../src/sandbox.mjs";
import { claudeSandboxSettings } from "../src/providers/claude/claude-provider.mjs";
import { codexRunConfig } from "../src/providers/codex/codex-provider.mjs";

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-doctools-")));
  const openlmsHome = path.join(root, "OpenLMS");
  const config = {
    openlmsHome,
    facultyRoot: path.join(openlmsHome, "faculty"),
    toolchainDir: path.join(root, "repo", "faculty", "toolchain"),
    toolchainHome: path.join(openlmsHome, "toolchain"),
    nodeBinary: "/opt/node/bin/node",
  };
  fs.mkdirSync(path.join(config.toolchainDir, "bin"), { recursive: true });
  fs.mkdirSync(path.join(config.toolchainHome, "py", "bin"), { recursive: true });
  return { root, config };
}

test("shells get the document tools first on PATH and the shared TeX cache", () => {
  const { config } = fixture();
  const env = withDocToolchain({ PATH: "/usr/bin:/bin", HOME: "/Users/me" }, config);
  assert.deepEqual(env.PATH.split(":").slice(0, 3), [
    path.join(config.toolchainDir, "bin"),
    path.join(config.toolchainHome, "py", "bin"),
    "/opt/node/bin",
  ]);
  assert.ok(env.PATH.endsWith("/usr/bin:/bin"));
  assert.equal(env.TECTONIC_CACHE_DIR, path.join(config.toolchainHome, "tectonic"));
  assert.equal(env.HOME, "/Users/me");
});

test("only toolchain folders that exist and hold no courses are mounted", () => {
  const { config } = fixture();
  assert.deepEqual(docToolchainRoots(config), [config.toolchainDir, config.toolchainHome]);
  assert.deepEqual(docToolchainRoots({ ...config, toolchainHome: path.join(config.openlmsHome, "missing") }), [config.toolchainDir]);
  fs.mkdirSync(config.facultyRoot, { recursive: true });
  assert.deepEqual(docToolchainRoots({ ...config, toolchainHome: config.openlmsHome }), [config.toolchainDir], "never the whole install");
});

test("matplotlib and fontconfig caches live in each course's own workspace", () => {
  const { config } = fixture();
  const policy = buildSandboxPolicy({ workspace: path.join(config.facultyRoot, "courses", "1") }, config);
  const env = workspaceCacheEnv(policy);
  assert.equal(env.MPLCONFIGDIR, path.join(policy.workspace, ".cache", "matplotlib"));
  const run = codexRunConfig({ policy, mcpServer: { command: "node", args: [], env: {} }, toolchain: [] });
  assert.deepEqual(run.shell_environment_policy.set, env);
});

test("Claude reopens the toolchain inside the denied install, read only", () => {
  const { config } = fixture();
  const policy = buildSandboxPolicy({ workspace: path.join(config.facultyRoot, "courses", "1") }, config);
  const sandbox = claudeSandboxSettings(policy, ["/opt/homebrew", ...docToolchainRoots(config)]).filesystem;
  assert.ok(sandbox.denyRead.includes(config.openlmsHome));
  assert.ok(sandbox.allowRead.includes(config.toolchainHome), "the TeX cache and Python sit under OPENLMS_HOME");
  assert.ok(!sandbox.allowRead.includes("/opt/homebrew"), "folders that were never denied need no reopening");
  assert.deepEqual(sandbox.allowWrite, [policy.workspace, policy.tmpdir], "the toolchain is never writable");
});

test("Codex mounts the toolchain read only", () => {
  const { config } = fixture();
  const policy = buildSandboxPolicy({ workspace: path.join(config.facultyRoot, "courses", "1") }, config);
  const run = codexRunConfig({ policy, mcpServer: { command: "node", args: [], env: {} }, toolchain: docToolchainRoots(config) });
  const rules = run.permissions[run.default_permissions].filesystem;
  assert.equal(rules[config.toolchainHome], "read");
  assert.equal(rules[config.toolchainDir], "read");
});
