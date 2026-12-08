import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { test } from "node:test";

import { guardLine } from "../src/mcp-guard.mjs";
import { openlmsMcpServer } from "../src/mcp.mjs";
import { buildSandboxPolicy } from "../src/sandbox.mjs";

// Runs the real guard in front of a stub MCP server that echoes what reached it.
test("the MCP guard refuses uploads of files outside the run's folders", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-guard-")));
  const home = path.join(root, "home");
  const facultyRoot = path.join(home, "Library", "OpenLMS", "faculty");
  const materials = path.join(home, "Studies");
  fs.mkdirSync(materials, { recursive: true });
  fs.writeFileSync(path.join(materials, "notes.pdf"), "x");
  fs.writeFileSync(path.join(home, "secret.token"), "s");
  fs.symlinkSync(path.join(home, "secret.token"), path.join(materials, "link.pdf"));
  const policy = buildSandboxPolicy(
    { workspace: path.join(facultyRoot, "courses", "1"), readRoots: [materials] },
    { facultyRoot, home },
  );
  const stub = path.join(root, "stub-mcp.mjs");
  fs.writeFileSync(
    stub,
    `import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { reached: m.params } }) + "\\n");
});`,
  );

  const spec = openlmsMcpServer({ nodeBinary: process.execPath, mcpEntrypoint: stub, webUrl: "http://x", openlmsHome: home }, policy);
  const child = spawn(spec.command, spec.args, { env: spec.env, stdio: ["pipe", "pipe", "inherit"] });
  const replies = new Map();
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    replies.set(m.id, m);
    waiting.get(m.id)?.();
  });
  const call = (id, args) =>
    new Promise((resolve) => {
      waiting.set(id, () => resolve(replies.get(id)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "upload_file", arguments: args } })}\n`);
    });

  try {
    const outside = await call(1, { course_id: 1, file_path: path.join(home, "secret.token") });
    assert.equal(outside.result.isError, true);
    assert.equal(outside.result.reached, undefined, "never reaches the MCP server");

    const viaLink = await call(2, { course_id: 1, file_path: path.join(materials, "link.pdf") });
    assert.equal(viaLink.result.isError, true, "a symlink out of the materials is refused");

    const climbing = await call(3, { course_id: 1, file_path: "../../../secret.token" });
    assert.equal(climbing.result.isError, true);

    const inside = await call(4, { course_id: 1, file_path: path.join(materials, "notes.pdf") });
    assert.equal(inside.result.reached.arguments.file_path, path.join(materials, "notes.pdf"));

    const inline = await call(5, { course_id: 1, content: "hi", filename: "a.txt" });
    assert.deepEqual(inline.result.reached.arguments, { course_id: 1, content: "hi", filename: "a.txt" });
  } finally {
    child.kill();
  }
});

test("every call in a JSON-RPC batch is checked; allowed calls stay one batch", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-guard-batch-")));
  const home = path.join(root, "home");
  const facultyRoot = path.join(home, "Library", "OpenLMS", "faculty");
  const materials = path.join(home, "Studies");
  fs.mkdirSync(materials, { recursive: true });
  const policy = buildSandboxPolicy({ workspace: path.join(facultyRoot, "courses", "course-1"), readRoots: [materials] }, { facultyRoot, home });
  const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  const mixed = guardLine(policy, [
    call(1, "upload_file", { course_id: 1, file_path: path.join(home, "secret.token") }),
    call(2, "faculty_open_course", { course_id: 1, code: "X", title: "X", department: "X", materials: [home] }),
    call(3, "upload_file", { course_id: 1, file_path: path.join(materials, "notes.pdf") }),
    { jsonrpc: "2.0", id: 4, method: "tools/list" },
  ]);
  assert.deepEqual(mixed.replies.map((r) => [r.id, r.result.isError]), [[1, true], [2, true]]);
  assert.deepEqual(mixed.forward.map((m) => m.id), [3, 4], "the rest still go on as a batch");

  const clean = guardLine(policy, [{ jsonrpc: "2.0", id: 5, method: "tools/list" }]);
  assert.ok(Array.isArray(clean.forward));
  assert.deepEqual(clean.replies, []);
  assert.equal(guardLine(policy, [call(6, "upload_file", { course_id: 1, file_path: "/etc/passwd" })]).forward, null);
  const single = guardLine(policy, call(7, "list_modules", { course_id: 1 }));
  assert.equal(single.forward.id, 7);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the guard tells the MCP server its local paths are checked", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-guard-env-")));
  const home = path.join(root, "home");
  const facultyRoot = path.join(home, "faculty");
  const policy = buildSandboxPolicy({ workspace: path.join(facultyRoot, "courses", "course-9") }, { facultyRoot, home });
  const stub = path.join(root, "stub-env.mjs");
  fs.writeFileSync(stub, `process.stdout.write(JSON.stringify({ guarded: process.env.OPENLMS_MCP_GUARDED ?? null, policy: process.env.OPENLMS_MCP_POLICY ?? null }) + "\\n");`);
  const spec = openlmsMcpServer({ nodeBinary: process.execPath, mcpEntrypoint: stub, webUrl: "http://x", openlmsHome: home }, policy, { role: "course", scopedCourseId: 9 });
  const seen = await new Promise((resolve) => {
    const child = spawn(spec.command, spec.args, { env: spec.env, stdio: ["pipe", "pipe", "inherit"] });
    readline.createInterface({ input: child.stdout }).once("line", (l) => {
      child.kill();
      resolve(JSON.parse(l));
    });
  });
  assert.deepEqual(seen, { guarded: "1", policy: null });
  fs.rmSync(root, { recursive: true, force: true });
});
