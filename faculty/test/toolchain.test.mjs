import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { build, outputPlan, parseTexLog, present, PRIVATE_MARKER } from "../toolchain/lib/doc.mjs";
import { pageOf, search, walk } from "../toolchain/lib/materials.mjs";

const has = (cmd) => spawnSync(cmd, ["--version"]).status === 0;
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-toolchain-")));

test("parseTexLog keeps what an author must fix and drops package chatter", () => {
  const log = [
    "! Undefined control sequence.",
    "l.12 \\foo",
    "! LaTeX Error: File `lipsum.sty' not found.",
    "\\@missingfileerror ...or: File `#1.#2' not found.}",
    "Overfull \\hbox (14.2pt too wide) in paragraph at lines 30--31",
    "Overfull \\hbox (0.4pt too wide) in paragraph at lines 40--41",
    "LaTeX Warning: Reference `eq:1' on page 2 undefined on input line 55.",
    "LaTeX Warning: There were undefined references.",
    "Package shellesc Warning: Shell escape disabled on input line 73.",
    "Package natbib Warning: Citation `knuth' on page 1 undefined on input line 9.",
    "Missing character: There is no ∯ in font lmroman10-regular!",
  ].join("\n");
  const parsed = parseTexLog(log);
  assert.deepEqual(parsed.errors[0], { message: "Undefined control sequence", line: 12 });
  assert.deepEqual(parsed.missingFiles, ["lipsum.sty"]);
  assert.deepEqual(parsed.warnings.map((w) => [w.kind, w.line]), [["overfull", 30], ["undefined", 55], ["undefined", 9]]);
  assert.equal(parsed.missingChars.length, 1);
});

test("learner copies build into artifacts/build and answer keys into solution_keys/build", () => {
  const ws = "/w/courses/1";
  assert.deepEqual(outputPlan(`${ws}/artifacts/week1/notes.tex`), {
    slug: "notes",
    isPrivate: false,
    outDir: `${ws}/artifacts/build`,
    name: "notes",
  });
  const key = outputPlan(`${ws}/artifacts/notes.tex`, { solutions: true });
  assert.equal(key.outDir, `${ws}/solution_keys/build`);
  assert.equal(key.name, "notes-solutions");
  assert.equal(outputPlan(`${ws}/solution_keys/rubric.tex`).isPrivate, true);
  const nested = outputPlan(`${ws}/artifacts/solution_keys/x.tex`);
  assert.deepEqual([nested.isPrivate, nested.outDir], [true, `${ws}/solution_keys/build`], "never a build folder inside artifacts/");
  assert.equal(outputPlan("/scratch/x.tex").outDir, "/scratch/build");
});

test("the printed report leads with the verdict and uses workspace-relative paths", () => {
  const out = present(
    { ok: true, errors: [], warnings: [], outputs: [{ path: "/w/artifacts/build/a.pdf", pages: 2 }], preview: "/w/artifacts/build/preview/a.png", variant: "learner", source: "/w/artifacts/a.tex" },
    "/w",
  );
  assert.deepEqual(Object.keys(out).slice(0, 4), ["ok", "errors", "warnings", "outputs"]);
  assert.equal(out.outputs[0].path, "artifacts/build/a.pdf");
  assert.equal(out.preview, "artifacts/build/preview/a.png");
});

test("PDF hits map back to their page", () => {
  const lines = "page one\n\fpage two\nmore two\n\f\fpage four".split("\n");
  assert.equal(pageOf(lines, 1), 1);
  assert.equal(pageOf(lines, 2), 2);
  assert.equal(pageOf(lines, 3), 2);
  assert.equal(pageOf(lines, 4), 4);
});

test("materials search follows sources/ links and reads Word files", { skip: !has("rg") || !has("pandoc") }, () => {
  const root = tmp();
  const material = path.join(root, "material");
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(material, "sub"), { recursive: true });
  fs.mkdirSync(path.join(ws, "sources"), { recursive: true });
  fs.writeFileSync(path.join(material, "notes.md"), "Eigenvalues of a matrix\n");
  spawnSync("pandoc", ["-o", path.join(material, "sub", "sheet.docx")], { input: "Find the eigenvalue of $A$.\n" });
  fs.symlinkSync(material, path.join(ws, "sources", "linalg"));
  fs.symlinkSync(material, path.join(material, "loop")); // a cycle must not hang the walk

  const cwd = process.cwd();
  process.chdir(ws);
  try {
    assert.equal(walk(["sources"]).filter((f) => f.display.endsWith("notes.md")).length, 1);
    const { hits } = search("eigenvalue", ["sources"], { indexDir: ".index/materials", ignoreCase: true });
    assert.deepEqual(hits.map((h) => h.file), ["sources/linalg/notes.md", "sources/linalg/sub/sheet.docx"]);
    assert.ok(fs.existsSync(".index/materials/manifest.json"));
    assert.throws(() => search("(", ["sources"], { indexDir: ".index/materials" }), /regex parse error/);
    const capped = search("e", ["sources"], { indexDir: ".index/materials", max: 1 });
    assert.equal(capped.hits.filter((h) => !h.context).length, 1);
    assert.equal(capped.truncated, true);
  } finally {
    process.chdir(cwd);
  }
});

const cacheDir = process.env.TECTONIC_CACHE_DIR || path.join(os.homedir(), "Library", "Application Support", "OpenLMS", "toolchain", "tectonic");
const canBuild = has("tectonic") && fs.existsSync(cacheDir);
test("one source builds a learner copy without solutions and a marked answer key", { skip: !canBuild }, () => {
  process.env.TECTONIC_CACHE_DIR = cacheDir;
  const ws = tmp();
  fs.mkdirSync(path.join(ws, "artifacts"));
  const source = path.join(ws, "artifacts", "set1.tex");
  fs.writeFileSync(
    source,
    "\\documentclass{openlms}\\title{Set 1}\\begin{document}\\begin{problem}[2] $1+1$?\\end{problem}\\begin{solution}It is 2.\\end{solution}\\end{document}\n",
  );
  const learner = build(source, { preview: false });
  assert.equal(learner.ok, true, JSON.stringify(learner.errors));
  const text = (pdf) => spawnSync("pdftotext", [pdf, "-"], { encoding: "utf8" }).stdout;
  assert.match(text(learner.outputs[0].path), /Problem 1/);
  assert.doesNotMatch(text(learner.outputs[0].path), /It is 2|OPENLMS-PRIVATE/);
  assert.doesNotMatch(fs.readFileSync(path.join(ws, "artifacts", "build", "set1.log"), "utf8"), /It is 2/, "answers never reach the learner log");
  assert.throws(() => build(source, { docx: true }), /needs a \.md source/, "pandoc would keep the solutions in a Word file");

  const key = build(source, { solutions: true, preview: false });
  assert.equal(key.ok, true, JSON.stringify(key.errors));
  assert.equal(key.outputs[0].path, path.join(ws, "solution_keys", "build", "set1-solutions.pdf"));
  assert.match(text(key.outputs[0].path), /It is 2/);
  assert.match(spawnSync("pdfinfo", [key.outputs[0].path], { encoding: "utf8" }).stdout, new RegExp(PRIVATE_MARKER));

  // A key built as a learner copy by mistake is refused and removed from artifacts/.
  fs.writeFileSync(source, fs.readFileSync(source, "utf8").replace("{openlms}", "[solutions]{openlms}"));
  const leak = build(source, { preview: false });
  assert.equal(leak.ok, false);
  assert.equal(fs.existsSync(path.join(ws, "artifacts", "build", "set1.pdf")), false);
  assert.deepEqual(fs.readdirSync(path.join(ws, "artifacts")).filter((f) => f.startsWith(".")), [], "driver files are cleaned up");
});

test("answer keys are marked whatever the class, and mark schemes in solution_keys/ show their solutions", { skip: !canBuild }, () => {
  process.env.TECTONIC_CACHE_DIR = cacheDir;
  const ws = tmp();
  fs.mkdirSync(path.join(ws, "artifacts"));
  fs.mkdirSync(path.join(ws, "solution_keys"));
  const marked = (pdf) => spawnSync("pdfinfo", [pdf], { encoding: "utf8" }).stdout.includes(PRIVATE_MARKER);

  const slides = path.join(ws, "artifacts", "deck.tex");
  fs.writeFileSync(slides, "\\documentclass{beamer}\\usetheme{openlms}\\begin{document}\\begin{frame}{A}x\\end{frame}\\end{document}\n");
  const deck = build(slides, { solutions: true, preview: false });
  assert.equal(deck.ok, true, JSON.stringify(deck.errors));
  assert.ok(marked(deck.outputs[0].path), "beamer drops end-of-document material, so the marker goes on the last page");

  const scheme = path.join(ws, "solution_keys", "scheme.tex");
  fs.writeFileSync(scheme, "\\documentclass{openlms}\\begin{document}\\begin{solution}Award 2 marks.\\end{solution}\\end{document}\n");
  const key = build(scheme, { preview: false });
  assert.equal(key.ok, true, JSON.stringify(key.errors));
  assert.ok(marked(key.outputs[0].path));
  assert.match(spawnSync("pdftotext", [key.outputs[0].path, "-"], { encoding: "utf8" }).stdout, /Award 2 marks/);
});
