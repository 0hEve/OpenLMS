// A check that a dream lost no facts. Rewrites drift: repeated consolidation
// tends to drop rare details first (a score, a date, a Canvas ID). So before a
// dream, every memory line that carries such a figure is noted; after it, each
// figure must still appear somewhere in memory, in a note or under its
// `## Superseded` section. Lines whose figures vanished are reported as lost.
import fs from "node:fs";
import path from "node:path";

// A figure: a token with a digit in it ("5/10", "2026-12-14", "18.06SC", "#42").
const FIGURE = /[\p{L}#]*\d[\p{L}\d./:%#-]*/gu;
// Bookkeeping lines whose figures need not survive a dream: frontmatter,
// headings, quoted notes and the cap's overflow pointer.
const BOOKKEEPING = /^(updated|evidence):|^-?\s*Overflow moved to|^#+\s|^>/i;
// Where a figure is only an address (a link target, a file path), not a fact.
const ADDRESS = /\]\([^)]*\)|`[^`]*(\/|\.md)[^`]*`/g;

function markdownFiles(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return [];
  }
  if (stat.isFile()) return target.endsWith(".md") ? [target] : [];
  if (!stat.isDirectory()) return [];
  return fs.readdirSync(target).flatMap((entry) => (entry.startsWith(".") ? [] : markdownFiles(path.join(target, entry))));
}

/** The memory text under `dir` (the `rels` it keeps memory in), as one string. */
export function memoryText(dir, rels) {
  return rels.flatMap((rel) => markdownFiles(path.join(dir, rel))).map((file) => fs.readFileSync(file, "utf8")).join("\n");
}

/** Memory lines that carry figures: `{ line, figures }`. */
export function memoryFacts(text) {
  const facts = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || BOOKKEEPING.test(line)) continue;
    const figures = [...new Set((line.replace(ADDRESS, "]").match(FIGURE) || []).map((f) => f.replace(/[.:,-]+$/, "")).filter((f) => f.length >= 2))];
    if (figures.length) facts.push({ line, figures });
  }
  return facts;
}

/** The facts (from before) whose figures no longer all appear in `afterText`. */
export function lostFacts(facts, afterText) {
  return facts
    .map((fact) => ({ ...fact, missing: fact.figures.filter((f) => !afterText.includes(f)) }))
    .filter((fact) => fact.missing.length);
}

export function buildRepairPrompt(lost, { limit = 40 } = {}) {
  const shown = lost.slice(0, limit).map((f) => `- ${f.line}\n  (missing: ${f.missing.join(", ")})`);
  return [
    "# Repair your memory",
    "",
    "You just dreamed over your memory. These facts were in it before the dream, and their figures no longer appear anywhere in `MEMORY.md` or `memory/`:",
    "",
    ...shown,
    lost.length > limit ? `- …and ${lost.length - limit} more like these.` : null,
    "",
    "Put each one back in the note it belongs to, with the exact figures. If it no longer holds, move it under that note's `## Superseded` section with today's date instead. Change nothing else, and do not author material or message the learner.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}
