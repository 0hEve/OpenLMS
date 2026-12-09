// openlms-doc: build course documents inside the agent sandbox and check them.
//
// LaTeX compiles with Tectonic from the offline cache that `script/openlms/setup
// toolchain` warms (shells have no network), with the house class on the search
// path. Markdown goes through Pandoc to LaTeX (PDF) and to Word (DOCX with
// native equations). Every build returns one JSON report: errors, the warnings
// that matter, the solutions-leak check and a contact sheet of the pages.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TOOLCHAIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Answer keys carry this in their PDF keywords and footer; the MCP publish guard refuses files that do.
export const PRIVATE_MARKER = "OPENLMS-PRIVATE-SOLUTIONS";
const PREVIEW_PAGES = 16;

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  if (res.error?.code === "ENOENT") throw new Error(`${cmd} is not installed; run script/openlms/setup toolchain`);
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

/**
 * Where a build of `source` lands: artifacts/build for the learner, solution_keys/build
 * for keys. Anything under solution_keys/ is private, and the outermost artifacts/ or
 * solution_keys/ folder marks the workspace, so artifacts/solution_keys/x.tex still
 * builds into the workspace's own solution_keys/build.
 */
export function outputPlan(source, { solutions = false } = {}) {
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
  const outDir = root ? path.join(root, isPrivate ? "solution_keys" : "artifacts", "build") : path.join(dir, "build");
  return { isPrivate, outDir, name: solutions ? `${slug}-solutions` : slug };
}

/** The errors and warnings in a TeX log that an author should act on. */
export function parseTexLog(log) {
  const lines = log.split(/\r?\n/);
  const errors = new Map();
  const warnings = new Map(); // keyed, because Tectonic reruns repeat them
  const missingFiles = new Set();
  const missingChars = new Set();
  lines.forEach((line, i) => {
    const missing = line.match(/File `([^'#]+)' not found/);
    if (missing) missingFiles.add(missing[1]);
    if (line.startsWith("! ")) {
      const message = line.replace(/^(!\s+)+/, "").replace(/\.+$/, "");
      const at = lines.slice(i + 1, i + 30).find((l) => /^l\.\d+/.test(l));
      const lineNo = at ? Number(at.match(/^l\.(\d+)/)[1]) : null;
      errors.set(`${message}:${lineNo}`, { message, line: lineNo });
      return;
    }
    const overfull = line.match(/^Overfull \\[hv]box \(([\d.]+)pt too (?:wide|high)\).*?lines? (\d+)/);
    if (overfull && Number(overfull[1]) > 1) {
      const w = { kind: "overfull", line: Number(overfull[2]), message: `content ${overfull[1]}pt past the margin` };
      warnings.set(`${w.kind}:${w.line}`, w);
      return;
    }
    const latex = line.match(/^(?:LaTeX|Package (\S+)) Warning: (.*)$/);
    if (latex) {
      let message = latex[2];
      for (let j = i + 1; j < lines.length && /^\(\S*\)\s/.test(lines[j]); j++) message += ` ${lines[j].replace(/^\(\S*\)\s+/, "")}`;
      if (/There were undefined|Label\(s\) may have changed|Rerun to get/.test(message)) return;
      if (latex[1] && !/undefined|not found|missing/i.test(message)) return; // package chatter
      const where = message.match(/on input line (\d+)/);
      warnings.set(message, { kind: /undefined/i.test(message) ? "undefined" : "latex", line: where ? Number(where[1]) : null, message });
      return;
    }
    const glyph = line.match(/^Missing character: There is no (.+?) in font (.+?)!/);
    if (glyph) missingChars.add(`${glyph[1]} (${glyph[2]})`);
  });
  return { errors: [...errors.values()], warnings: [...warnings.values()], missingFiles: [...missingFiles], missingChars: [...missingChars] };
}

/** One PNG with up to 16 pages side by side, so a single image read shows the whole layout. */
function contactSheet(pdf, png) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-preview-"));
  try {
    const raster = run("pdftoppm", ["-png", "-scale-to", "300", "-l", String(PREVIEW_PAGES), pdf, path.join(tmp, "p")]);
    if (raster.status !== 0) return { previewError: raster.stderr.trim() || "pdftoppm failed" };
    const pages = fs.readdirSync(tmp).sort().map((f) => path.join(tmp, f));
    fs.mkdirSync(path.dirname(png), { recursive: true });
    const sheet = run("magick", ["montage", ...pages, "-tile", `${Math.min(4, pages.length)}x`, "-geometry", "+6+6", "-background", "#c8c8c8", png]);
    return sheet.status === 0 ? { preview: png } : { previewError: sheet.stderr.trim() || "magick montage failed" };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const countMath = (file, from) => (run("pandoc", ["-f", from, "-t", "json", file]).stdout.match(/"t":"Math"/g) || []).length;

/**
 * Build one source file and return the report the CLI prints.
 * @param {string} sourceArg .tex or .md file
 * @param {{solutions?: boolean, docx?: boolean, preview?: boolean, online?: boolean}} opts
 */
export function build(sourceArg, opts = {}) {
  const source = path.resolve(sourceArg);
  if (!fs.existsSync(source)) throw new Error(`no such file: ${sourceArg}`);
  const ext = path.extname(source).toLowerCase();
  if (ext !== ".tex" && ext !== ".md") throw new Error("openlms-doc builds .tex and .md sources");
  if (opts.solutions && ext !== ".tex") throw new Error("--solutions needs a .tex source (use the openlms class's solution environment)");
  // Pandoc reads a .tex file's solution environments as ordinary text, and a Word
  // file carries no private marker, so Word output is for Markdown learner copies only.
  if (opts.docx && ext === ".tex") throw new Error("--docx needs a .md source; write Word worksheets in Markdown");
  const base = path.basename(source);
  if (!/^[\w.-]+$/.test(base)) throw new Error(`rename ${base}: use letters, digits, '.', '_' or '-' only`);
  const plan = outputPlan(source, opts);
  if (opts.docx && plan.isPrivate) throw new Error("--docx is for learner copies; answer keys are PDF only");

  const sourceDir = path.dirname(source);
  const pdf = path.join(plan.outDir, `${plan.name}.pdf`);
  const log = path.join(plan.outDir, `${plan.name}.log`);
  // A hidden driver next to the source keeps relative \input/\includegraphics working.
  const driver = path.join(sourceDir, `.${plan.name}.openlms.tex`);
  const jobBase = path.join(plan.outDir, `.${plan.name}.openlms`);
  const pandocTex = path.join(sourceDir, `.${plan.name}.pandoc.tex`);
  fs.mkdirSync(plan.outDir, { recursive: true });
  // Never report an old log or ship an old PDF from an earlier or interrupted build.
  for (const stale of [pdf, log, `${jobBase}.pdf`, `${jobBase}.log`]) fs.rmSync(stale, { force: true });

  const report = { ok: false, errors: [], warnings: [], outputs: [], variant: plan.isPrivate ? "private" : "learner", source };
  const lines = [];
  if (plan.isPrivate) {
    lines.push("\\PassOptionsToClass{solutions}{openlms}");
    // On the last page itself: beamer discards material added at the end of the document.
    lines.push(`\\AddToHook{shipout/lastpage}{\\special{pdf:docinfo <</Keywords (${PRIVATE_MARKER})>>}}`);
  }
  if (ext === ".md") {
    const conv = run("pandoc", ["-f", "markdown", "-t", "latex", "-s", "-o", pandocTex, source]);
    if (conv.status !== 0) return { ...report, errors: [{ message: conv.stderr.trim() || "pandoc failed" }] };
  }
  lines.push(`\\input{${ext === ".md" ? path.basename(pandocTex) : base}}`);
  fs.writeFileSync(driver, `${lines.join("\n")}\n`);
  let tex;
  try {
    const args = ["--keep-logs", "-Z", `search-path=${path.join(TOOLCHAIN_DIR, "tex")}`, "--outdir", plan.outDir, driver];
    tex = run("tectonic", ["-X", "compile", ...(opts.online ? [] : ["--only-cached"]), ...args], { cwd: sourceDir });
  } finally {
    fs.rmSync(driver, { force: true });
    fs.rmSync(pandocTex, { force: true });
  }
  if (fs.existsSync(`${jobBase}.log`)) fs.renameSync(`${jobBase}.log`, log);
  if (fs.existsSync(`${jobBase}.pdf`)) fs.renameSync(`${jobBase}.pdf`, pdf);

  const parsed = parseTexLog(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
  report.errors = parsed.errors;
  report.warnings = parsed.warnings;
  if (parsed.missingChars.length) report.missingCharacters = parsed.missingChars;
  if (parsed.missingFiles.length) {
    report.missingFiles = parsed.missingFiles;
    report.hint = "Not in the offline TeX cache (shells have no network). Use a package that is cached, or ask for it to be added to faculty/toolchain/warmup.";
  }
  if (tex.status !== 0 && !parsed.errors.length) {
    report.errors.push({ message: tex.stderr.split("\n").filter((l) => l.startsWith("error:")).join(" ") || `tectonic exited ${tex.status}` });
  }
  if (fs.existsSync(log)) report.log = log;
  if (!fs.existsSync(pdf)) return report;

  // The class and the driver both write the marker into the PDF keywords, so pdfinfo alone tells keys apart.
  const info = run("pdfinfo", [pdf]).stdout;
  const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1] || 0);
  const marked = (info.match(/^Keywords:\s+(.*)$/m)?.[1] || "").includes(PRIVATE_MARKER);
  if (!plan.isPrivate && marked) {
    // An answer key built into artifacts/ by mistake: take it out of the publishable folder.
    fs.rmSync(pdf, { force: true });
    report.errors.push({ message: `this build is an answer key (${PRIVATE_MARKER}) and was deleted from the learner folder; remove the \`solutions\` class option and build keys with --solutions` });
    return report;
  }
  if (plan.isPrivate && !marked) report.errors.push({ message: "answer key is missing the private solutions marker" });
  report.outputs.push({ path: pdf, pages, bytes: fs.statSync(pdf).size });

  if (opts.docx) {
    // Word output via Pandoc: equations become native Word (OMML) math; check none were lost.
    const docx = path.join(plan.outDir, `${plan.name}.docx`);
    const res = run("pandoc", ["-f", "markdown", "-o", docx, `--resource-path=${sourceDir}`, source]);
    if (res.status !== 0) report.errors.push({ message: `docx: ${res.stderr.trim() || "pandoc failed"}` });
    else {
      const want = countMath(source, "markdown");
      const got = countMath(docx, "docx");
      const lost = got < want ? { warning: `${want - got} of ${want} equations did not survive the Word conversion` } : {};
      report.outputs.push({ path: docx, bytes: fs.statSync(docx).size, equations: got, ...lost });
    }
  }
  if (opts.preview !== false) {
    Object.assign(report, contactSheet(pdf, path.join(plan.outDir, "preview", `${plan.name}.png`)));
    if (pages > PREVIEW_PAGES) report.previewNote = `contact sheet shows pages 1-${PREVIEW_PAGES} of ${pages}`;
  }
  report.ok = report.errors.length === 0;
  return report;
}

/** Compile the warm-up documents online once so sandboxed (offline) builds find their packages. */
export function warmup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-warmup-"));
  try {
    fs.cpSync(path.join(TOOLCHAIN_DIR, "warmup"), tmp, { recursive: true });
    const results = fs.readdirSync(tmp).sort().flatMap((file) =>
      (file === "notes.tex" ? [false, true] : [false]).map((solutions) => {
        const r = build(path.join(tmp, file), { solutions, online: true, preview: false });
        return { file, solutions, ok: r.ok, errors: r.errors };
      }),
    );
    return { ok: results.every((r) => r.ok), results };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
