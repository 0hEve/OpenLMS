// fetch_url: save a public web page or file (OCW lecture notes, a paper, a
// problem set) into the agent's workspace. Codex shells have no network and
// Claude's WebFetch returns a summary, not bytes, so this is how either
// provider keeps a real copy to read, grep and cite. Private and loopback
// addresses are refused on every hop.
import http from "node:http";
import https from "node:https";
import { guardedLookup, urlViolation } from "../net-guard.mjs";
import { extensionFor, safeFilename, sha256, writeNewFile } from "../local-files.mjs";
import { requireParam } from "../helpers.mjs";

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 30_000; // idle socket
const DEADLINE_MS = 120_000; // whole download, so a trickling server cannot hold the call
const ALLOWED_TYPES = [
  /^text\/(html|plain|markdown|csv|x-tex|xml)$/,
  /^application\/(pdf|xhtml\+xml|xml|json|zip|epub\+zip|x-tex|x-ipynb\+json)$/,
  /^application\/vnd\.openxmlformats-officedocument\./,
  /^image\/(png|jpeg|gif|webp|svg\+xml)$/,
];

function getOnce(url) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const req = lib.get(
      url,
      { lookup: guardedLookup, timeout: TIMEOUT_MS, headers: { "user-agent": "OpenLMS-Faculty/0.1", accept: "*/*" } },
      (res) => resolve(res),
    );
    req.on("timeout", () => req.destroy(new Error(`timed out after ${TIMEOUT_MS / 1000}s`)));
    req.on("error", reject);
  });
}

async function readCapped(res) {
  const chunks = [];
  let size = 0;
  const timer = setTimeout(() => res.destroy(new Error(`download took longer than ${DEADLINE_MS / 1000}s`)), DEADLINE_MS);
  try {
    for await (const chunk of res) {
      size += chunk.length;
      if (size > MAX_BYTES) {
        res.destroy();
        throw new Error(`response is larger than ${MAX_BYTES / 1024 / 1024} MB`);
      }
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks);
}


/** Follow up to MAX_REDIRECTS redirects, re-checking every hop. */
export async function fetchPublic(raw, { check = urlViolation } = {}) {
  let url = new URL(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const problem = await check(url.toString());
    if (problem) throw new Error(problem);
    const res = await getOnce(url);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      url = new URL(res.headers.location, url);
      continue;
    }
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.resume();
      throw new Error(`HTTP ${res.statusCode} from ${url.host}`);
    }
    const contentType = String(res.headers["content-type"] || "application/octet-stream").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_TYPES.some((re) => re.test(contentType))) {
      res.resume();
      throw new Error(`refusing ${contentType} from ${url.host}; only documents, pages, data and images are saved`);
    }
    return { url, contentType, buffer: await readCapped(res) };
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects`);
}

export function createWebTools() {
  return [
    {
      name: "fetch_url",
      description:
        "Save a public web page or file (lecture notes PDF, OCW problem set, paper, syllabus page) into your workspace (default research/<host>/) so you can read, grep and cite it. " +
        "Use your own web search to find URLs; use this to keep the source.",
      // Writes only into the caller's own workspace, never the LMS.
      roles: ["dean", "course"],
      inputSchema: {
        type: "object",
        required: ["url"],
        properties: {
          url: { type: "string", description: "http(s) URL." },
          dest_dir: { type: "string", description: "Workspace folder to save into (default research)." },
        },
      },
      handler: async (args) => {
        const { url, contentType, buffer } = await fetchPublic(requireParam(args, "url"));
        const digest = sha256(buffer);
        const segment = url.pathname.split("/").filter(Boolean).pop() || "index";
        let last = segment;
        try {
          last = decodeURIComponent(segment);
        } catch {
          // keep the raw segment
        }
        const ext = extensionFor(contentType);
        const stem = safeFilename(last.replace(/\.[^.]+$/, ""), "index").slice(0, 80);
        const name = `${stem}-${digest.slice(0, 8)}${ext || (last.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? "")}`;
        const saved = writeNewFile(requireParam(args, "dest_dir"), name, buffer, { subdir: url.hostname });
        return { path: saved, url: url.toString(), content_type: contentType, size: buffer.length, sha256: digest };
      },
    },
  ];
}
