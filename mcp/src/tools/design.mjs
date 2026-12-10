// Tools for designing what the learner sees: every linkable item in a course,
// a screenshot of a course page as the learner sees it, diagrams drawn from
// Mermaid or Graphviz source, and a search over the course's learner-facing text.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { requireParam } from "../helpers.mjs";
import { safeFilename, writeNewFile } from "../local-files.mjs";

const pathOf = (url) => {
  try {
    return new URL(String(url), "http://openlms.local").pathname;
  } catch {
    return null;
  }
};
const stripHtml = (html) =>
  String(html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

/** Every item of a course the learner can open, with its relative URL. */
export async function linkCatalog(client, courseId) {
  const base = `/courses/${courseId}`;
  const [modules, assignments, quizzes, pages, files, discussions] = await Promise.all([
    client.paginate(`${base}/modules`, { include: ["items"] }),
    client.paginate(`${base}/assignments`),
    client.paginate(`${base}/quizzes`),
    client.paginate(`${base}/pages`),
    client.paginate(`${base}/files`),
    client.paginate(`${base}/discussion_topics`),
  ]);
  return {
    course: {
      home: base,
      syllabus: `${base}/assignments/syllabus`,
      modules: `${base}/modules`,
      assignments: `${base}/assignments`,
      grades: `${base}/grades`,
      professor: `${base}/professor`,
      calendar: `/calendar?include_contexts=course_${courseId}`,
    },
    modules: modules.map((m) => ({
      id: m.id,
      name: m.name,
      url: `${base}/modules/${m.id}`,
      published: m.published,
      items: (m.items || [])
        .filter((i) => i.type !== "SubHeader")
        .map((i) => ({ title: i.title, type: i.type, url: `${base}/modules/items/${i.id}`, published: i.published })),
    })),
    assignments: assignments
      .filter((a) => !a.is_quiz_assignment)
      .map((a) => ({ name: a.name, url: `${base}/assignments/${a.id}`, due_at: a.due_at, published: a.published })),
    quizzes: quizzes.map((q) => ({ title: q.title, url: `${base}/quizzes/${q.id}`, due_at: q.due_at, published: q.published })),
    pages: pages.map((p) => ({ title: p.title, url: `${base}/pages/${p.url}`, published: p.published, front_page: p.front_page })),
    files: files.map((f) => ({
      name: f.display_name,
      url: `${base}/files/${f.id}`,
      ...(String(f["content-type"] || f.content_type || "").startsWith("image/") ? { image_src: `${base}/files/${f.id}/preview` } : {}),
    })),
    discussions: discussions.map((d) => ({ title: d.title, url: `${base}/discussion_topics/${d.id}`, published: d.published })),
  };
}

const SECTIONS = new Set(["", "modules", "assignments", "assignments/syllabus", "quizzes", "pages", "files", "grades", "announcements", "discussion_topics", "professor", "users", "wiki", "calendar_events"]);

/** Links and image sources in `html` that point at nothing in this course (or at another course). */
export function brokenLinks(html, catalog, courseId) {
  const known = new Set(
    [
      ...catalog.modules.flatMap((m) => [m.url, ...m.items.map((i) => i.url)]),
      ...catalog.assignments.map((a) => a.url),
      ...catalog.quizzes.map((q) => q.url),
      ...catalog.pages.map((p) => p.url),
      ...catalog.files.map((f) => f.url),
      ...catalog.discussions.map((d) => d.url),
    ].map((url) => url.toLowerCase()),
  );
  const broken = [];
  for (const [, , target] of String(html).matchAll(/\s(href|src)\s*=\s*"([^"]*)"/gi)) {
    const p = pathOf(target.replace(/&amp;/g, "&"));
    const match = p && /^\/courses\/(\d+)(?:\/(.*?))?\/?$/.exec(p);
    if (!match) continue;
    if (match[1] !== String(courseId)) {
      broken.push({ link: target, reason: "points at another course" });
      continue;
    }
    const rest = (match[2] || "").replace(/\/(preview|download)$/, "");
    if (SECTIONS.has(rest)) continue;
    if (!known.has(`/courses/${courseId}/${rest}`.toLowerCase())) broken.push({ link: target, reason: "no such item in this course" });
  }
  return broken;
}

const toolchainHome = (client) => path.join(client.config.openlmsHome, "toolchain");
const snapshotBinary = (client) => process.env.OPENLMS_SNAPSHOT || path.join(toolchainHome(client), "bin", "openlms-snapshot");
const mermaidLibrary = (client) =>
  process.env.OPENLMS_MERMAID || path.join(toolchainHome(client), "mermaid", "node_modules", "mermaid", "dist", "mermaid.min.js");

function run(command, args, { input = null, timeout = 75_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { timeout, maxBuffer: 20 * 1024 * 1024, encoding: "buffer" }, (error, stdout, stderr) => {
      if (error && error.code === "ENOENT") return reject(new Error(`${path.basename(command)} is not installed. Run script/openlms/setup toolchain.`));
      if (error && !stdout?.length) return reject(new Error(String(stderr || error.message).trim()));
      resolve(stdout);
    });
    if (input !== null) child.stdin.end(input);
  });
}

async function snapshot(client, args) {
  const binary = snapshotBinary(client);
  if (!fs.existsSync(binary)) throw new Error("Page previews need openlms-snapshot. Run script/openlms/setup toolchain.");
  const out = JSON.parse(String(await run(binary, args)).trim().split("\n").pop() || "{}");
  if (!out.ok) throw new Error(out.error || "openlms-snapshot failed");
  return out;
}

const imageContent = (buffer, summary) => ({
  mcpContent: [
    { type: "text", text: JSON.stringify(summary, null, 2) },
    { type: "image", data: buffer.toString("base64"), mimeType: "image/png" },
  ],
});

function whichDot() {
  for (const dir of [...String(process.env.PATH || "").split(":"), "/opt/homebrew/bin", "/usr/local/bin"]) {
    const candidate = dir && path.join(dir, "dot");
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return "dot";
}

export function createDesignTools(client) {
  return [
    {
      name: "course_links",
      description:
        "Every item of a course the learner can open, with its relative URL: modules and their items, assignments, quizzes, pages, files " +
        "(with an <img> src for images), discussions and the course's own sections (home, syllabus, grades, professor chat, calendar). " +
        "Use these URLs when you link course items on a page; never guess one.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", required: ["course_id"], properties: { course_id: { type: "integer" } } },
      handler: (args) => linkCatalog(client, requireParam(args, "course_id")),
    },
    {
      name: "preview_page",
      description:
        "Screenshot a page of your course exactly as the learner sees it in OpenLMS, so you can check a design before and after you publish it. " +
        "path defaults to the course home. width is the window width (default 1440; try 1280 for a small laptop): the page column is much narrower, " +
        "and the result says how wide it was. selector limits the picture to one element (default #content).",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          path: { type: "string", description: "A path in this course, such as /courses/89/pages/week-1 (default: the course home)." },
          width: { type: "integer", description: "Window width in pixels, 800-2000 (default 1440)." },
          selector: { type: "string", description: "CSS selector of the element to capture (default #content)." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const home = `/courses/${courseId}`;
        const target = pathOf(args.path || home);
        if (!target || !(target === home || target.startsWith(`${home}/`))) throw new Error(`path must be inside ${home}.`);
        const width = Math.min(2000, Math.max(800, Number(args.width) || 1440));
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-preview-"));
        try {
          const out = path.join(dir, "page.png");
          const query = args.path ? new URL(String(args.path), "http://openlms.local").search : "";
          const result = await snapshot(client, ["page", "--url", `${client.baseUrl}${target}${query}`, "--out", out, "--width", String(width), "--selector", args.selector || "#content", "--scale", "1"]);
          return imageContent(fs.readFileSync(out), { path: target, window_width: width, captured_width: Math.round(result.width || width), captured_height: Math.round(result.height || 0), ...(result.note ? { note: result.note } : {}) });
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
    },
    {
      name: "render_diagram",
      roles: ["course"],
      description:
        "Last resort: prefer HTML and CSS (lists, tables, linked steps) on pages and text or TikZ in documents. Use this only when the learner asks for a diagram or nothing else can show it. " +
        "Draws Mermaid or Graphviz DOT source and saves it as SVG and PNG in your workspace (default artifacts/). Returns the paths and a picture of the result.",
      inputSchema: {
        type: "object",
        required: ["kind", "source", "name"],
        properties: {
          kind: { type: "string", enum: ["mermaid", "graphviz"] },
          source: { type: "string", description: "The Mermaid or DOT source." },
          name: { type: "string", description: "File name without extension, e.g. prerequisite-map." },
          dest_dir: { type: "string", description: "Workspace folder to save into (default artifacts)." },
        },
      },
      handler: async (args) => {
        const source = requireParam(args, "source");
        const name = safeFilename(requireParam(args, "name"), "diagram").replace(/\.(svg|png|mmd|dot)$/i, "");
        const dest = requireParam(args, "dest_dir");
        let svg;
        let png;
        if (args.kind === "graphviz") {
          const dot = whichDot();
          svg = await run(dot, ["-Tsvg"], { input: source });
          png = await run(dot, ["-Tpng", "-Gdpi=144"], { input: source });
        } else if (args.kind === "mermaid") {
          const lib = mermaidLibrary(client);
          if (!fs.existsSync(lib)) throw new Error("Mermaid is not installed. Run script/openlms/setup toolchain.");
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-mermaid-"));
          try {
            fs.writeFileSync(path.join(dir, "in.mmd"), source);
            await snapshot(client, ["mermaid", "--lib", lib, "--in", path.join(dir, "in.mmd"), "--svg", path.join(dir, "out.svg"), "--png", path.join(dir, "out.png"), "--scale", "2"]);
            svg = fs.readFileSync(path.join(dir, "out.svg"));
            png = fs.readFileSync(path.join(dir, "out.png"));
          } finally {
            fs.rmSync(dir, { recursive: true, force: true });
          }
        } else {
          throw new Error('kind must be "mermaid" or "graphviz".');
        }
        const saved = { svg: writeNewFile(dest, `${name}.svg`, svg), png: writeNewFile(dest, `${name}.png`, png) };
        return imageContent(png, saved);
      },
    },
    {
      name: "search_course_text",
      description:
        "Find words in everything the learner can read in a course: its name, syllabus, pages, assignments, quizzes, module and item titles, " +
        "calendar events, discussions and file names. Use it to find every place that still names a source (another school, its course number " +
        "or its professors) or an outdated term, then fix each one.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "terms"],
        properties: {
          course_id: { type: "integer" },
          terms: { type: "array", items: { type: "string" }, description: "Words or phrases to find (case-insensitive)." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const terms = (Array.isArray(args.terms) ? args.terms : []).map((t) => String(t).trim()).filter(Boolean);
        if (!terms.length) throw new Error("terms must list at least one word or phrase.");
        const base = `/courses/${courseId}`;
        const [course, pages, assignments, quizzes, modules, events, files, discussions] = await Promise.all([
          client.get(base, { include: ["syllabus_body"] }),
          client.paginate(`${base}/pages`),
          client.paginate(`${base}/assignments`),
          client.paginate(`${base}/quizzes`),
          client.paginate(`${base}/modules`, { include: ["items"] }),
          client.paginate("/calendar_events", { context_codes: [`course_${courseId}`], all_events: true }),
          client.paginate(`${base}/files`),
          client.paginate(`${base}/discussion_topics`),
        ]);
        const bodies = await Promise.all(pages.slice(0, 200).map((p) => client.get(`${base}/pages/${encodeURIComponent(p.url)}`).catch(() => p)));
        const fields = [
          { where: "course name", url: base, text: `${course.name} ${course.course_code}` },
          { where: "syllabus", url: `${base}/assignments/syllabus`, text: course.syllabus_body },
          ...bodies.flatMap((p) => [{ where: `page "${p.title}"`, url: `${base}/pages/${p.url}`, text: `${p.title} ${p.body || ""}` }]),
          ...assignments.map((a) => ({ where: `assignment "${a.name}"`, url: `${base}/assignments/${a.id}`, text: `${a.name} ${a.description || ""}` })),
          ...quizzes.map((q) => ({ where: `quiz "${q.title}"`, url: `${base}/quizzes/${q.id}`, text: `${q.title} ${q.description || ""}` })),
          ...modules.flatMap((m) => [
            { where: `module "${m.name}"`, url: `${base}/modules/${m.id}`, text: m.name },
            ...(m.items || []).map((i) => ({ where: `module item "${i.title}"`, url: `${base}/modules/items/${i.id}`, text: i.title })),
          ]),
          ...events.map((e) => ({ where: `calendar event "${e.title}"`, url: `/calendar?event_id=${e.id}`, text: `${e.title} ${e.description || ""}`, id: e.id })),
          ...files.map((f) => ({ where: `file "${f.display_name}"`, url: `${base}/files/${f.id}`, text: f.display_name })),
          ...discussions.map((d) => ({ where: `discussion "${d.title}"`, url: `${base}/discussion_topics/${d.id}`, text: `${d.title} ${d.message || ""}` })),
        ];
        // Whole words only, so "MIT" does not match "submit".
        const patterns = terms.map((term) => [term, new RegExp(`(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu")]);
        const hits = [];
        for (const field of fields) {
          const plain = stripHtml(field.text);
          for (const [term, pattern] of patterns) {
            const at = plain.search(pattern);
            if (at < 0) continue;
            hits.push({ term, where: field.where, url: field.url, snippet: plain.slice(Math.max(0, at - 50), at + term.length + 50) });
          }
        }
        return { count: hits.length, hits: hits.slice(0, 300) };
      },
    },
  ];
}
