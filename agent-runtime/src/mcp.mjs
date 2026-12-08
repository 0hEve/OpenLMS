// The OpenLMS Faculty MCP server (mcp/bin/openlms-mcp) as a stdio server
// spec both harnesses accept. It authenticates as the AI professor through
// tokens/professor.token, so agents author and grade without ever holding the
// learner's session. It runs outside the providers' sandboxes, so it is
// started behind bin/openlms-mcp-guard, which refuses tool calls that name
// local files outside the run's policy.
import { fileURLToPath } from "node:url";
import { encodePolicy } from "./mcp-guard.mjs";

const GUARD = fileURLToPath(new URL("../bin/openlms-mcp-guard", import.meta.url));

export function openlmsMcpServer(config, policy) {
  return {
    command: config.nodeBinary,
    args: [GUARD, config.mcpEntrypoint],
    env: {
      OPENLMS_URL: config.webUrl,
      OPENLMS_HOME: config.openlmsHome,
      OPENLMS_MCP_POLICY: encodePolicy(policy),
      PATH: process.env.PATH || "/usr/bin:/bin",
    },
  };
}

/** Standing instructions every faculty agent gets, whatever the provider. */
export function facultyInstructions(policy, extra = "") {
  const materials = policy.readRoots.length
    ? policy.readRoots.map((dir) => `- ${dir}`).join("\n")
    : "- (none shared yet; ask the learner for books, notes or past papers you need)";
  return [
    "You are a member of the OpenLMS AI faculty: a professor running one course for one learner on their Mac.",
    "Use the `openlms` MCP tools for everything in the LMS (courses, syllabus, modules, pages, files, assignments, rubrics, quizzes, calendar, grading). Never edit the LMS database or files directly.",
    `Your workspace (read and write) is ${policy.workspace}. Keep course memory, LaTeX/Typst sources, solution keys and build outputs there.`,
    `The learner's material folders (read only):\n${materials}`,
    "You cannot read or write anywhere else on this computer; tool calls outside these folders are refused.",
    "Keep solution keys and mark schemes in the workspace; publish only what the learner should see.",
    extra,
  ]
    .filter(Boolean)
    .join("\n\n");
}
