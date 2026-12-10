import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { FACULTY_CHARTER, facultyInstructions } from "../src/mcp.mjs";
import { buildSandboxPolicy } from "../src/sandbox.mjs";
import { ClaudeProvider, FACULTY_TOOLS } from "../src/providers/claude/claude-provider.mjs";

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-prompt-")));
  const openlmsHome = path.join(root, "OpenLMS");
  const config = { openlmsHome, facultyRoot: path.join(openlmsHome, "faculty"), secretsDir: path.join(openlmsHome, "secrets"), nodeBinary: process.execPath };
  const policy = buildSandboxPolicy({ workspace: path.join(config.facultyRoot, "courses", "7") }, config);
  return { config, policy };
}

/** Run one Claude turn against a fake SDK and return the options it was given. */
async function claudeOptions(config, policy, systemPrompt) {
  const provider = new ClaudeProvider(config);
  let captured = null;
  provider.sdk = {
    query: ({ options }) => {
      captured = options;
      return (async function* () {
        yield { type: "result", subtype: "success", is_error: false, result: "ok", usage: {}, total_cost_usd: 0, duration_ms: 1 };
      })();
    },
  };
  const run = { id: "run_test", cancelRequested: false, emit() {} };
  await provider.runTurn(run, { prompt: "hi", policy, mcpServer: { command: "node", args: [], env: {} }, systemPrompt });
  return captured;
}

test("every faculty prompt opens with the charter, then the role", () => {
  const { policy } = fixture();
  const prompt = facultyInstructions(policy, "Course: LINALG 101", {
    botLabel: "LINALG 101 Professor",
    skillsIndex: "## Playbooks\n- course-design-standard",
    today: new Date(2026, 11, 8),
  });
  assert.ok(prompt.startsWith(FACULTY_CHARTER));
  assert.match(prompt, /You are LINALG 101 Professor/);
  assert.match(prompt, /The course is yours/);
  assert.match(prompt, /Sources inform the teaching; they are not the course/);
  assert.match(prompt, /Today is 2026-12-08\./);
  assert.match(prompt, /course-design-standard/);
  assert.ok(prompt.indexOf("Course: LINALG 101") > prompt.indexOf("course-design-standard"));
  assert.match(facultyInstructions(policy, "", { role: "dean" }), /^# You are faculty[\s\S]*Dean of Faculty/);
});

test("Claude faculty runs replace the coding prompt and keep only teaching tools", async () => {
  const { config, policy } = fixture();
  const systemPrompt = facultyInstructions(policy, "", {});
  const options = await claudeOptions(config, policy, systemPrompt);
  assert.deepEqual(options.systemPrompt, { type: "custom", prompt: systemPrompt, snapshot: false });
  assert.deepEqual(options.tools, FACULTY_TOOLS);
  for (const tool of ["Agent", "Skill", "EnterPlanMode", "EnterWorktree", "CronCreate", "PushNotification"]) {
    assert.ok(!options.tools.includes(tool), `${tool} is not a faculty tool`);
  }
  assert.deepEqual(options.skills, []);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.settings.autoMemoryEnabled, false);
});

test("a run without a faculty prompt keeps Claude Code's own prompt", async () => {
  const { config, policy } = fixture();
  const options = await claudeOptions(config, policy, "");
  assert.deepEqual(options.systemPrompt, { type: "preset", preset: "claude_code" });
  assert.equal(options.tools, undefined);
});
