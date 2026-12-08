import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { test } from "node:test";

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
