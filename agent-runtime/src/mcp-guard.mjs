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
 * every call in a batch is checked. A batch with a refused call is refused as a
 * whole, answered with one array like any batch response, so nothing in it runs.
 * @returns {{forward: object|object[]|null, reply: object|object[]|null}}
 */
export function guardLine(policy, parsed) {
  // A notification (no id) is never answered, even when refused.
  const isNotification = (message) => message?.id === undefined || message?.id === null;
  if (!Array.isArray(parsed)) {
    const { forward, reply } = guardMessage(policy, parsed);
    if (!reply) return { forward, reply: null };
    return { forward: null, reply: isNotification(parsed) ? null : reply };
  }
  const results = parsed.map((message) => guardMessage(policy, message));
  if (!results.some((r) => r.reply)) return { forward: results.map((r) => r.forward), reply: null };
  const reply = parsed
    .map((message, i) => {
      if (isNotification(message)) return null;
      if (results[i].reply) return results[i].reply;
      return {
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32600, message: "Not run: another call in this batch was refused." },
      };
    })
    .filter(Boolean);
  return { forward: null, reply: reply.length ? reply : null };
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
