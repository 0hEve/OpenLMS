// The OpenLMS Faculty MCP server (mcp/bin/openlms-mcp) as a stdio server
// spec both harnesses accept. It authenticates as the AI professor through
// tokens/professor.token, so agents author and grade without ever holding the
// learner's session. It runs outside the providers' sandboxes, so it is
// started behind bin/openlms-mcp-guard, which refuses tool calls that name
// local files outside the run's policy.
//
// Faculty network tools authenticate back to the runtime with a per-run
// OPENLMS_RUN_TOKEN (revoked when the run ends); agents.token never enters
// an MCP process.
import { fileURLToPath } from "node:url";
import { encodePolicy } from "./mcp-guard.mjs";

const GUARD = fileURLToPath(new URL("../bin/openlms-mcp-guard", import.meta.url));

export function openlmsMcpServer(
  config,
  policy,
  { role = null, scopedCourseId = null, runToken = null, agentsUrl = null } = {},
) {
  const env = {
    OPENLMS_URL: config.webUrl,
    OPENLMS_HOME: config.openlmsHome,
    OPENLMS_MCP_POLICY: encodePolicy(policy),
    PATH: process.env.PATH || "/usr/bin:/bin",
  };
  if (role) env.OPENLMS_MCP_ROLE = role;
  if (scopedCourseId != null) env.OPENLMS_SCOPED_COURSE_ID = String(scopedCourseId);
  if (runToken) env.OPENLMS_RUN_TOKEN = runToken;
  if (agentsUrl) env.OPENLMS_AGENTS_URL = agentsUrl;
  return {
    command: config.nodeBinary,
    args: [GUARD, config.mcpEntrypoint],
    env,
  };
}

/** Standing instructions every faculty agent gets, whatever the provider. */
export function facultyInstructions(policy, extra = "", { role = null, skillsIndex = "", botLabel = null } = {}) {
  const materials = policy.readRoots.length
    ? policy.readRoots.map((dir) => `- ${dir}`).join("\n")
    : "- (none shared yet; ask the learner for books, notes or past papers you need)";

  const internal = (policy.internalReadRoots || []).length
    ? policy.internalReadRoots.map((dir) => `- ${dir}`).join("\n")
    : null;

  const intro =
    role === "dean"
      ? "You are the Dean of Faculty at OpenLMS: the learner's Chief of Staff and single point of contact across all courses and academic departments on this Mac."
      : role === "consult"
        ? `You are ${botLabel || "a member of the OpenLMS AI faculty"}, answering a read-only consultation from a colleague. Answer from your memory, workspace, and read-only LMS checks; act on nothing and edit nothing.`
        : `You are ${botLabel || "a member of the OpenLMS AI faculty"}: the AI professor running this course for one learner on their Mac.`;

  const workspaceLine =
    policy.mode === "consult"
      ? `Your workspace (read only during consultation) is ${policy.workspace}. You cannot write files or mutate the LMS during a consultation.`
      : `Your workspace (read and write) is ${policy.workspace}. Keep memory (MEMORY.md <= 150 lines), LaTeX and Markdown sources, solution keys and build outputs there.`;

  const extraWrite =
    policy.writeRoots.length > 1
      ? `Additional writable directories:\n${policy.writeRoots.slice(1).map((d) => `- ${d}`).join("\n")}`
      : "";

  const internalLine = internal ? `Read-only faculty context & playbooks:\n${internal}` : "";

  return [
    intro,
    "Use the `openlms` MCP tools for everything in the LMS and faculty network. Never edit the LMS database or files directly.",
    workspaceLine,
    extraWrite,
    `The learner's material folders (read only):\n${materials}`,
    internalLine,
    "You cannot read or write anywhere else on this computer; tool calls outside these folders are refused.",
    role === "dean"
      ? "Never claim a course professor finished work until their report actually arrives."
      : [
          "Keep solution keys and mark schemes in solution_keys/. Build what the learner should see into artifacts/ and publish it with upload_file; the same filename replaces the old version in place.",
          "Whenever you author a worksheet, problem set, quiz or exam, write its mark scheme or worked solutions in solution_keys/ in the same turn, from the same source where you can; if you find published work without one, write it.",
          "Mark schemes are teaching material: publish them when they help the learner learn, with publish_solutions (now) or release_after_assignment_id (after grading). Without one of those, upload_file refuses them so nothing leaks by accident.",
          "download_file copies a submission into inbox/ to run or compile it; fetch_url keeps a copy of a web source in research/.",
        ].join(" "),
    skillsIndex,
    extra,
  ]
    .filter(Boolean)
    .join("\n\n");
}
