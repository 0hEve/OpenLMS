// openlms-doc: build course documents inside the agent sandbox and check them.
//
// LaTeX compiles with Tectonic from the offline cache that `script/openlms/setup
// toolchain` warms (shells have no network), with the house class on the search
// path. Markdown goes through Pandoc to LaTeX (PDF) and to Word (DOCX with
// native equations). Every build returns one JSON report: errors, the warnings
// that matter, page count, font embedding, the solutions-leak check and a
// contact-sheet PNG of the pages for a visual pass.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOOLCHAIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TEX_DIR = path.join(TOOLCHAIN_DIR, "tex");
// Answer keys carry this in their PDF keywords and footer; the MCP publish guard refuses files that do.
export const PRIVATE_MARKER = "OPENLMS-PRIVATE-SOLUTIONS";
const PREVIEW_PAGES = 16;

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  if (res.error?.code === "ENOENT") return { missing: true, status: 127, stdout: "", stderr: `${cmd} is not installed` };
  return { missing: false, status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

/**
 * Where a build of `source` lands: artifacts/build for the learner, solution_keys/build
 * for keys. Anything under solution_keys/ is private, and the outermost artifacts/ or
 * solution_keys/ folder marks the workspace, so artifacts/solution_keys/x.tex still
 * builds into the workspace's own solution_keys/build.
 */
export function outputPlan(source, { solutions = false, out = null } = {}) {
  const dir = path.dirname(source);
  const slug = path.basename(source).replace(/\.[^.]+$/, "");
  let root = null;
  let inKeys = false;
  for (let d = dir; path.dirname(d) !== d; d = path.dirname(d)) {
    const name = path.basename(d);
    if (name === "artifacts" || name === "solution_keys") root = path.dirname(d);
    if (name === "solution_keys") inKeys = true;
  }
  const isPrivate = solutions || inKeys;
  let outDir = root ? path.join(root, isPrivate ? "solution_keys" : "artifacts", "build") : path.join(dir, "build");
  if (out) outDir = path.resolve(out); // warm-up only; the CLI has no --out
  return { slug, isPrivate, outDir, name: solutions ? `${slug}-solutions` : slug };
}

/** The errors and warnings in a TeX log that an author should act on. */
export function parseTexLog(log) {
  const lines = log.split(/\r?\n/);
  const errors = [];
  const missingFiles = new Set();
  const warnings = [];
  const missingChars = new Set();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const missing = line.match(/File `([^']+)' not found/);
    if (missing && !missing[1].includes("#")) missingFiles.add(missing[1]);
    if (line.startsWith("! ")) {
      const message = line.replace(/^(!\s+)+/, "").replace(/\.+$/, "");
      let lineNo = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 30); j++) {
        const m = lines[j].match(/^l\.(\d+)/);
        if (m) {
          lineNo = Number(m[1]);
          break;
        }
      }
      if (!errors.some((e) => e.message === message && e.line === lineNo)) errors.push({ message, line: lineNo });
      continue;
    }
    const overfull = line.match(/^Overfull \\[hv]box \(([\d.]+)pt too (?:wide|high)\).*?lines? (\d+)/);
    if (overfull && Number(overfull[1]) > 1) {
      warnings.push({ kind: "overfull", line: Number(overfull[2]), message: `content ${overfull[1]}pt past the margin` });
      continue;
    }
    const latex = line.match(/^(?:LaTeX|Package (\S+)) Warning: (.*)$/);
    if (latex) {
      let message = latex[2];
      for (let j = i + 1; j < lines.length && /^\(\S*\)\s/.test(lines[j]); j++) message += ` ${lines[j].replace(/^\(\S*\)\s+/, "")}`;
      if (/There were undefined|Label\(s\) may have changed|Rerun to get/.test(message)) continue;
      if (latex[1] && !/undefined|not found|missing/i.test(message)) continue; // package chatter
      const where = message.match(/on input line (\d+)/);
      warnings.push({ kind: /undefined/i.test(message) ? "undefined" : "latex", line: where ? Number(where[1]) : null, message });
      continue;
    }
    const glyph = line.match(/^Missing character: There is no (.+?) in font (.+?)!/);
    if (glyph) missingChars.add(`${glyph[1]} (${glyph[2]})`);
  }
  return { errors, missingFiles: [...missingFiles], warnings: dedupe(warnings), missingChars: [...missingChars] };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((w) => {
    const key = `${w.kind}:${w.line}:${w.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function tectonic(input, outDir, { online = false } = {}) {
  const args = ["-X", "compile", "--keep-logs", "-Z", `search-path=${TEX_DIR}`, "--outdir", outDir, input];
  if (!online) args.splice(2, 0, "--only-cached");
  return run("tectonic", args, { cwd: path.dirname(input) });
}

/** Facts about a finished PDF: pages, keywords, fonts that are not embedded, private marker. */
export function inspectPdf(pdf) {
  const info = run("pdfinfo", [pdf]);
  const pages = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1] || 0);
  const keywords = info.stdout.match(/^Keywords:\s+(.*)$/m)?.[1] || "";
  const fonts = run("pdffonts", [pdf]).stdout.split("\n").slice(2).filter(Boolean);
  // pdffonts columns: name type encoding emb sub uni object ID; "emb" is 5th from the end (ID is two tokens).
  const notEmbedded = fonts.filter((row) => row.trim().split(/\s+/).at(-5) === "no").map((row) => row.trim().split(/\s+/)[0]);
  const text = run("pdftotext", ["-enc", "UTF-8", pdf, "-"]).stdout;
  const privateMarker = keywords.includes(PRIVATE_MARKER) || text.includes(PRIVATE_MARKER);
  return { pages, notEmbedded, privateMarker, bytes: fs.statSync(pdf).size };
}

/** One PNG with up to 16 pages side by side, so a single image read shows the whole layout. */
export function contactSheet(pdf, png) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-preview-"));
  try {
    const raster = run("pdftoppm", ["-png", "-r", "40", "-l", String(PREVIEW_PAGES), pdf, path.join(tmp, "p")]);
    if (raster.status !== 0) return { error: raster.stderr.trim() || "pdftoppm failed" };
    const pages = fs.readdirSync(tmp).filter((f) => f.endsWith(".png")).sort().map((f) => path.join(tmp, f));
    fs.mkdirSync(path.dirname(png), { recursive: true });
    const tile = `${Math.min(4, pages.length)}x`;
    const sheet = run("magick", ["montage", ...pages, "-tile", tile, "-geometry", "+6+6", "-background", "#c8c8c8", png]);
    if (sheet.status !== 0) return { error: sheet.stderr.trim() || "magick montage failed" };
    return { path: png };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Render single pages at a readable size: `openlms-doc preview notes.pdf --pages 3-4`. */
export function renderPages(pdf, { pages = "1", dpi = 110 } = {}) {
  const [first, last = first] = String(pages).split("-").map(Number);
  if (!first || !last || last < first) throw new Error(`bad page range: ${pages}`);
  const dir = path.join(path.dirname(pdf), "preview");
  fs.mkdirSync(dir, { recursive: true });
  const prefix = path.join(dir, `${path.basename(pdf, ".pdf")}-page`);
  const res = run("pdftoppm", ["-png", "-r", String(dpi), "-f", String(first), "-l", String(last), pdf, prefix]);
  if (res.status !== 0) throw new Error(res.stderr.trim() || "pdftoppm failed");
  return fs.readdirSync(dir).filter((f) => f.startsWith(path.basename(prefix))).sort().map((f) => path.join(dir, f))
    .filter((f) => {
      const n = Number(f.match(/-(\d+)\.png$/)?.[1]);
      return n >= first && n <= last;
    });
}

function countMath(file, from) {
  const res = run("pandoc", [...(from ? ["-f", from] : []), "-t", "json", file]);
  if (res.status !== 0) return null;
  return (res.stdout.match(/"t":"Math"/g) || []).length;
}

/** Word output via Pandoc: equations become native Word (OMML) math; check none were lost. */
function buildDocx(source, outFile, from) {
  const res = run("pandoc", ["-f", from, "-o", outFile, `--resource-path=${path.dirname(source)}`, source]);
  if (res.status !== 0) return { error: res.stderr.trim() || "pandoc failed" };
  const want = countMath(source, from);
  const got = countMath(outFile, "docx");
  const report = { path: outFile, bytes: fs.statSync(outFile).size, equations: got };
  if (want != null && got != null && got < want) report.warning = `${want - got} of ${want} equations did not survive the Word conversion`;
  return report;
}

/**
 * Build one source file. Returns the JSON report the CLI prints.
 * @param {string} sourceArg .tex or .md file
 * @param {{solutions?: boolean, docx?: boolean, out?: string, preview?: boolean, online?: boolean}} opts
 */
export function build(sourceArg, opts = {}) {
  const source = path.resolve(sourceArg);
  if (!fs.existsSync(source)) throw new Error(`no such file: ${sourceArg}`);
  const ext = path.extname(source).toLowerCase();
  if (![".tex", ".md", ".markdown"].includes(ext)) throw new Error("openlms-doc builds .tex and .md sources");
  if (opts.solutions && ext !== ".tex") throw new Error("--solutions needs a .tex source (use the openlms class's solution environment)");
  // Pandoc reads a .tex file's solution environments as ordinary text, and a Word
  // file carries no private marker, so Word output is for Markdown learner copies only.
  if (opts.docx && ext === ".tex") throw new Error("--docx needs a .md source; write Word worksheets in Markdown");
  const base = path.basename(source);
  if (!/^[\w.-]+$/.test(base)) throw new Error(`rename ${base}: use letters, digits, '.', '_' or '-' only`);

  const plan = outputPlan(source, opts);
  if (opts.docx && plan.isPrivate) throw new Error("--docx is for learner copies; answer keys are PDF only");
  fs.mkdirSync(plan.outDir, { recursive: true });
  const sourceDir = path.dirname(source);
  const report = { ok: false, source, variant: plan.isPrivate ? "private" : "learner", outputs: [] };

  // Every build goes through a hidden driver file next to the source, so
  // relative \input and \includegraphics paths work and the job name is ours.
  const driver = path.join(sourceDir, `.${plan.name}.openlms.tex`);
  const lines = [];
  if (plan.isPrivate) {
    lines.push("\\PassOptionsToClass{solutions}{openlms}");
    // On the last page itself: beamer discards material added at the end of the document.
    lines.push(`\\AddToHook{shipout/lastpage}{\\special{pdf:docinfo <</Keywords (${PRIVATE_MARKER})>>}}`);
  }
  let texSource = base;
  if (ext !== ".tex") {
    texSource = `.${plan.name}.pandoc.tex`;
    const conv = run("pandoc", ["-f", "markdown", "-t", "latex", "-s", "-o", path.join(sourceDir, texSource), source]);
    if (conv.status !== 0) {
      report.errors = [{ message: conv.stderr.trim() || "pandoc failed" }];
      return report;
    }
  }
  lines.push(`\\input{${texSource}}`);
  fs.writeFileSync(driver, `${lines.join("\n")}\n`);

  const jobBase = path.join(plan.outDir, path.basename(driver, ".tex"));
  const pdf = path.join(plan.outDir, `${plan.name}.pdf`);
  const log = path.join(plan.outDir, `${plan.name}.log`);
  // Never report an old log or ship an old PDF from an earlier or interrupted build.
  for (const stale of [pdf, log, `${jobBase}.pdf`, `${jobBase}.log`]) fs.rmSync(stale, { force: true });

  let tex;
  try {
    tex = tectonic(driver, plan.outDir, { online: opts.online });
  } finally {
    fs.rmSync(driver, { force: true });
    if (texSource !== base) fs.rmSync(path.join(sourceDir, texSource), { force: true });
  }
  if (tex.missing) {
    report.errors = [{ message: "tectonic is not installed; run script/openlms/setup toolchain" }];
    return report;
  }

  if (fs.existsSync(`${jobBase}.log`)) fs.renameSync(`${jobBase}.log`, log);
  if (fs.existsSync(`${jobBase}.pdf`)) fs.renameSync(`${jobBase}.pdf`, pdf);

  const parsed = parseTexLog(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
  report.log = fs.existsSync(log) ? log : null;
  report.errors = parsed.errors;
  report.warnings = parsed.warnings;
  if (parsed.missingChars.length) report.missingCharacters = parsed.missingChars;
  if (parsed.missingFiles.length) {
    report.missingFiles = parsed.missingFiles;
    report.hint = opts.online
      ? "These files are not in the TeX bundle."
      : "Not in the offline TeX cache (shells have no network). Use a package that is cached, or ask for it to be added to faculty/toolchain/warmup.";
  }
  if (tex.status !== 0 && !parsed.errors.length) {
    report.errors.push({ message: tex.stderr.split("\n").filter((l) => l.startsWith("error:")).join(" ") || `tectonic exited ${tex.status}` });
  }
  if (!fs.existsSync(pdf)) return report;

  const facts = inspectPdf(pdf);
  report.outputs.push({ path: pdf, pages: facts.pages, bytes: facts.bytes });
  if (facts.notEmbedded.length) report.fontsNotEmbedded = facts.notEmbedded;
  if (plan.isPrivate && !facts.privateMarker) report.errors.push({ message: "answer key is missing the private solutions marker" });
  if (!plan.isPrivate && facts.privateMarker) {
    // An answer key built into artifacts/ by mistake: take it out of the publishable folder.
    fs.rmSync(pdf, { force: true });
    report.outputs = [];
    report.errors.push({
      message: "this build is an answer key (OPENLMS-PRIVATE-SOLUTIONS) and was deleted from the learner folder; remove the `solutions` class option and build keys with --solutions",
    });
    report.ok = false;
    return report;
  }

  if (opts.docx) {
    const docx = buildDocx(source, path.join(plan.outDir, `${plan.name}.docx`), ext === ".tex" ? "latex" : "markdown");
    if (docx.error) report.errors.push({ message: `docx: ${docx.error}` });
    else report.outputs.push(docx);
  }
  if (opts.preview !== false) {
    const sheet = contactSheet(pdf, path.join(plan.outDir, "preview", `${plan.name}.png`));
    report.preview = sheet.path || null;
    if (sheet.error) report.previewError = sheet.error;
    else if (facts.pages > PREVIEW_PAGES) report.previewNote = `contact sheet shows pages 1-${PREVIEW_PAGES} of ${facts.pages}`;
  }
  report.ok = report.errors.length === 0;
  return report;
}

/** The report as the CLI prints it: what to act on first, paths relative to the working folder. */
export function present(report, cwd = process.cwd()) {
  const rel = (p) => {
    const r = path.relative(cwd, p);
    return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : p;
  };
  const out = {
    ok: report.ok,
    errors: report.errors || [],
    warnings: report.warnings || [],
    outputs: (report.outputs || []).map((o) => ({ ...o, path: rel(o.path) })),
  };
  for (const key of ["preview", "previewNote", "previewError", "missingFiles", "hint", "missingCharacters", "fontsNotEmbedded"]) {
    if (report[key] != null) out[key] = key === "preview" ? rel(report[key]) : report[key];
  }
  out.variant = report.variant;
  out.source = rel(report.source);
  if (report.log) out.log = rel(report.log);
  return out;
}

/** Compile the warm-up documents online once so sandboxed (offline) builds find their packages. */
export function warmup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-warmup-"));
  const results = [];
  try {
    fs.cpSync(path.join(TOOLCHAIN_DIR, "warmup"), tmp, { recursive: true });
    for (const file of fs.readdirSync(tmp).sort()) {
      const runs = file === "notes.tex" ? [{}, { solutions: true }] : [{}];
      for (const variant of runs) {
        const r = build(path.join(tmp, file), { ...variant, online: true, preview: false, out: path.join(tmp, "build") });
        results.push({ file, solutions: Boolean(variant.solutions), ok: r.ok, errors: r.errors });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { ok: results.every((r) => r.ok), results };
}
