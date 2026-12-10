import readline from "node:readline";

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

const ACCOUNT_OR_GLOBAL_TOOLS = new Set([
  "create_course",
  "delete_course",
  "enroll_user",
  "update_calendar_event",
  "delete_calendar_event",
]);

const VALID_ROLES = new Set(["dean", "course", "consult"]);

// Arguments that name a file on this Mac. The server runs outside the agent's
// sandbox, so an agent (any role or course scope) may use them only behind
// agent-runtime's openlms-mcp-guard, which checks and pins every path first.
const LOCAL_PATH_ARGS = ["file_path", "dest_dir"];

// Tools that expose private quiz answer keys/weights and must never be called
// by roles whose replies go directly to the learner or back to the Dean.
const ANSWER_KEY_TOOLS = new Set(["list_quiz_questions"]);

function isCourseTool(tool) {
  return !ACCOUNT_OR_GLOBAL_TOOLS.has(tool.name) &&
    !tool.roles &&
    (tool.name === "list_calendar_events" || Boolean(tool.inputSchema?.properties?.course_id));
}

function isToolAllowed(tool, role, scopedCourseId) {
  if (!role) {
    return !scopedCourseId || isCourseTool(tool);
  }
  if (tool.roles) {
    return tool.roles.includes(role);
  }
  if (role === "dean") {
    return (
      tool.annotations?.readOnlyHint === true &&
      !ACCOUNT_OR_GLOBAL_TOOLS.has(tool.name) &&
      !ANSWER_KEY_TOOLS.has(tool.name)
    );
  }
  if (role === "course") {
    return Boolean(scopedCourseId) && isCourseTool(tool);
  }
  if (role === "consult") {
    if (
      tool.annotations?.readOnlyHint !== true ||
      ACCOUNT_OR_GLOBAL_TOOLS.has(tool.name) ||
      ANSWER_KEY_TOOLS.has(tool.name)
    ) {
      return false;
    }
    return !scopedCourseId || isCourseTool(tool);
  }
  return false;
}

function scopedArguments(courseId, tool, args) {
  if (!isCourseTool(tool)) throw new Error(`Tool "${tool.name}" is unavailable in course scope`);
  if (tool.name === "list_calendar_events") {
    if (args.course_ids !== undefined && (!Array.isArray(args.course_ids) ||
        args.course_ids.some((id) => String(id) !== courseId))) {
      throw new Error("Calendar access is restricted to the assigned course");
    }
    return { ...args, course_ids: [courseId] };
  }

  if (String(args.course_id) !== courseId) {
    throw new Error(`Tool "${tool.name}" requires the assigned course_id ${courseId}`);
  }
  // Canvas route IDs are interpolated by the handlers. MCP clients can call
  // tools directly, so their advertised schemas do not validate the input.
  for (const [name, schema] of Object.entries(tool.inputSchema.properties)) {
    if (schema.type === "integer" && args[name] != null &&
        (!["number", "string"].includes(typeof args[name]) || !/^-?\d+$/.test(String(args[name])))) {
      throw new Error(`Invalid integer argument: ${name}`);
    }
  }
  if (args.page_url === "." || args.page_url === "..") throw new Error("Invalid page URL");
  if (tool.name === "update_course" && args.event === "delete") {
    throw new Error("A course agent cannot delete its course");
  }
  return { ...args, course_id: courseId };
}

/**
 * Lightweight, zero-dependency MCP JSON-RPC 2.0 server over stdio.
 */
export class MCPServer {
  constructor({ name, version, instructions = "", scopedCourseId = undefined, role = undefined, guarded = undefined }) {
    this.serverInfo = { name, version };
    this.instructions = instructions;
    const rawScope = scopedCourseId === undefined ? process.env.OPENLMS_SCOPED_COURSE_ID : scopedCourseId;
    this.scopedCourseId = rawScope == null ? null : String(rawScope);
    if (this.scopedCourseId !== null && !/^[1-9]\d*$/.test(this.scopedCourseId)) {
      throw new Error("OPENLMS_SCOPED_COURSE_ID must be a positive Canvas course ID");
    }
    const rawRole = role === undefined ? process.env.OPENLMS_MCP_ROLE : role;
    this.role = rawRole == null || rawRole === "" ? null : String(rawRole).trim().toLowerCase();
    if (this.role !== null && !VALID_ROLES.has(this.role)) {
      throw new Error(`OPENLMS_MCP_ROLE must be one of ${[...VALID_ROLES].join(", ")}`);
    }
    if (this.role === "course" && !this.scopedCourseId) {
      throw new Error("OPENLMS_MCP_ROLE=course requires OPENLMS_SCOPED_COURSE_ID");
    }
    this.guarded = guarded === undefined ? process.env.OPENLMS_MCP_GUARDED === "1" : Boolean(guarded);
    this.tools = new Map();
    this.resources = new Map();
    this.prompts = new Map();
  }

  registerTool(tool) {
    if (!tool?.name || typeof tool.handler !== "function") {
      throw new Error(`Invalid tool registration: ${tool?.name}`);
    }
    this.tools.set(tool.name, tool);
  }

  registerTools(tools) {
    for (const tool of tools) {
      this.registerTool(tool);
    }
  }

  registerResource(resource) {
    this.resources.set(resource.uri, resource);
  }

  registerPrompt(prompt) {
    this.prompts.set(prompt.name, prompt);
  }

  /** Agents (a role or course scope) reach local files only through the guard. */
  get localPathsAllowed() {
    return this.guarded || (!this.role && !this.scopedCourseId);
  }

  listTools() {
    return Array.from(this.tools.values())
      .filter((t) => isToolAllowed(t, this.role, this.scopedCourseId))
      .map((t) => {
        const def = {
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema || { type: "object", properties: {} },
        };
        if (!this.localPathsAllowed && LOCAL_PATH_ARGS.some((key) => def.inputSchema.properties?.[key])) {
          const properties = { ...def.inputSchema.properties };
          for (const key of LOCAL_PATH_ARGS) delete properties[key];
          def.inputSchema = { ...def.inputSchema, properties };
        }
        if (this.role === "course" && t.name === "faculty_coordinate" && def.inputSchema?.properties?.mode) {
          def.inputSchema = {
            ...def.inputSchema,
            properties: {
              ...def.inputSchema.properties,
              mode: { type: "string", enum: ["consult"], description: "Course professors may only consult colleagues (read-only)." },
            },
          };
          delete def.inputSchema.properties.answers;
        }
        if (t.annotations) {
          def.annotations = t.annotations;
        }
        return def;
      });
  }

  listResources() {
    if (this.scopedCourseId) return [];
    return Array.from(this.resources.values()).map((r) => ({
      uri: r.uri,
      name: r.name,
      description: r.description,
      mimeType: r.mimeType || "application/json",
    }));
  }

  listPrompts() {
    if (this.scopedCourseId) return [];
    return Array.from(this.prompts.values()).map((p) => ({
      name: p.name,
      description: p.description,
      arguments: p.arguments || [],
    }));
  }

  async handleMessage(message) {
    if (!message || typeof message !== "object") {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      };
    }

    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    try {
      let result;

      switch (method) {
        case "initialize": {
          const requested = params?.protocolVersion;
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
            ? requested
            : SUPPORTED_PROTOCOL_VERSIONS[0];
          result = {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              ...(this.listResources().length > 0 ? { resources: { listChanged: false } } : {}),
              ...(this.listPrompts().length > 0 ? { prompts: { listChanged: false } } : {}),
            },
            serverInfo: this.serverInfo,
            ...(this.instructions ? { instructions: this.instructions } : {}),
          };
          break;
        }

        case "ping": {
          result = {};
          break;
        }

        case "tools/list": {
          result = { tools: this.listTools() };
          break;
        }

        case "tools/call": {
          const toolName = params?.name;
          const args = params?.arguments || {};
          const tool = this.tools.get(toolName);
          if (!tool) {
            return isNotification
              ? null
              : {
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32602, message: `Unknown tool: ${toolName}` },
                };
          }

          try {
            if (!isToolAllowed(tool, this.role, this.scopedCourseId)) {
              throw new Error(`Tool "${tool.name}" is unavailable for role "${this.role || "course"}"`);
            }
            if (!this.localPathsAllowed && LOCAL_PATH_ARGS.some((key) => args[key] !== undefined)) {
              throw new Error(`${LOCAL_PATH_ARGS.filter((key) => args[key] !== undefined).join(", ")} needs the OpenLMS agent runtime's file guard`);
            }
            const needsCourseScope = Boolean(this.scopedCourseId) && !tool.roles;
            const effectiveArgs = needsCourseScope ? scopedArguments(this.scopedCourseId, tool, args) : args;
            const output = await tool.handler(effectiveArgs, {
              scopedCourseId: this.scopedCourseId,
              role: this.role,
            });
            // A tool that returns { mcpContent } sends those blocks as they are (text and images).
            if (output && Array.isArray(output.mcpContent)) {
              result = { content: output.mcpContent, isError: false };
            } else {
              const text =
                typeof output === "string"
                  ? output
                  : JSON.stringify(output, null, 2);
              result = {
                content: [{ type: "text", text }],
                isError: false,
              };
            }
          } catch (err) {
            result = {
              content: [
                {
                  type: "text",
                  text: err?.message || String(err),
                },
              ],
              isError: true,
            };
          }
          break;
        }

        case "resources/list": {
          result = { resources: this.listResources() };
          break;
        }

        case "resources/read": {
          const uri = params?.uri;
          const resource = this.scopedCourseId ? null : this.resources.get(uri);
          if (!resource) {
            return isNotification
              ? null
              : {
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32602, message: `Unknown resource: ${uri}` },
                };
          }
          const data = await resource.handler();
          const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
          result = {
            contents: [
              {
                uri,
                mimeType: resource.mimeType || "application/json",
                text,
              },
            ],
          };
          break;
        }

        case "prompts/list": {
          result = { prompts: this.listPrompts() };
          break;
        }

        case "prompts/get": {
          const name = params?.name;
          const prompt = this.scopedCourseId ? null : this.prompts.get(name);
          if (!prompt) {
            return isNotification
              ? null
              : {
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32602, message: `Unknown prompt: ${name}` },
                };
          }
          result = await prompt.handler(params?.arguments || {});
          break;
        }

        default: {
          if (isNotification) return null;
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          };
        }
      }

      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32603,
          message: err?.message || "Internal error",
        },
      };
    }
  }

  startStdio(input = process.stdin, output = process.stdout) {
    const rl = readline.createInterface({
      input,
      crlfDelay: Infinity,
    });

    const writeResponse = (msg) => {
      if (msg) {
        output.write(`${JSON.stringify(msg)}\n`);
      }
    };

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        writeResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: `Parse error: ${err.message}` },
        });
        return;
      }

      if (Array.isArray(parsed)) {
        Promise.all(parsed.map((item) => this.handleMessage(item)))
          .then((responses) => {
            const nonNull = responses.filter(Boolean);
            if (nonNull.length > 0) {
              writeResponse(nonNull);
            }
          })
          .catch((err) => {
            process.stderr.write(`[openlms-mcp] batch error: ${err.message}\n`);
          });
      } else {
        this.handleMessage(parsed)
          .then(writeResponse)
          .catch((err) => {
            process.stderr.write(`[openlms-mcp] handler error: ${err.message}\n`);
          });
      }
    });

    return rl;
  }
}
