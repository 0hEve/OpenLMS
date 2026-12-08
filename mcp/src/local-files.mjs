// Local file access for tools that read from or write into an agent's
// workspace. The MCP server runs outside the agent's sandbox, so in a faculty
// run every path reaching these helpers was checked and pinned by
// agent-runtime/bin/openlms-mcp-guard first; these helpers make sure the file
// they touch is still the one the guard checked.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MIME_BY_EXT = {
  ".pdf": "application/pdf",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".xml": "application/xml",
  ".py": "text/x-python",
  ".rb": "text/x-ruby",
  ".ts": "text/typescript",
  ".tex": "application/x-tex",
  ".bib": "application/x-bibtex",
  ".ipynb": "application/x-ipynb+json",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".ppt": "application/vnd.ms-powerpoint",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".rtf": "application/rtf",
  ".epub": "application/epub+zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".zip": "application/zip",
};

const EXT_BY_MIME = Object.fromEntries(
  Object.entries(MIME_BY_EXT)
    .reverse()
    .map(([ext, mime]) => [mime, ext]),
);

export function guessContentType(filename) {
  return MIME_BY_EXT[path.extname(filename || "").toLowerCase()] || "application/octet-stream";
}

export function extensionFor(contentType) {
  return EXT_BY_MIME[String(contentType || "").split(";")[0].trim().toLowerCase()] || "";
}

export function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/** A filename safe to create in a folder: no separators, no dotfiles, bounded. */
export function safeFilename(name, fallback = "file") {
  const base = path
    .basename(String(name || ""))
    .normalize("NFKC")
    .replace(/[^\w.\- ()+,]+/g, "_")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(-120);
  return base || fallback;
}

/**
 * Read a file the guard approved. With `expectedSha256` (set by the guard),
 * the bytes must be exactly the ones it inspected, so swapping the file for a
 * symlink or other content after the check gets nowhere.
 */
export function readCheckedFile(filePath, expectedSha256) {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let buffer;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`${filePath} is not a regular file`);
    buffer = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (expectedSha256 && sha256(buffer) !== expectedSha256) {
    throw new Error(`${filePath} changed after it was checked; publish it again.`);
  }
  return buffer;
}

function ensureRealDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.realpathSync.native(dir) !== dir) throw new Error(`${dir} is (or sits under) a symlink; refusing to write there.`);
}

function createdIn(fd, file, dir) {
  try {
    const opened = fs.fstatSync(fd);
    const named = fs.lstatSync(file);
    return opened.dev === named.dev && opened.ino === named.ino && fs.realpathSync.native(path.dirname(file)) === dir;
  } catch {
    return false;
  }
}

/**
 * Create `name` inside the guard-pinned directory `dir` (optionally in one
 * subfolder) without following symlinks or overwriting. Returns the path.
 */
export function writeNewFile(dir, name, buffer, { subdir = null } = {}) {
  if (typeof dir !== "string" || !path.isAbsolute(dir)) throw new Error("dest_dir must be an absolute folder");
  ensureRealDir(dir);
  let target = dir;
  if (subdir) {
    target = path.join(dir, safeFilename(subdir, "misc"));
    ensureRealDir(target);
  }
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 0; n < 100; n += 1) {
    const file = path.join(target, n ? `${stem}-${n}${ext}` : name);
    let fd;
    try {
      fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    } catch (error) {
      if (error.code === "EEXIST") continue;
      throw error;
    }
    try {
      // O_NOFOLLOW guards only the last component: the agent could have
      // swapped a parent folder for a symlink after ensureRealDir. Write only
      // once the new (still empty) file is known to sit in the checked folder.
      if (!createdIn(fd, file, target)) throw new Error(`${target} changed while saving; refusing to write.`);
      fs.writeFileSync(fd, buffer);
    } finally {
      fs.closeSync(fd);
    }
    return file;
  }
  throw new Error(`too many files named ${name} in ${target}`);
}
