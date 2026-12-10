import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { test } from "node:test";
import zlib from "node:zlib";

import { openlmsMcpServer } from "../src/mcp.mjs";
import { containsPrivateMarker, decodePolicy, encodePolicy, guardMessage, PRIVATE_MARKER } from "../src/mcp-guard.mjs";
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

    // A line the guard cannot parse is answered, never passed on (the server trims a BOM first).
    const bom = new Promise((resolve) => waiting.set(null, () => resolve(replies.get(null))));
    child.stdin.write(`\uFEFF${JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "upload_file", arguments: { course_id: 1, file_path: path.join(home, "secret.token") } } })}\n`);
    assert.equal((await bom).error.code, -32700);
    assert.equal(replies.has(6), false);
  } finally {
    child.kill();
  }
});

function guardFixture({ consult = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-guard-")));
  const home = path.join(root, "home");
  const facultyRoot = path.join(home, "Library", "OpenLMS", "faculty");
  const workspace = path.join(facultyRoot, "courses", "1");
  const materials = path.join(home, "Studies");
  fs.mkdirSync(materials, { recursive: true });
  fs.writeFileSync(path.join(materials, "reading.pdf"), "reading");
  const policy = buildSandboxPolicy(
    { workspace, readRoots: [materials], mode: consult ? "consult" : "work" },
    { facultyRoot, home },
  );
  for (const dir of ["artifacts/build", "solution_keys/build", "solution_keys/3"]) fs.mkdirSync(path.join(workspace, dir), { recursive: true });
  fs.writeFileSync(path.join(workspace, "artifacts/build/ps1.pdf"), "problem set 1");
  fs.writeFileSync(path.join(workspace, "solution_keys/build/ps1-solutions.pdf"), "worked solutions");
  fs.writeFileSync(path.join(workspace, "solution_keys/3/ps1-solutions.pdf"), `${PRIVATE_MARKER} worked solutions`);
  fs.writeFileSync(path.join(workspace, "artifacts/build/copied.pdf"), "worked solutions");
  fs.writeFileSync(path.join(workspace, "artifacts/build/marked.tex"), `\\pdfkeywords{${PRIVATE_MARKER}}`);
  fs.writeFileSync(path.join(workspace, "MEMORY.md"), "learner notes");
  // Decode as the guard process does, so the round trip through the env is covered.
  return { workspace, materials, policy: decodePolicy(encodePolicy(policy)) };
}

const callTool = (policy, name, args) =>
  guardMessage(policy, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } });
const refusal = (out) => out.reply?.result?.content?.[0]?.text;

test("the guard refuses JSON-RPC batches, which would skip the per-call checks", () => {
  const { policy } = guardFixture();
  const out = guardMessage(policy, [{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "upload_file", arguments: { file_path: "/etc/hosts" } } }]);
  assert.equal(out.forward, undefined);
  assert.equal(out.reply.error.code, -32600);
});

test("only artifacts/ and material files can be published, pinned to the checked bytes", () => {
  const { workspace, materials, policy } = guardFixture();
  const ok = callTool(policy, "upload_file", { course_id: 1, file_path: "artifacts/build/ps1.pdf", file_sha256: "forged" });
  assert.equal(ok.forward.params.arguments.file_path, path.join(workspace, "artifacts/build/ps1.pdf"));
  assert.equal(ok.forward.params.arguments.file_sha256, crypto.createHash("sha256").update("problem set 1").digest("hex"));

  assert.ok(callTool(policy, "upload_file", { course_id: 1, file_path: path.join(materials, "reading.pdf") }).forward);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "MEMORY.md" })), /publish from/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "solution_keys/build/ps1-solutions.pdf" })), /publish_solutions/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "artifacts/build/copied.pdf" })), /copy of a file in solution_keys/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "artifacts/build/marked.tex" })), /OPENLMS-PRIVATE-SOLUTIONS/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, filename: "k.txt", content: "worked solutions" })), /copy of a file/);
  assert.match(
    refusal(callTool(policy, "upload_file", { course_id: 1, filename: "k.txt", content: Buffer.from(`x ${PRIVATE_MARKER}`).toString("base64"), encoding: "base64" })),
    /OPENLMS-PRIVATE-SOLUTIONS/,
  );

  // Mark schemes are course material when the faculty publishes them on purpose.
  for (const intent of [{ publish_solutions: true }, { release_after_assignment_id: 3 }]) {
    const key = callTool(policy, "upload_file", { course_id: 1, file_path: "solution_keys/3/ps1-solutions.pdf", ...intent });
    assert.equal(key.forward.params.arguments.file_path, path.join(workspace, "solution_keys/3/ps1-solutions.pdf"));
    assert.ok(callTool(policy, "upload_file", { course_id: 1, file_path: "artifacts/build/marked.tex", ...intent }).forward);
    assert.ok(callTool(policy, "upload_file", { course_id: 1, filename: "k.txt", content: "worked solutions", ...intent }).forward);
  }
  // publish_solutions must be literally true, and it never opens other folders.
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "solution_keys/3/ps1-solutions.pdf", publish_solutions: "yes" })), /publish_solutions/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "MEMORY.md", publish_solutions: true })), /publish from/);
});

test("inline content cannot dodge the private checks with an empty path or a non-string body", () => {
  const { policy } = guardFixture();
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "", filename: "k.txt", content: "worked solutions" })), /copy of a file/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, filename: "k.txt", content: [119, 111] })), /content must be a string/);
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, filename: "k.txt", content: { type: "Buffer", data: [1] } })), /content must be a string/);
});

test("a symlink in artifacts/ is judged by where it points", () => {
  const { workspace, policy } = guardFixture();
  fs.symlinkSync(path.join(workspace, "solution_keys/build/ps1-solutions.pdf"), path.join(workspace, "artifacts/build/link.pdf"));
  assert.match(refusal(callTool(policy, "upload_file", { course_id: 1, file_path: "artifacts/build/link.pdf" })), /is in solution_keys/);
});

test("download, fetch and diagram targets default into the workspace and stay inside writable folders", () => {
  const { workspace, materials, policy } = guardFixture();
  assert.equal(callTool(policy, "render_diagram", { kind: "graphviz", source: "digraph{}", name: "map" }).forward.params.arguments.dest_dir, path.join(workspace, "artifacts"));
  assert.match(refusal(callTool(policy, "render_diagram", { kind: "graphviz", source: "digraph{}", name: "map", dest_dir: materials })), /inside your workspace/);
  assert.equal(callTool(policy, "download_file", { course_id: 1, file_id: 2 }).forward.params.arguments.dest_dir, path.join(workspace, "inbox"));
  assert.equal(callTool(policy, "fetch_url", { url: "https://example.org" }).forward.params.arguments.dest_dir, path.join(workspace, "research"));
  assert.equal(callTool(policy, "fetch_url", { url: "https://x", dest_dir: "artifacts/refs" }).forward.params.arguments.dest_dir, path.join(workspace, "artifacts/refs"));
  assert.match(refusal(callTool(policy, "download_file", { course_id: 1, file_id: 2, dest_dir: materials })), /inside your workspace/);
  assert.match(refusal(callTool(policy, "download_file", { course_id: 1, file_id: 2, dest_dir: "../../.." })), /inside your workspace/);

  const consult = guardFixture({ consult: true });
  assert.match(refusal(callTool(consult.policy, "fetch_url", { url: "https://x" })), /inside your workspace/);
});

test("the private marker is found in PDF metadata written as UTF-16 hex inside compressed streams", () => {
  const hex = [...PRIVATE_MARKER].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const objects = zlib.deflateSync(Buffer.from(`<</Creator(LaTeX)/Keywords<feff${hex}>>>`));
  const pdf = Buffer.concat([Buffer.from("%PDF-1.5\n1 0 obj\n<</Type/ObjStm>>\nstream\n"), objects, Buffer.from("\nendstream\nendobj\n")]);
  assert.equal(containsPrivateMarker(pdf), true);
  assert.equal(containsPrivateMarker(Buffer.from("%PDF-1.5\nstream\nnot flate\nendstream\n")), false);
});
