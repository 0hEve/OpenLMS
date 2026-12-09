// openlms-materials: search the learner's material folders across formats.
//
// ripgrep reads plain text (notes, .tex, code) in place. PDFs, Word, slides,
// spreadsheets, EPUB and notebooks are first extracted to a text mirror in the
// workspace (.index/materials), refreshed only when a file changes, so one
// search covers everything and hits point back to the original file and page.
// It runs inside the agent sandbox, so it only ever sees folders the course may read.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PANDOC = new Set([".docx", ".pptx", ".xlsx", ".odt", ".rtf", ".epub", ".html", ".htm", ".ipynb"]);
const TEXTUTIL = new Set([".doc"]);
const SKIP_DIRS = new Set([".git", ".index", "node_modules", "__pycache__", ".venv"]);
const MANIFEST = "manifest.json";

export function extractable(file) {
  const ext = path.extname(file).toLowerCase();
  return ext === ".pdf" || PANDOC.has(ext) || TEXTUTIL.has(ext);
}

function run(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (res.error?.code === "ENOENT") throw new Error(`${cmd} is not installed; run script/openlms/setup toolchain`);
  if (res.error?.code === "ENOBUFS") throw new Error(`${cmd} produced too much output; narrow the pattern or the folders`);
  return res;
}

/** Extract one file's text. PDFs keep page breaks as form feeds. */
export function extractText(file) {
  const ext = path.extname(file).toLowerCase();
  let res;
  if (ext === ".pdf") res = run("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"]);
  else if (TEXTUTIL.has(ext)) res = run("textutil", ["-convert", "txt", "-stdout", file]);
  else res = run("pandoc", ["-t", "plain", "--wrap=none", file]);
  if (res.status !== 0) throw new Error((res.stderr || "").trim().split("\n")[0] || `could not read ${file}`);
  return res.stdout;
}

/** Every file under the roots, following symlinks (sources/<alias> are links) without looping. */
export function walk(roots) {
  const files = [];
  const seen = new Set();
  const visit = (display) => {
    let real;
    let stat;
    try {
      real = fs.realpathSync.native(display);
      stat = fs.statSync(real);
    } catch {
      return;
    }
    if (stat.isFile()) {
      files.push({ display, real, mtimeMs: stat.mtimeMs, size: stat.size });
      return;
    }
    if (!stat.isDirectory() || seen.has(real)) return;
    seen.add(real);
    let entries = [];
    try {
      entries = fs.readdirSync(display);
    } catch {
      return; // unreadable (outside the sandbox) -> skip
    }
    for (const name of entries.sort()) {
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      visit(path.join(display, name));
    }
  };
  for (const root of roots) visit(root);
  return files;
}

function readManifest(indexDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(indexDir, MANIFEST), "utf8"));
  } catch {
    return { version: 1, files: {} };
  }
}

/**
 * Bring the text mirror up to date for these roots. Unchanged files are not re-read.
 * @returns {{needsOcr: string[], failed: {file: string, error: string}[], mirrors: Map<string, string>}}
 *   mirrors maps each extracted file's mirror path to the original file.
 */
export function index(roots, { indexDir, files = walk(roots) }) {
  fs.mkdirSync(indexDir, { recursive: true });
  const manifest = readManifest(indexDir);
  const result = { needsOcr: [], failed: [], mirrors: new Map() };
  const present = new Set();
  let changed = false;
  for (const file of files) {
    if (!extractable(file.display)) continue;
    present.add(file.display);
    const prior = manifest.files[file.display];
    let entry = prior;
    if (!(prior && prior.mtimeMs === file.mtimeMs && prior.size === file.size && fs.existsSync(path.join(indexDir, prior.mirror)))) {
      const mirror = `${crypto.createHash("sha1").update(file.display).digest("hex").slice(0, 16)}.txt`;
      try {
        const text = extractText(file.real);
        fs.writeFileSync(path.join(indexDir, mirror), text);
        entry = { mirror, mtimeMs: file.mtimeMs, size: file.size };
        if (file.display.toLowerCase().endsWith(".pdf")) {
          entry.pages = (text.match(/\f/g) || []).length || 1;
          // Scanned books: (almost) no text layer. Read their pages as images instead.
          entry.needsOcr = text.replace(/\s/g, "").length < 5 * entry.pages;
        }
        manifest.files[file.display] = entry;
        changed = true;
      } catch (err) {
        result.failed.push({ file: file.display, error: err.message });
        continue;
      }
    }
    if (entry.needsOcr) result.needsOcr.push(file.display);
    result.mirrors.set(path.join(indexDir, entry.mirror), file.display);
  }
  const rootsAbs = roots.map((r) => path.resolve(r));
  for (const [display, entry] of Object.entries(manifest.files)) {
    const underRoots = rootsAbs.some((r) => path.resolve(display).startsWith(r + path.sep) || path.resolve(display) === r);
    if (underRoots && !present.has(display)) {
      fs.rmSync(path.join(indexDir, entry.mirror), { force: true });
      delete manifest.files[display];
      changed = true;
    }
  }
  if (changed) fs.writeFileSync(path.join(indexDir, MANIFEST), `${JSON.stringify(manifest, null, 1)}\n`);
  return result;
}

/** Page number of every line of pdftotext output (pages end with a form feed). */
export function pagesByLine(text) {
  let page = 1;
  return text.split("\n").map((line) => {
    const here = page + (line.match(/^\f*/)[0].length);
    page += (line.match(/\f/g) || []).length;
    return here;
  });
}

// Never worth handing to ripgrep.
const MEDIA = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp|ico|mp[34]|m4a|wav|mov|avi|zip|t?gz|bz2|xz|7z|tar|dmg|pkg|dylib|so|o|a|class|pyc|sqlite|db|ttf|otf|woff2?)$/i;
const BATCH = 1000;

/**
 * Search plain files in place and extracted documents through the mirror.
 * ripgrep gets an explicit file list: walking a symlinked sources/<alias> itself
 * would make it check parent folders the sandbox hides, and it would skip them.
 * @returns {{hits: {file: string, page?: number, line: number, text: string, context?: boolean}[], truncated: boolean, needsOcr: string[]}}
 */
export function search(pattern, roots, { indexDir, ignoreCase = false, context = 0, max = 200 }) {
  const files = walk(roots);
  const { mirrors, needsOcr, failed } = index(roots, { indexDir, files });
  const targets = [
    ...files.map((f) => f.display).filter((f) => !extractable(f) && !MEDIA.test(f)),
    ...mirrors.keys(),
  ];
  // -m caps matches per file and --max-columns drops minified/huge lines, so output stays small.
  const args = ["--json", "--no-ignore", "-m", String(max + 1), "--max-columns", "400", "-e", pattern];
  if (ignoreCase) args.push("-i");
  if (context) args.push("-C", String(context));

  const hits = [];
  const pageMaps = new Map();
  let matches = 0;
  for (let i = 0; i < targets.length && matches <= max; i += BATCH) {
    const res = run("rg", [...args, "--", ...targets.slice(i, i + BATCH)]);
    if (/regex parse error|error parsing/i.test(res.stderr || "")) throw new Error(res.stderr.trim());
    for (const raw of (res.stdout || "").split("\n")) {
      if (!raw) continue;
      const event = JSON.parse(raw);
      if (event.type !== "match" && event.type !== "context") continue;
      const file = event.data.path.text;
      const hit = { file, line: event.data.line_number, text: (event.data.lines.text || "").replace(/[\f\n\r]+/g, " ").trimEnd() };
      if (event.type === "context") {
        if (!hit.text.trim()) continue;
        hit.context = true;
      } else matches++;
      const original = mirrors.get(file);
      if (original) {
        hit.file = original;
        if (original.toLowerCase().endsWith(".pdf")) {
          if (!pageMaps.has(file)) pageMaps.set(file, pagesByLine(fs.readFileSync(file, "utf8")));
          hit.page = pageMaps.get(file)[hit.line - 1];
        }
      }
      hits.push(hit);
    }
  }
  hits.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
  let kept = 0;
  const cut = hits.findIndex((h) => !h.context && ++kept > max);
  return { hits: cut < 0 ? hits : hits.slice(0, cut), truncated: cut >= 0, needsOcr, failed };
}

export function formatHits({ hits, truncated, needsOcr, failed = [] }, max) {
  const out = hits.map((h) => {
    const where = h.page ? `${h.file}#page=${h.page}` : extractable(h.file) ? h.file : `${h.file}:${h.line}`;
    return `${where}${h.context ? "-" : ":"} ${h.text.trim()}`;
  });
  if (!hits.length) out.push("no matches");
  if (truncated) out.push(`... stopped after ${max} matches; narrow the pattern or raise --max`);
  if (needsOcr.length) out.push(`note: no text layer (scanned) in: ${needsOcr.join(", ")} -- render pages with pdftoppm and read the images`);
  for (const f of failed) out.push(`note: could not read ${f.file}: ${f.error}`);
  return out.join("\n");
}

/** Text of one file, or of some PDF pages: `show book.pdf --pages 12-14`. */
export function show(file, { pages = null } = {}) {
  if (pages && file.toLowerCase().endsWith(".pdf")) {
    const [first, last = first] = String(pages).split("-").map(Number);
    const res = run("pdftotext", ["-layout", "-enc", "UTF-8", "-f", String(first), "-l", String(last), file, "-"]);
    if (res.status !== 0) throw new Error((res.stderr || "").trim() || "pdftotext failed");
    return res.stdout;
  }
  return extractable(file) ? extractText(file) : fs.readFileSync(file, "utf8");
}
