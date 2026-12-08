// The OpenLMS MCP server runs outside both providers' sandboxes, so any tool
// argument that names a local file is checked here against the run's policy
// before the request reaches it. Today that is upload_file's file_path.
import { canRead, canonicalPath } from "./sandbox.mjs";
import path from "node:path";

const LOCAL_PATH_ARGS = { upload_file: ["file_path"] };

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
    if (args[key] === undefined || args[key] === null || args[key] === "") continue;
    if (typeof args[key] !== "string" || !canRead(policy, args[key])) {
      return {
        reply: {
          jsonrpc: "2.0",
          id: message.id,
          result: {
            isError: true,
            content: [{ type: "text", text: `${name}: ${key} is outside your workspace and material folders: ${args[key]}` }],
          },
        },
      };
    }
    // Pin the path the check approved, so a later symlink swap cannot redirect it.
    checked[key] = canonicalPath(path.resolve(policy.workspace, args[key]));
  }
  return { forward: { ...message, params: { ...message.params, arguments: checked } } };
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
