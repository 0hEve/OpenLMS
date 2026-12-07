import http from "node:http";
import { OpenLMSClient } from "./client.mjs";
import { MCPServer } from "./server.mjs";
import { registerFacultyCapabilities } from "./tools/index.mjs";

// Local playground: call the Faculty MCP document tools as an agent would and
// watch the learner's DocViewer update next to the JSON-RPC trace.
const DOC_TOOLS = ["inspect_document", "annotate_document", "update_document_annotation", "delete_document_annotation"];

export function startSimulator({ port = Number(process.env.OPENLMS_SIM_PORT || 3940) } = {}) {
  const client = new OpenLMSClient();
  const mcp = new MCPServer({ name: "openlms-faculty", version: "sim" });
  registerFacultyCapabilities(mcp, client);
  let rpcId = 0;

  const routes = {
    "GET /": async () => ({ type: "text/html; charset=utf-8", body: PAGE }),
    "GET /tools": async () => mcp.listTools().filter((t) => DOC_TOOLS.includes(t.name)),
    "GET /documents": async () => findDocuments(client),
    "POST /call": async (body) => {
      const request = { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: body };
      return { request, response: await mcp.handleMessage(request) };
    },
  };

  const server = http.createServer(async (req, res) => {
    if (/^\/(openlms_docviewer|fonts)\//.test(req.url)) return proxy(client, req, res);
    const route = routes[`${req.method} ${req.url.split("?")[0]}`];
    if (!route) return res.writeHead(404).end();
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const out = await route(raw ? JSON.parse(raw) : {});
      if (out?.type) return res.writeHead(200, { "Content-Type": out.type }).end(out.body);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: err.message }));
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`OpenLMS MCP simulator on http://127.0.0.1:${port} (OpenLMS at ${client.baseUrl})`);
  });
  return server;
}

// Serve the viewer through this origin: Canvas only allows same-origin framing.
async function proxy(client, req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = Object.fromEntries(["cookie", "content-type", "accept", "x-csrf-token"].filter((h) => req.headers[h]).map((h) => [h, req.headers[h]]));
  const upstream = await fetch(client.baseUrl + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" });
  const keep = ["content-type", "content-disposition", "cache-control", "location"];
  res.writeHead(upstream.status, Object.fromEntries(keep.filter((h) => upstream.headers.get(h)).map((h) => [h, upstream.headers.get(h)])));
  res.end(Buffer.from(await upstream.arrayBuffer()));
}

// Submission files and course PDFs the faculty token can see.
async function findDocuments(client) {
  const courses = await client.paginate(`/accounts/${client.defaultAccountId}/courses`, {}, { maxPages: 2 });
  const perCourse = await Promise.all(
    courses.map(async (course) => {
      const [subs, files] = await Promise.all([
        client.get(`/courses/${course.id}/students/submissions`, { student_ids: ["all"], per_page: 100 }).catch(() => []),
        client.get(`/courses/${course.id}/files`, { content_types: ["application/pdf"], per_page: 50 }).catch(() => []),
      ]);
      const fromSubs = (subs || []).flatMap((s) =>
        (s.attachments || []).map((a) => ({
          label: `${course.name} · submission · ${a.display_name}`,
          args: { file_id: a.id, submission_id: s.id },
        })),
      );
      const fromFiles = (files || []).map((f) => ({ label: `${course.name} · file · ${f.display_name}`, args: { file_id: f.id } }));
      return [...fromSubs, ...fromFiles];
    }),
  );
  return perCourse.flat();
}

const PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>MCP Simulator</title>
<style>
  :root { --brand:#0374b5; --border:#c7cdd1; --text:#2d3b45; --muted:#6b7780; --bg:#f5f5f5; }
  * { box-sizing:border-box } body { margin:0; height:100vh; display:grid; grid-template-columns:400px 1fr; font:14px/1.5 Lato,"Helvetica Neue",Arial,sans-serif; color:var(--text); background:var(--bg) }
  aside { display:flex; flex-direction:column; gap:12px; padding:16px; overflow:auto; background:#fff; border-right:1px solid var(--border) }
  h1 { margin:0; font-size:18px } h1 small { display:block; font-size:12px; font-weight:400; color:var(--muted) }
  label { font-size:12px; font-weight:700; color:var(--muted) }
  select, textarea, button { font:inherit; color:inherit } select, textarea { width:100%; padding:6px 8px; border:1px solid var(--border); border-radius:4px; background:#fff }
  textarea { min-height:180px; font:12px/1.45 Menlo,monospace; resize:vertical }
  .desc { margin:0; font-size:12px; color:var(--muted) }
  .row { display:flex; gap:8px } button { height:34px; padding:0 14px; border:1px solid var(--border); border-radius:4px; background:var(--bg); cursor:pointer }
  button.primary { background:var(--brand); border-color:var(--brand); color:#fff }
  pre { flex:1; min-height:160px; margin:0; padding:10px; overflow:auto; border:1px solid var(--border); border-radius:4px; background:#fafbfc; font:11.5px/1.45 Menlo,monospace; white-space:pre-wrap }
  .err { color:#e0061f } iframe { width:100%; height:100%; border:0 }
</style></head><body>
<aside>
  <h1>Faculty MCP simulator<small>Calls the real MCP tools as the faculty token; the viewer on the right is what the learner sees.</small></h1>
  <div><label for="doc">Document</label><select id="doc"></select></div>
  <div><label for="tool">Tool</label><select id="tool"></select><p class="desc" id="desc"></p></div>
  <div><label for="args">Arguments (JSON)</label><textarea id="args" spellcheck="false"></textarea></div>
  <div class="row"><button class="primary" id="run">Call tool</button><button id="example">Example args</button></div>
  <label>JSON-RPC trace</label><pre id="out">Pick a document to start.</pre>
</aside>
<iframe id="viewer" title="Learner document viewer"></iframe>
<script type="module">
  const $ = (id) => document.getElementById(id);
  const json = (url, body) => fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}).then((r) => r.json());
  let docs = [], tools = [], lastInspect = null;

  function example(name) {
    const target = docs[$("doc").value]?.args || {};
    const line = lastInspect?.pages?.[0]?.text.split("\n").find((l) => l.length > 24) || "1: ";
    const quote = line.replace(/^\d+: /, "").split(" ").slice(0, 6).join(" ");
    const first = lastInspect?.annotations?.[0]?.id || 1;
    return {
      inspect_document: target,
      annotate_document: { ...target, replace_mine: true, annotations: [
        { quote, type: "highlight", category: "praise", comment: "Clear statement of the key idea." },
        { page: 1, line: 2, type: "point", category: "question", comment: "Can you justify this step?" } ] },
      update_document_annotation: { file_id: target.file_id, annotation_id: first, comment: "Updated feedback", category: "suggestion" },
      delete_document_annotation: { file_id: target.file_id, annotation_id: first },
    }[name];
  }

  async function call(name, args) {
    $("out").textContent = "Calling " + name + "...";
    const { request, response, error } = await json("/call", { name, arguments: args });
    if (error) return ($("out").innerHTML = '<span class="err">' + error + "</span>");
    const text = response.result?.content?.[0]?.text ?? JSON.stringify(response.error);
    let result; try { result = JSON.parse(text); } catch { result = text; }
    $("out").textContent = "→ " + JSON.stringify(request, null, 1) + "\n\n← " + (response.result?.isError ? "ERROR " : "") + (typeof result === "string" ? result : JSON.stringify(result, null, 1));
    $("out").classList.toggle("err", !!response.result?.isError);
    if (name === "inspect_document" && result.viewer_url) { lastInspect = result; $("viewer").src = new URL(result.viewer_url).pathname; }
    else if (!response.result?.isError && name !== "inspect_document") $("viewer").contentWindow.postMessage({ type: "openlms:reload_annotations" }, location.origin);
  }

  $("tool").onchange = () => {
    const t = tools.find((t) => t.name === $("tool").value);
    $("desc").textContent = t.description;
    $("args").value = JSON.stringify(example(t.name), null, 2);
  };
  $("example").onclick = $("tool").onchange;
  $("doc").onchange = async () => { lastInspect = null; await call("inspect_document", docs[$("doc").value].args); $("tool").onchange(); };
  $("run").onclick = () => { try { call($("tool").value, JSON.parse($("args").value)); } catch (e) { $("out").textContent = "Invalid JSON: " + e.message; } };

  tools = await json("/tools");
  $("tool").innerHTML = tools.map((t) => '<option>' + t.name + "</option>").join("");
  docs = await json("/documents");
  if (docs.error || !docs.length) { $("out").textContent = docs.error || "No documents found. Upload a PDF to a course or submission first."; }
  else {
    $("doc").innerHTML = docs.map((d, i) => '<option value="' + i + '">' + d.label.replace(/</g, "&lt;") + "</option>").join("");
    const preferred = new URLSearchParams(location.search).get("file_id");
    const index = docs.findIndex((d) => String(d.args.file_id) === preferred);
    $("doc").value = String(index >= 0 ? index : 0);
    $("doc").onchange();
  }
</script></body></html>`;
