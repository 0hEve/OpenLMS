import { omitUndefined, requireParam } from "../helpers.mjs";

function summarizePage(p) {
  if (!p) return null;
  return omitUndefined({
    page_id: p.page_id,
    url: p.url,
    title: p.title,
    body: p.body,
    published: p.published,
    front_page: p.front_page,
    todo_date: p.todo_date,
    created_at: p.created_at,
    updated_at: p.updated_at,
    html_url: p.html_url,
  });
}

// Markup Canvas strips from page HTML. Refused up front so the professor
// redesigns instead of publishing a page that silently lost its layout.
const UNSUPPORTED_HOME_MARKUP = [
  [/<style[\s>]/i, "<style> blocks in the HTML (pass the style sheet as css)"],
  [/<link[\s>]/i, "<link> stylesheets (pass the style sheet as css)"],
  [/<script[\s>]/i, "<script>"],
  [/<svg[\s>]/i, "inline <svg> (upload the drawing with upload_file and show it with <img>)"],
  [/<canvas[\s>]/i, "<canvas> (upload a PNG or SVG and show it with <img>)"],
  [/<(form|input|button|select|textarea)[\s>]/i, "form controls (link to the assignment or quiz instead)"],
  [/\son[a-z]+\s*=/i, "event handlers such as onclick"],
];

// The home page's root element. Every rule of its style sheet is scoped to it,
// so the sheet styles the page and never the rest of OpenLMS.
export const HOME_ROOT = "course-home";

function scopeSelector(selector, scope) {
  if (!selector) return null;
  if (/^(:root|html|body)$/i.test(selector) || selector === scope) return scope;
  if (selector.startsWith(`${scope} `) || selector.startsWith(`${scope}.`) || selector.startsWith(`${scope}:`)) return selector;
  return `${scope} ${selector}`;
}

/** Scope a flat style sheet (rules and @media blocks) to `scope`. Other at-rules are refused. */
export function scopeCss(css, scope = `#${HOME_ROOT}`) {
  const src = String(css).replace(/\/\*[\s\S]*?\*\//g, "");
  if (/<\/?style/i.test(src)) throw new Error("css is a plain style sheet: leave out the <style> tags.");
  let out = "";
  let i = 0;
  while (i < src.length) {
    const open = src.indexOf("{", i);
    if (open < 0) {
      if (src.slice(i).trim()) throw new Error(`css has text outside a rule: ${src.slice(i).trim().slice(0, 60)}`);
      break;
    }
    let depth = 1;
    let j = open + 1;
    for (; j < src.length && depth; j += 1) depth += src[j] === "{" ? 1 : src[j] === "}" ? -1 : 0;
    if (depth) throw new Error("css has an unclosed {.");
    const prelude = src.slice(i, open).trim();
    const body = src.slice(open + 1, j - 1);
    if (/^@media\b/i.test(prelude)) out += `${prelude}{${scopeCss(body, scope)}}`;
    else if (prelude.startsWith("@")) throw new Error(`css supports @media only, not ${prelude.split(/\s/)[0]}.`);
    else out += `${prelude.split(",").map((sel) => scopeSelector(sel.trim(), scope)).filter(Boolean).join(",")}{${body.trim()}}`;
    i = j;
  }
  return out;
}

// CSS property names (from style="..." attributes and <style> sheets) and
// element names, so a published page can be compared with what Canvas kept.
const cssProperties = (html) => {
  const text = String(html);
  const decls = [
    ...[...text.matchAll(/style\s*=\s*"([^"]*)"/gi)].map((m) => `;${m[1]}`),
    ...[...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]),
  ].join("\n");
  return new Set([...decls.matchAll(/[{;]\s*([-a-z]+)\s*:/gi)].map((m) => m[1].toLowerCase()));
};
const elementNames = (html) => new Set([...String(html).matchAll(/<([a-z][a-z0-9]*)[\s>/]/gi)].map((m) => m[1].toLowerCase()));
const lost = (sent, kept) => [...sent].filter((name) => !kept.has(name)).sort();

export function createPageTools(client) {
  return [
    {
      name: "set_course_home",
      description: [
        "Design the course's home page: the first thing the learner sees when they open the course. Read the course-home-design playbook first.",
        "Publishes the page as the course front page (replacing the current one) and makes it the course home.",
        `Pass the markup as html and a normal style sheet as css: classes, element selectors, :hover and @media all work. Every rule is scoped to the page (#${HOME_ROOT}), so it cannot restyle the rest of OpenLMS.`,
        "Canvas keeps headings, paragraphs, lists, tables, links, div/section/header/nav/article, <img>, <figure>, <details>, <iframe> and LaTeX \\( ... \\).",
        "It strips <script>, inline <svg>, forms and event handlers, so this tool refuses them; draw diagrams as PNG or SVG files, upload them with upload_file and show them with <img>.",
        "The result lists any CSS property or element Canvas dropped, so you can fix the page and publish again.",
        "The page does not update itself: when the schedule moves on, call this again.",
      ].join(" "),
      inputSchema: {
        type: "object",
        required: ["course_id", "html"],
        properties: {
          course_id: { type: "integer" },
          title: { type: "string", description: "Page title (default: \"Home\")." },
          html: { type: "string", description: "The page's HTML body, without <style>." },
          css: { type: "string", description: "Optional style sheet for the page (no <style> tags). Scoped to the page automatically." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const html = requireParam(args, "html");
        const refused = UNSUPPORTED_HOME_MARKUP.filter(([pattern]) => pattern.test(html)).map(([, what]) => what);
        if (refused.length) throw new Error(`Canvas strips this markup from pages, so the home page would lose it: ${refused.join("; ")}.`);

        const sheet = args.css ? scopeCss(args.css) : "";
        const body = `${sheet ? `<style>${sheet}</style>` : ""}<div id="${HOME_ROOT}">${html}</div>`;
        const page = await client.put(`/courses/${courseId}/front_page`, {
          wiki_page: { title: args.title || "Home", body, published: true, editing_roles: "teachers" },
        });
        const course = await client.put(`/courses/${courseId}`, { course: { default_view: "wiki" } });
        const dropped = {
          css_properties: lost(cssProperties(body), cssProperties(page.body)),
          elements: lost(elementNames(body), elementNames(page.body)),
        };
        return omitUndefined({
          page: summarizePage({ ...page, body: undefined }),
          default_view: course.default_view,
          ...(dropped.css_properties.length || dropped.elements.length ? { dropped_by_canvas: dropped } : {}),
        });
      },
    },

    {
      name: "list_pages",
      description: "List wiki pages (lecture notes, readings, guides) in a course.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          search_term: { type: "string" },
          sort: { type: "string", enum: ["title", "created_at", "updated_at"] },
          published: { type: "boolean" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const pages = await client.paginate(
          `/courses/${courseId}/pages`,
          omitUndefined({
            search_term: args.search_term,
            sort: args.sort,
            published: args.published,
          }),
        );
        return {
          count: pages.length,
          pages: pages.map(summarizePage),
        };
      },
    },

    {
      name: "get_page",
      description: "Read a course wiki page including its full HTML body.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "page_url"],
        properties: {
          course_id: { type: "integer" },
          page_url: {
            type: "string",
            description: "The page's URL slug (e.g., 'week-1-lecture-notes') or numeric page_id.",
          },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const pageUrl = requireParam(args, "page_url");
        const page = await client.get(
          `/courses/${courseId}/pages/${encodeURIComponent(String(pageUrl))}`,
        );
        return summarizePage(page);
      },
    },

    {
      name: "create_page",
      description:
        "Create a course wiki page (lecture notes, reading guide, study sheet) and optionally attach it directly to a module.",
      inputSchema: {
        type: "object",
        required: ["course_id", "title", "body"],
        properties: {
          course_id: { type: "integer" },
          title: { type: "string", description: "Page title." },
          body: { type: "string", description: "HTML content of the page." },
          published: { type: "boolean", description: "Publish immediately (default: true)." },
          front_page: { type: "boolean", description: "Set as the course front page." },
          todo_date: {
            type: "string",
            description: "Optional ISO 8601 date to show this reading on the learner's To-Do list.",
          },
          module_id: {
            type: "integer",
            description: "Optional module ID to automatically add this page to.",
          },
          module_position: { type: "integer", description: "Optional position in the module." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const title = requireParam(args, "title");
        const body = requireParam(args, "body");

        const page = await client.post(`/courses/${courseId}/pages`, {
          wiki_page: omitUndefined({
            title,
            body,
            published: args.published !== false,
            front_page: args.front_page,
            todo_date: args.todo_date,
            editing_roles: "teachers",
          }),
        });

        let moduleItem = null;
        if (args.module_id) {
          moduleItem = await client.post(
            `/courses/${courseId}/modules/${args.module_id}/items`,
            {
              module_item: omitUndefined({
                type: "Page",
                page_url: page.url,
                title: page.title,
                position: args.module_position,
              }),
            },
          );
        }

        return omitUndefined({
          page: summarizePage(page),
          module_item_id: moduleItem?.id,
        });
      },
    },

    {
      name: "update_page",
      description: "Update a course page's title, HTML body, published state, front_page flag, or todo_date.",
      inputSchema: {
        type: "object",
        required: ["course_id", "page_url"],
        properties: {
          course_id: { type: "integer" },
          page_url: { type: "string", description: "Page URL slug or numeric ID." },
          title: { type: "string" },
          body: { type: "string", description: "Updated HTML content." },
          published: { type: "boolean" },
          front_page: { type: "boolean" },
          todo_date: { type: ["string", "null"] },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const pageUrl = requireParam(args, "page_url");
        const updated = await client.put(
          `/courses/${courseId}/pages/${encodeURIComponent(String(pageUrl))}`,
          {
            wiki_page: omitUndefined({
              title: args.title,
              body: args.body,
              published: args.published,
              front_page: args.front_page,
              todo_date: args.todo_date,
            }),
          },
        );
        return summarizePage(updated);
      },
    },

    {
      name: "delete_page",
      description: "Delete a wiki page from a course.",
      annotations: { destructiveHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "page_url"],
        properties: {
          course_id: { type: "integer" },
          page_url: { type: "string" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const pageUrl = requireParam(args, "page_url");
        await client.delete(
          `/courses/${courseId}/pages/${encodeURIComponent(String(pageUrl))}`,
        );
        return { deleted: true, page_url: pageUrl };
      },
    },
  ];
}
