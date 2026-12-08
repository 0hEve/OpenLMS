// The OpenLMS MCP server runs outside both providers' sandboxes, so any tool
// argument that names a local file is checked here against the run's policy
// before the request reaches it. Today that is upload_file's file_path.
import { canRead, canonicalPath } from "./sandbox.mjs";
import path from "node:path";

const LOCAL_PATH_ARGS = {
  upload_file: ["file_path"],
  faculty_open_course: ["materials"],
};

function checkPath(policy, name, key, rawValue) {
  if (typeof rawValue !== "string" || !canRead(policy, rawValue)) {
    return {
      error: `${name}: ${key} is outside your workspace and material folders: ${rawValue}`,
    };
  }
  return { pinned: canonicalPath(path.resolve(policy.workspace, rawValue)) };
}

/**
 * Check one client -> server JSON-RPC message.
 * Returns { forward } with the message to send on (local paths made absolute
 * and canonical), or { reply } with a tool error to send back instead.
 */
export function guardMessage(policy, message) {
  if (message?.method !== "tools/call") return { forward: message };
  const name = message.params?.name;
  const keys = LOCAL_PATH_ARGS[name];
  const args = message.params?.arguments;
  if (!keys || !args || typeof args !== "object") return { forward: message };

  const checked = { ...args };
  for (const key of keys) {
    const val = args[key];
    if (val === undefined || val === null || val === "") continue;
    if (Array.isArray(val)) {
      const pinnedList = [];
      for (const item of val) {
        const res = checkPath(policy, name, key, item);
        if (res.error) {
          return {
            reply: {
              jsonrpc: "2.0",
              id: message.id,
              result: { isError: true, content: [{ type: "text", text: res.error }] },
            },
          };
        }
        pinnedList.push(res.pinned);
      }
      checked[key] = pinnedList;
    } else {
      const res = checkPath(policy, name, key, val);
      if (res.error) {
        return {
          reply: {
            jsonrpc: "2.0",
            id: message.id,
            result: { isError: true, content: [{ type: "text", text: res.error }] },
          },
        };
      }
      checked[key] = res.pinned;
    }
  }
  return { forward: { ...message, params: { ...message.params, arguments: checked } } };
}

/**
 * Check one parsed line. The server also runs JSON-RPC batches (arrays), so
 * every call in a batch is checked: the allowed ones go on as one batch, and
 * each refused one is answered on its own line.
 * @returns {{forward: object|object[]|null, replies: object[]}}
 */
export function guardLine(policy, parsed) {
  if (!Array.isArray(parsed)) {
    const { forward, reply } = guardMessage(policy, parsed);
    return reply ? { forward: null, replies: [reply] } : { forward, replies: [] };
  }
  const forward = [];
  const replies = [];
  for (const message of parsed) {
    const result = guardMessage(policy, message);
    if (result.reply) replies.push(result.reply);
    else forward.push(result.forward);
  }
  return { forward: forward.length ? forward : null, replies };
}

/** The env value a guarded MCP server reads its policy from. */
export function encodePolicy(policy) {
  return JSON.stringify({ workspace: policy.workspace, readable: policy.readable });
}

export function decodePolicy(raw) {
  const parsed = JSON.parse(raw || "null");
  if (!parsed || typeof parsed.workspace !== "string" || !Array.isArray(parsed.readable)) {
    throw new Error("OPENLMS_MCP_POLICY is missing or invalid");
  }
  return parsed;
}
