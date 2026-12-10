import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OpenLMSClient } from "../src/client.mjs";
import { isPrivateAddress, urlViolation } from "../src/net-guard.mjs";
import { withFileLink } from "../src/tools/files.mjs";
import { writeNewFile } from "../src/local-files.mjs";
import { fetchPublic } from "../src/tools/web.mjs";
import { MCPServer } from "../src/server.mjs";
import { registerFacultyCapabilities } from "../src/tools/index.mjs";
import { CREDIT_HOURS } from "../src/helpers.mjs";
import { planPools } from "../src/tools/quizzes.mjs";

function startMockCanvas(routes) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let jsonBody = null;
    if (rawBody && (req.headers["content-type"] || "").includes("application/json")) {
      jsonBody = JSON.parse(rawBody);
    }
    const url = new URL(req.url, "http://127.0.0.1");
    requests.push({
      method: req.method,
      path: url.pathname,
      search: url.search,
      headers: req.headers,
      body: jsonBody,
      rawBody,
    });

    const key = `${req.method} ${url.pathname}`;
    const handler = routes[key];
    if (!handler) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ errors: [{ message: `No mock for ${key}` }] }));
      return;
    }

    const result = typeof handler === "function" ? handler({ url, body: jsonBody, req }) : handler;
    const status = result?.status || 200;
    const headers = { "content-type": "application/json", ...(result?.headers || {}) };
    const payload = result && "data" in result ? result.data : result;
    res.writeHead(status, headers);
    res.end(JSON.stringify(payload));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function createTestServer(baseUrl) {
  const client = new OpenLMSClient({ baseUrl, token: "test-token-123" });
  const server = new MCPServer({ name: "openlms-faculty", version: "0.1.0" });
  registerFacultyCapabilities(server, client);
  return server;
}

test("MCP protocol handshake, tools/list, resources/list, prompts/list", async () => {
  const server = createTestServer("http://127.0.0.1:1");

  const init = await server.handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
  });
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.equal(init.result.serverInfo.name, "openlms-faculty");
  assert.ok(init.result.capabilities.tools);
  assert.ok(init.result.capabilities.resources);
  assert.ok(init.result.capabilities.prompts);

  const notif = await server.handleMessage({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notif, null);

  const toolsResp = await server.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = toolsResp.result.tools.map((t) => t.name);
  assert.ok(names.length >= 50, `Expected >= 50 tools, got ${names.length}`);
  assert.equal(new Set(names).size, names.length, "All tool names must be unique");

  for (const required of [
    "create_course",
    "set_syllabus",
    "create_module",
    "update_module_item",
    "create_page",
    "create_assignment",
    "move_assignment",
    "bulk_update_dates",
    "shift_course_dates",
    "create_quiz",
    "create_quiz_question",
    "grade_submission",
    "get_gradebook",
    "create_rubric",
    "create_announcement",
    "create_calendar_event",
    "upload_file",
  ]) {
    assert.ok(names.includes(required), `Missing expected tool: ${required}`);
  }

  const resResp = await server.handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/list" });
  assert.equal(resResp.result.resources[0].uri, "openlms://overview");

  const promptsResp = await server.handleMessage({ jsonrpc: "2.0", id: 4, method: "prompts/list" });
  assert.ok(promptsResp.result.prompts.some((p) => p.name === "design_course"));
  assert.ok(promptsResp.result.prompts.some((p) => p.name === "grade_pending_submissions"));
});

test("create_course publishes and auto-enrolls local student (distinct from AI Professor)", async () => {
  const mock = await startMockCanvas({
    "POST /api/v1/accounts/1/courses": ({ body }) => ({
      id: 42,
      name: body.course.name,
      course_code: body.course.course_code,
      workflow_state: body.offer ? "available" : "unpublished",
      default_view: body.course.default_view,
    }),
    "GET /api/v1/users/self": { id: 2, name: "AI Professor", email: "professor@openlms.local" },
    "GET /api/v1/accounts/1/users": [
      { id: 1, name: "Kevin", login_id: "student@openlms.local" },
      { id: 2, name: "AI Professor", login_id: "professor@openlms.local" },
    ],
    "POST /api/v1/courses/42/enrollments": ({ body }) => ({
      id: 99,
      course_id: 42,
      user_id: body.enrollment.user_id,
      type: body.enrollment.type,
      enrollment_state: body.enrollment.enrollment_state,
    }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "create_course",
        arguments: { name: "Systems Engineering", course_code: "SYS101" },
      },
    });
    assert.equal(resp.result.isError, false);
    const parsed = JSON.parse(resp.result.content[0].text);
    assert.equal(parsed.course.id, 42);
    assert.equal(parsed.course.workflow_state, "available");
    assert.equal(parsed.learner_enrollment.user_id, 1);
    assert.equal(parsed.learner_enrollment.type, "StudentEnrollment");
    assert.equal(mock.requests[0].headers.authorization, "Bearer test-token-123");
  } finally {
    await mock.close();
  }
});

test("move_assignment moves group, dates, and module item", async () => {
  const mock = await startMockCanvas({
    "PUT /api/v1/courses/10/assignments/7": ({ body }) => ({
      id: 7,
      course_id: 10,
      name: "HW 1",
      assignment_group_id: body.assignment.assignment_group_id,
      position: body.assignment.position,
      due_at: body.assignment.due_at,
    }),
    "GET /api/v1/courses/10/modules": [
      {
        id: 100,
        name: "Week 1",
        items: [{ id: 501, module_id: 100, type: "Assignment", content_id: 7, position: 1 }],
      },
      { id: 200, name: "Week 2", items: [] },
    ],
    "PUT /api/v1/courses/10/modules/100/items/501": ({ body }) => ({
      id: 501,
      module_id: body.module_item.module_id,
      position: body.module_item.position,
    }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "move_assignment",
        arguments: {
          course_id: 10,
          assignment_id: 7,
          assignment_group_id: 5,
          position: 2,
          target_module_id: 200,
          module_position: 1,
          due_at: "2026-12-20T23:59:00Z",
        },
      },
    });
    assert.equal(resp.result.isError, false);
    const parsed = JSON.parse(resp.result.content[0].text);
    assert.equal(parsed.assignment.assignment_group_id, 5);
    assert.equal(parsed.assignment.due_at, "2026-12-20T23:59:00Z");
    assert.equal(parsed.module_item.module_id, 200);
  } finally {
    await mock.close();
  }
});

test("shift_course_dates shifts assignments, modules, and calendar events", async () => {
  const updated = [];
  const mock = await startMockCanvas({
    "GET /api/v1/courses/10/assignments": [
      { id: 1, name: "Lab 1", due_at: "2026-12-10T23:59:00.000Z" },
    ],
    "PUT /api/v1/courses/10/assignments/1": ({ body }) => {
      updated.push(["assignment", body.assignment.due_at]);
      return { id: 1, ...body.assignment };
    },
    "GET /api/v1/courses/10/modules": [
      { id: 2, name: "Week 2", unlock_at: "2026-12-08T09:00:00.000Z" },
    ],
    "PUT /api/v1/courses/10/modules/2": ({ body }) => {
      updated.push(["module", body.module.unlock_at]);
      return { id: 2, ...body.module };
    },
    "GET /api/v1/calendar_events": [
      {
        id: 3,
        title: "Lecture 2",
        start_at: "2026-12-09T14:00:00.000Z",
        end_at: "2026-12-09T15:00:00.000Z",
      },
    ],
    "PUT /api/v1/calendar_events/3": ({ body }) => {
      updated.push(["event", body.calendar_event.start_at]);
      return { id: 3, ...body.calendar_event };
    },
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "shift_course_dates",
        arguments: { course_id: 10, delta_days: 7 },
      },
    });
    assert.equal(resp.result.isError, false);
    assert.deepEqual(updated, [
      ["assignment", "2026-12-17T23:59:00.000Z"],
      ["module", "2026-12-15T09:00:00.000Z"],
      ["event", "2026-12-16T14:00:00.000Z"],
    ]);
  } finally {
    await mock.close();
  }
});

test("create_quiz creates quiz with questions and publishes", async () => {
  const mock = await startMockCanvas({
    "POST /api/v1/courses/10/quizzes": ({ body }) => ({
      id: 55,
      title: body.quiz.title,
      published: body.quiz.published,
    }),
    "POST /api/v1/courses/10/quizzes/55/groups": ({ body }) => ({ quiz_groups: [{ id: 7, ...body.quiz_groups[0] }] }),
    "POST /api/v1/courses/10/quizzes/55/questions": ({ body }) => ({
      id: 88,
      quiz_id: 55,
      quiz_group_id: body.question.quiz_group_id,
      question_text: body.question.question_text,
      points_possible: body.question.points_possible,
    }),
    "PUT /api/v1/courses/10/quizzes/55": ({ body }) => ({
      id: 55,
      title: "Quiz 1",
      published: body.quiz.published,
      question_count: 1,
      points_possible: 5,
    }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "create_quiz",
        arguments: {
          course_id: 10,
          title: "Quiz 1",
          questions: [
            {
              question_text: "<p>2 + 2 = ?</p>",
              question_type: "multiple_choice_question",
              points_possible: 5,
              answers: [
                { answer_text: "4", answer_weight: 100 },
                { answer_text: "5", answer_weight: 0 },
              ],
            },
          ],
        },
      },
    });
    assert.equal(resp.result.isError, false);
    const parsed = JSON.parse(resp.result.content[0].text);
    assert.equal(parsed.quiz.published, true);
    assert.equal(parsed.questions.length, 1);
    assert.equal(parsed.questions[0].points_possible, 5);
    assert.equal(mock.requests[0].body.quiz.shuffle_answers, true);
    assert.deepEqual(mock.requests[1].body.quiz_groups[0], { name: "Questions", pick_count: 1, question_points: 5 });
    assert.equal(mock.requests[2].body.question.quiz_group_id, 7);
  } finally {
    await mock.close();
  }
});

test("planPools: retakes need pools at least twice what they draw", () => {
  const six = [1, 2, 3, 4, 5, 6].map((n) => ({ question_text: `q${n}` }));
  assert.throws(() => planPools({ questions: six, allowed_attempts: -1 }), /allows retakes/);
  assert.throws(() => planPools({ question_pools: [{ name: "U1", pick_count: 4, questions: six }], allowed_attempts: 2 }), /draws 4 of 6/);
  assert.equal(planPools({ question_pools: [{ name: "U1", pick_count: 3, questions: six }], allowed_attempts: -1 })[0].pick_count, 3);
  assert.equal(planPools({ questions: six })[0].pick_count, 6);
});

test("grade_submission sends grade, comment, and rubric_assessment", async () => {
  const mock = await startMockCanvas({
    "GET /api/v1/users/self": { id: 1, name: "Kevin" },
    "PUT /api/v1/courses/10/assignments/7/submissions/1": ({ body }) => ({
      id: 300,
      assignment_id: 7,
      user_id: 1,
      grade: body.submission.posted_grade,
      score: Number(body.submission.posted_grade),
      workflow_state: "graded",
      submission_comments: [{ id: 1, comment: body.comment.text_comment }],
      rubric_assessment: body.rubric_assessment,
    }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: {
        name: "grade_submission",
        arguments: {
          course_id: 10,
          assignment_id: 7,
          grade: 95,
          comment: "Strong analysis of consensus protocols.",
          rubric_assessment: { _1234: { points: 50, comments: "Clear proof" } },
        },
      },
    });
    assert.equal(resp.result.isError, false);
    const parsed = JSON.parse(resp.result.content[0].text);
    assert.equal(parsed.score, 95);
    assert.equal(parsed.submission_comments[0].comment, "Strong analysis of consensus protocols.");
    assert.equal(parsed.rubric_assessment._1234.points, 50);
  } finally {
    await mock.close();
  }
});

test("API errors surface cleanly as MCP tool isError=true", async () => {
  const mock = await startMockCanvas({
    "GET /api/v1/courses/9999": {
      status: 404,
      data: { errors: [{ message: "The specified resource does not exist." }] },
    },
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const resp = await server.handleMessage({
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: { name: "get_course", arguments: { course_id: 9999 } },
    });
    assert.equal(resp.result.isError, true);
    assert.match(resp.result.content[0].text, /404/);
    assert.match(resp.result.content[0].text, /does not exist/);
  } finally {
    await mock.close();
  }
});

test("announcements, discussions, and replies hit discussion_topics endpoints", async () => {
  const mock = await startMockCanvas({
    "POST /api/v1/courses/10/discussion_topics": ({ body }) => ({
      id: body.is_announcement ? 701 : 702,
      title: body.title,
      message: body.message,
      is_announcement: Boolean(body.is_announcement),
      published: body.published,
    }),
    "POST /api/v1/courses/10/discussion_topics/702/entries": ({ body }) => ({
      id: 801,
      message: body.message,
    }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const ann = await server.handleMessage({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: {
        name: "create_announcement",
        arguments: { course_id: 10, title: "Welcome", message: "<p>Hi</p>" },
      },
    });
    assert.equal(ann.result.isError, false);
    assert.equal(JSON.parse(ann.result.content[0].text).is_announcement, true);

    const disc = await server.handleMessage({
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: {
        name: "create_discussion",
        arguments: { course_id: 10, title: "Week 1 Q&A", message: "<p>Ask here</p>" },
      },
    });
    assert.equal(disc.result.isError, false);
    assert.equal(JSON.parse(disc.result.content[0].text).topic.id, 702);

    const reply = await server.handleMessage({
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: {
        name: "reply_to_discussion",
        arguments: { course_id: 10, topic_id: 702, message: "<p>Great question!</p>" },
      },
    });
    assert.equal(reply.result.isError, false);
    assert.equal(JSON.parse(reply.result.content[0].text).id, 801);
  } finally {
    await mock.close();
  }
});

test("document tools inspect, annotate in one batch, update and delete", async () => {
  const received = [];
  const mock = await startMockCanvas({
    "GET /api/v1/users/self": { id: 1, name: "AI Professor" },
    "GET /api/v1/accounts/1/users": [{ id: 2, name: "Student", email: "student@openlms.local" }],
    "GET /api/v1/courses/10/assignments/20/submissions/2": { id: 300, attachments: [{ id: 400, display_name: "solution.pdf" }] },
    "GET /api/v1/files/400/annotations": ({ url }) => {
      received.push(["inspect", url.searchParams]);
      return {
        file: { id: 400, name: "solution.pdf" },
        submission_id: 300,
        viewer_url: "http://127.0.0.1/openlms_docviewer/sessions/tok",
        pages: [{ page: 1, text: "1: Merge Sort runs in O(n log n)." }],
        annotations: [],
      };
    },
    "POST /api/v1/files/400/annotations": ({ body }) => {
      received.push(["create", body]);
      return { created: body.annotations.map((a, i) => ({ id: 900 + i, type: a.type, comment: a.comment })), viewer_url: "v" };
    },
    "PUT /api/v1/files/400/annotations/900": ({ body }) => {
      received.push(["update", body]);
      return { id: 900, comment: body.comment };
    },
    "DELETE /api/v1/files/400/annotations/900": { deleted: true, id: 900 },
  });

  const call = async (server, name, args) => {
    const resp = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(resp.result.isError, false, resp.result.content[0].text);
    return JSON.parse(resp.result.content[0].text);
  };

  try {
    const server = createTestServer(mock.baseUrl);
    const names = (await server.handleMessage({ jsonrpc: "2.0", id: 9, method: "tools/list" })).result.tools.map((t) => t.name);
    assert.deepEqual(names.filter((n) => n.includes("document")), [
      "inspect_document",
      "annotate_document",
      "update_document_annotation",
      "delete_document_annotation",
    ]);

    const doc = await call(server, "inspect_document", { course_id: 10, assignment_id: 20 });
    assert.equal(doc.file_id, 400);
    assert.match(doc.pages[0].text, /Merge Sort/);
    assert.equal(received[0][1].get("submission_id"), "300");
    assert.equal(received[0][1].get("include_text"), "true");

    const saved = await call(server, "annotate_document", {
      course_id: 10,
      assignment_id: 20,
      replace_mine: true,
      annotations: [
        { quote: "O(n log n)", category: "praise", comment: "Tight bound" },
        { type: "point", page: 1, line: 1, comment: "Why?" },
      ],
    });
    assert.equal(saved.saved, 2);
    const [, body] = received[1];
    assert.equal(body.submission_id, 300);
    assert.equal(body.replace_mine, true);
    assert.equal(body.annotations[0].type, "highlight", "type defaults to highlight");
    assert.equal(body.annotations[1].type, "point");

    assert.equal((await call(server, "update_document_annotation", { file_id: 400, annotation_id: 900, comment: "Revised" })).comment, "Revised");
    assert.deepEqual(received[2][1], { comment: "Revised" });
    assert.equal((await call(server, "delete_document_annotation", { file_id: 400, annotation_id: 900 })).deleted, true);
  } finally {
    await mock.close();
  }
});

test("course scope keeps document tools on the assigned course's files", async () => {
  const mock = await startMockCanvas({
    "GET /api/v1/courses/10/files/400": { id: 400 },
    "GET /api/v1/files/400/annotations": { file: { id: 400 }, annotations: [] },
  });

  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "test-token-123" });
    const server = new MCPServer({ name: "openlms-faculty", version: "0.1.0", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const call = (args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect_document", arguments: { course_id: 10, ...args } } });

    assert.equal((await call({ file_id: 400 })).result.isError, false);
    assert.equal((await call({ file_id: 999 })).result.isError, true, "file outside the course");
    assert.equal((await call({ file_id: 400, submission_id: 5 })).result.isError, true, "raw submission scope");
    assert.ok(!mock.requests.some(({ path }) => path === "/api/v1/files/999/annotations"));
  } finally {
    await mock.close();
  }
});

test("a course professor sets its course's credit hours with update_course", async () => {
  const mock = await startMockCanvas({
    "PUT /api/v1/courses/10/settings": { credit_hours: 3.5 },
    "GET /api/v1/courses/10": { id: 10, name: "Linear Algebra", credit_hours: 3.5 },
  });

  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "test-token-123" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const call = (args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "update_course", arguments: args } });

    const res = await call({ course_id: 10, credit_hours: 3.5 });
    assert.equal(res.result.isError, false);
    assert.equal(JSON.parse(res.result.content[0].text).credit_hours, 3.5);
    assert.deepEqual(mock.requests[0].body, { credit_hours: 3.5 });
    assert.ok(!mock.requests.some((r) => r.method === "PUT" && r.path === "/api/v1/courses/10"), "no empty course update");

    assert.equal((await call({ course_id: 99, credit_hours: 3 })).result.isError, true, "other course");

    const before = mock.requests.length;
    for (const credit_hours of [-1, 0.1, 0.75, 1.25, 1.75, 12.5, "3"]) {
      const bad = await call({ course_id: 10, credit_hours });
      assert.equal(bad.result.isError, true, `credit_hours ${credit_hours}`);
      assert.match(bad.result.content[0].text, /0, 0\.25, or 0\.5 to 12/);
    }
    assert.equal(mock.requests.length, before, "invalid credits never reach Canvas");
  } finally {
    await mock.close();
  }
});

test("course scope limits MCP discovery and calls before contacting Canvas", async () => {
  const mock = await startMockCanvas({
    "GET /api/v1/courses/10/modules": { data: [{ id: 1, name: "Week 1" }] },
    "GET /api/v1/calendar_events": { data: [] },
    "GET /api/v1/courses/10/assignments/24": { data: { id: 24 } },
    "POST /api/v1/courses/10/rubrics": { data: { rubric: { id: 20 } } },
  });

  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "test-token-123" });
    const server = new MCPServer({ name: "openlms-faculty", version: "0.1.0", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const request = (method, params) => server.handleMessage({ jsonrpc: "2.0", id: 1, method, params });
    const call = (name, args = {}) => request("tools/call", { name, arguments: args });
    const tools = (await request("tools/list")).result.tools;
    assert.ok(tools.some((tool) => tool.name === "list_modules"));
    assert.equal(tools.find((tool) => tool.name === "upload_file").inputSchema.properties.file_path, undefined);

    assert.equal((await call("list_modules", { course_id: 10 })).result.isError, false);
    assert.equal((await call("list_calendar_events")).result.isError, false);
    assert.deepEqual(new URLSearchParams(mock.requests[1].search).getAll("context_codes[]"), ["course_10"]);

    assert.equal((await call("list_modules", { course_id: 99 })).result.isError, true);
    assert.equal((await call("list_calendar_events", { course_ids: [99] })).result.isError, true);
    assert.equal((await call("get_quiz", { course_id: 10, quiz_id: "invalid/id" })).result.isError, true);
    assert.equal((await call("upload_file", { course_id: 10, file_path: "/tmp/sample.pdf" })).result.isError, true);
    for (const name of ["create_course", "get_lms_status", "list_courses", "delete_calendar_event", "enroll_user"]) {
      assert.ok(!tools.some((tool) => tool.name === name));
      assert.equal((await call(name, { course_id: 10 })).result.isError, true);
    }

    assert.deepEqual((await request("resources/list")).result.resources, []);
    assert.deepEqual((await request("prompts/list")).result.prompts, []);
    assert.ok((await request("resources/read", { uri: "openlms://overview" })).error);
    assert.ok((await request("prompts/get", { name: "design_course" })).error);
    assert.throws(() => new MCPServer({ scopedCourseId: "" }), /positive Canvas course ID/);
    assert.equal(mock.requests.length, 2);

    const rubric = { course_id: 10, title: "Homework rubric", criteria: [{ description: "Reasoning", points: 5 }] };
    assert.equal((await call("create_rubric", { ...rubric, assignment_id: 99 })).result.isError, true);
    assert.equal((await call("create_rubric", { ...rubric, assignment_id: 24 })).result.isError, false);
    assert.deepEqual(mock.requests.slice(2).map(({ method, path }) => `${method} ${path}`), [
      "GET /api/v1/courses/10/assignments/99",
      "GET /api/v1/courses/10/assignments/24",
      "POST /api/v1/courses/10/rubrics",
    ]);
  } finally {
    await mock.close();
  }
});

test("office hours tools post widgets and plan updates to the Dean's API", async () => {
  const mock = await startMockCanvas({
    "POST /api/v1/openlms/office_hours/widgets": ({ body }) => ({ widget: { id: "w_1", ...body.widget } }),
    "PUT /api/v1/openlms/office_hours/plan": ({ body }) => ({ plan: body.plan }),
    "POST /api/v1/openlms/office_hours/widgets/close": ({ body }) => ({ closed: body.ids }),
  });

  try {
    const server = createTestServer(mock.baseUrl);
    const names = server.listTools().map((t) => t.name);
    for (const name of ["office_hours_ask", "office_hours_close", "office_hours_update_plan"]) {
      assert.ok(names.includes(name), `${name} is registered`);
    }

    const ask = await server.handleMessage({
      jsonrpc: "2.0",
      id: 40,
      method: "tools/call",
      params: {
        name: "office_hours_ask",
        arguments: { kind: "choice", options: [{ label: "Pass an exam" }, { label: "Deep understanding" }] },
      },
    });
    assert.equal(ask.result.isError, false);

    const plan = await server.handleMessage({
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: {
        name: "office_hours_update_plan",
        arguments: { goal: { text: "Teach me maths", breadth: "broad" } },
      },
    });
    assert.equal(plan.result.isError, false);

    const close = await server.handleMessage({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: { name: "office_hours_close", arguments: { ids: ["w_1"] } },
    });
    assert.equal(close.result.isError, false);

    const [widgetReq, planReq, closeReq] = mock.requests;
    assert.deepEqual(closeReq.body, { ids: ["w_1"], lane: null });
    assert.equal(widgetReq.body.widget.kind, "choice");
    assert.equal(widgetReq.body.widget.options.length, 2);
    assert.equal(widgetReq.headers.authorization, "Bearer test-token-123");
    assert.deepEqual(planReq.body.plan.goal, { text: "Teach me maths", breadth: "broad" });
  } finally {
    await mock.close();
  }
});

test("role-based MCP filtering isolates dean, course, and consult tool surfaces", async () => {
  const client = new OpenLMSClient({ baseUrl: "http://127.0.0.1:1", token: "tok" });

  const deanServer = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
  registerFacultyCapabilities(deanServer, client);
  const deanTools = deanServer.listTools().map((t) => t.name);
  assert.ok(deanTools.includes("office_hours_ask"));
  assert.ok(deanTools.includes("office_hours_update_plan"));
  assert.ok(deanTools.includes("faculty_roster"));
  assert.ok(deanTools.includes("faculty_open_course"));
  assert.ok(deanTools.includes("faculty_close_course"));
  assert.equal(deanTools.includes("faculty_complete_course"), false);
  assert.ok(deanTools.includes("faculty_rename_course"));
  assert.ok(deanTools.includes("faculty_coordinate"));
  assert.ok(deanTools.includes("list_courses"));
  assert.equal(deanTools.includes("create_course"), false);
  assert.equal(deanTools.includes("delete_course"), false);
  assert.equal(deanTools.includes("create_module"), false);
  assert.equal(deanTools.includes("faculty_course_update"), false);
  assert.equal(deanTools.includes("list_quiz_questions"), false);

  const courseServer = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "42" });
  registerFacultyCapabilities(courseServer, client);
  const courseToolList = courseServer.listTools();
  const courseTools = courseToolList.map((t) => t.name);
  assert.ok(courseTools.includes("create_module"));
  assert.ok(courseTools.includes("faculty_roster"));
  assert.ok(courseTools.includes("faculty_coordinate"));
  assert.ok(courseTools.includes("faculty_course_update"));
  assert.equal(courseTools.includes("office_hours_ask"), false);
  assert.equal(courseTools.includes("faculty_open_course"), false);
  assert.equal(courseTools.includes("faculty_close_course"), false);
  assert.ok(courseTools.includes("faculty_complete_course"));
  assert.ok(courseTools.includes("faculty_rename_course"));
  assert.ok(courseTools.includes("faculty_ask_dean"));
  assert.equal(courseTools.includes("delete_course"), false);
  assert.equal(courseTools.includes("create_course"), false);
  const coordTool = courseToolList.find((t) => t.name === "faculty_coordinate");
  assert.deepEqual(coordTool.inputSchema.properties.mode.enum, ["consult"]);
  assert.equal("answers" in coordTool.inputSchema.properties, false);
  assert.equal(deanTools.includes("faculty_ask_dean"), false);
  assert.ok(deanServer.listTools().find((t) => t.name === "faculty_coordinate").inputSchema.properties.answers);

  const consultServer = new MCPServer({ name: "openlms", version: "0.1.0", role: "consult", scopedCourseId: "42" });
  registerFacultyCapabilities(consultServer, client);
  const consultTools = consultServer.listTools().map((t) => t.name);
  assert.ok(consultTools.includes("faculty_roster"));
  assert.ok(consultTools.includes("get_course"));
  assert.equal(consultTools.includes("faculty_coordinate"), false);
  assert.equal(consultTools.includes("faculty_course_update"), false);
  assert.equal(consultTools.includes("create_module"), false);
  assert.equal(consultTools.includes("office_hours_ask"), false);

  const denied = await deanServer.handleMessage({
    jsonrpc: "2.0",
    id: 99,
    method: "tools/call",
    params: { name: "create_course", arguments: { name: "Bypass" } },
  });
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /unavailable for role/);
});

test("credit_hours allows 0, 0.25, and 0.5 to 12 in halves", () => {
  assert.deepEqual(CREDIT_HOURS.slice(0, 5), [0, 0.25, 0.5, 1, 1.5]);
  assert.equal(CREDIT_HOURS.at(-1), 12);
  assert.equal(CREDIT_HOURS.length, 26);
  assert.ok(![0.75, 1.25, 1.75].some((v) => CREDIT_HOURS.includes(v)));
});

test("faculty_open_course refuses invalid credit_hours before creating a course", async () => {
  const mockCanvas = await startMockCanvas({});
  try {
    const client = new OpenLMSClient({ baseUrl: mockCanvas.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
    registerFacultyCapabilities(server, client);
    const res = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "faculty_open_course", arguments: { code: "MATH 1", title: "Refresher", department: "Mathematics", credit_hours: 0.75 } },
    });
    assert.equal(res.result.isError, true);
    assert.equal(mockCanvas.requests.length, 0);
  } finally {
    await mockCanvas.close();
  }
});

test("faculty_open_course creates Canvas course, enrolls learner, and provisions faculty workspace", async () => {
  const mockCanvas = await startMockCanvas({
    "POST /api/v1/accounts/1/courses": { id: 88, name: "MATH 201: Linear Algebra", course_code: "MATH 201", workflow_state: "available" },
    "GET /api/v1/users/self": { id: 1, name: "AI Professor" },
    "GET /api/v1/accounts/1/users": [{ id: 2, name: "Student", login_id: "student@openlms.local" }],
    "POST /api/v1/courses/88/enrollments": { id: 501, user_id: 2, type: "StudentEnrollment", enrollment_state: "active" },
    "PUT /api/v1/courses/88/settings": { credit_hours: 4 },
  });
  const mockRuntime = await startMockCanvas({
    "POST /faculty/courses": {
      status: 201,
      data: { course_id: 88, bot: "course-88", code: "MATH 201", title: "Linear Algebra", department: { slug: "mathematics", name: "Mathematics" } },
    },
  });

  const prevUrl = process.env.OPENLMS_AGENTS_URL;
  const prevToken = process.env.OPENLMS_RUN_TOKEN;
  process.env.OPENLMS_AGENTS_URL = mockRuntime.baseUrl;
  process.env.OPENLMS_RUN_TOKEN = "rt_test_dean_token";

  try {
    const client = new OpenLMSClient({ baseUrl: mockCanvas.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
    registerFacultyCapabilities(server, client);

    const res = await server.handleMessage({
      jsonrpc: "2.0",
      id: 100,
      method: "tools/call",
      params: {
        name: "faculty_open_course",
        arguments: { code: "MATH 201", title: "Linear Algebra", department: "Mathematics", syllabus_hours: 45, credit_hours: 4 },
      },
    });
    assert.equal(res.result.isError, false);
    const body = JSON.parse(res.result.content[0].text);
    assert.equal(body.course_id, 88);
    assert.equal(body.bot, "course-88");
    assert.equal(mockRuntime.requests[0].headers.authorization, "Bearer rt_test_dean_token");
    assert.equal(mockRuntime.requests[0].body.course_id, 88);
    assert.equal(mockRuntime.requests[0].body.department, "Mathematics");
    const settings = mockCanvas.requests.find((r) => r.method === "PUT" && r.path === "/api/v1/courses/88/settings");
    assert.equal(settings.body.credit_hours, 4);
  } finally {
    if (prevUrl === undefined) delete process.env.OPENLMS_AGENTS_URL;
    else process.env.OPENLMS_AGENTS_URL = prevUrl;
    if (prevToken === undefined) delete process.env.OPENLMS_RUN_TOKEN;
    else process.env.OPENLMS_RUN_TOKEN = prevToken;
    await mockCanvas.close();
    await mockRuntime.close();
  }
});

test("faculty_close_course refuses without the learner's reason and leaves Canvas alone", async () => {
  const mockCanvas = await startMockCanvas({});
  try {
    const client = new OpenLMSClient({ baseUrl: mockCanvas.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
    registerFacultyCapabilities(server, client);
    for (const args of [{ course_id: 88, outcome: "dropped" }, { course_id: 88, outcome: "dropped", reason: "drop it" }]) {
      const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "faculty_close_course", arguments: args } });
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, /Ask them why/);
    }
    assert.equal(mockCanvas.requests.length, 0);
  } finally {
    await mockCanvas.close();
  }
});

for (const [outcome, event] of [["dropped", "delete"], ["completed", "conclude"]]) {
  test(`faculty_close_course ${outcome}: ${event}s the Canvas course, then retires its professor`, async () => {
    const mockCanvas = await startMockCanvas({ "DELETE /api/v1/courses/88": { [event]: true } });
    const mockRuntime = await startMockCanvas({
      "POST /faculty/courses/88/close": { course_id: 88, bot: "course-88", closed_as: outcome },
    });
    const prevUrl = process.env.OPENLMS_AGENTS_URL;
    const prevToken = process.env.OPENLMS_RUN_TOKEN;
    process.env.OPENLMS_AGENTS_URL = mockRuntime.baseUrl;
    process.env.OPENLMS_RUN_TOKEN = "rt_test_dean_token";
    try {
      const client = new OpenLMSClient({ baseUrl: mockCanvas.baseUrl, token: "prof-token" });
      const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
      registerFacultyCapabilities(server, client);
      const res = await server.handleMessage({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "faculty_close_course", arguments: { course_id: 88, outcome, reason: "I don't want to do this course anymore" } },
      });
      assert.equal(res.result.isError, false);
      assert.equal(mockCanvas.requests[0].method, "DELETE");
      assert.match(mockCanvas.requests[0].search + mockCanvas.requests[0].rawBody, new RegExp(`event=${event}|"event":"${event}"`));
      assert.deepEqual(mockRuntime.requests[0].body, { outcome, reason: "I don't want to do this course anymore" });
    } finally {
      if (prevUrl === undefined) delete process.env.OPENLMS_AGENTS_URL;
      else process.env.OPENLMS_AGENTS_URL = prevUrl;
      if (prevToken === undefined) delete process.env.OPENLMS_RUN_TOKEN;
      else process.env.OPENLMS_RUN_TOKEN = prevToken;
      await mockCanvas.close();
      await mockRuntime.close();
    }
  });
}

// A small course: one module with a page and an assignment, a quiz, and a file.
const COURSE_10 = {
  "GET /api/v1/courses/10/modules": [
    { id: 5, name: "Unit 1", published: true, items: [{ id: 51, title: "Session 1", type: "Page", published: true }, { id: 52, title: "Problem Set 1", type: "Assignment", published: true }] },
  ],
  "GET /api/v1/courses/10/assignments": [{ id: 7, name: "Problem Set 1", due_at: "2026-12-12T22:00:00Z", published: true }],
  "GET /api/v1/courses/10/quizzes": [{ id: 3, title: "Unit 1 check", published: true }],
  "GET /api/v1/courses/10/pages": [{ url: "session-1", title: "Session 1", published: true }],
  "GET /api/v1/courses/10/files": [{ id: 9, display_name: "map.png", "content-type": "image/png" }],
  "GET /api/v1/courses/10/discussion_topics": [],
};

test("set_course_home publishes a designed front page as the course home, and reports what Canvas dropped and links that lead nowhere", async () => {
  const mock = await startMockCanvas({
    ...COURSE_10,
    // Like Canvas's sanitizer: drops behavior and <svg>.
    "PUT /api/v1/courses/10/front_page": ({ body }) => ({
      url: "home",
      title: body.wiki_page.title,
      body: body.wiki_page.body.replace(/behavior:[^;"}]*;?/g, "").replace(/<svg[\s\S]*?<\/svg>/g, ""),
      front_page: true,
      published: true,
    }),
    "PUT /api/v1/courses/10": ({ body }) => ({ id: 10, default_view: body.course.default_view }),
  });
  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const call = (args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_course_home", arguments: args } });
    const puts = () => mock.requests.filter((r) => r.method === "PUT");

    const html = '<a href="/courses/10/modules/items/51">S1</a><a href="/courses/10/assignments/7">PS 1</a><img src="/courses/10/files/9/preview"><a href="/courses/10/syllabus">x</a>';
    const res = await call({ course_id: 10, html });
    assert.equal(res.result.isError, false);
    const out = JSON.parse(res.result.content[0].text);
    assert.deepEqual([out.page.url, out.page.title, out.page.body, out.default_view], ["home", "Home", undefined, "wiki"]);
    assert.deepEqual(puts()[0].body, { wiki_page: { title: "Home", body: `<div id="course-home" data-openlms-live>${html}</div>`, published: true, editing_roles: "teachers" } });
    assert.deepEqual(puts()[1].body, { course: { default_view: "wiki" } });
    assert.equal(out.dropped_by_canvas, undefined, "nothing dropped, nothing reported");
    assert.deepEqual(out.broken_links, [{ link: "/courses/10/syllabus", reason: "no such item in this course" }]);

    const styled = await call({
      course_id: 10,
      html: '<p class="week">Week 1</p><a href="/courses/11/assignments/1">other</a>',
      css: "body{font-family:Inter} .week, a:hover{font-weight:600;behavior:url(x.htc)} @media (max-width:700px){.week{padding:0}}",
    });
    assert.equal(styled.result.isError, false);
    assert.equal(
      puts()[2].body.wiki_page.body,
      '<style>#course-home{font-family:Inter}#course-home .week,#course-home a:hover{font-weight:600;behavior:url(x.htc)}@media (max-width:700px){#course-home .week{padding:0}}</style>' +
        '<div id="course-home" data-openlms-live><p class="week">Week 1</p><a href="/courses/11/assignments/1">other</a></div>',
      "every rule is scoped to the page",
    );
    const report = JSON.parse(styled.result.content[0].text);
    assert.deepEqual(report.dropped_by_canvas, { css_properties: ["behavior"], elements: [] });
    assert.deepEqual(report.broken_links, [{ link: "/courses/11/assignments/1", reason: "points at another course" }]);
    for (const css of ["@import url(x.css);", "<style>p{}</style>", "p{color:red"]) {
      assert.equal((await call({ course_id: 10, html, css })).result.isError, true, css);
    }

    const before = puts().length;
    for (const bad of ["<style>.a{}</style><p>x</p>", '<svg viewBox="0 0 1 1"></svg>', "<script>1</script>", '<a href="#" onclick="x()">go</a>']) {
      const refused = await call({ course_id: 10, html: bad });
      assert.equal(refused.result.isError, true, bad);
      assert.match(refused.result.content[0].text, /Canvas strips this markup/);
    }
    assert.equal(puts().length, before, "refused pages never reach Canvas");
    assert.equal((await call({ course_id: 99, html })).result.isError, true, "only its own course");

    const dean = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
    registerFacultyCapabilities(dean, client);
    const deanTools = (await dean.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools.map((t) => t.name);
    assert.ok(!deanTools.includes("set_course_home"), "the Dean does not design course pages");
    assert.ok(!deanTools.includes("render_diagram"), "nor draws course diagrams");
  } finally {
    await mock.close();
  }
});

test("create_page with css scopes the sheet to the page and marks it live", async () => {
  const mock = await startMockCanvas({
    ...COURSE_10,
    "POST /api/v1/courses/10/pages": ({ body }) => ({ url: "week-1", title: body.wiki_page.title, body: body.wiki_page.body }),
  });
  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const res = await server.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "create_page", arguments: { course_id: 10, title: "Week 1", body: "<h2>Week 1</h2>", css: "h2{font-weight:600}" } },
    });
    assert.equal(res.result.isError, false);
    const sent = mock.requests.find((r) => r.method === "POST").body.wiki_page.body;
    assert.equal(sent, '<style>.openlms-page h2{font-weight:600}</style><div class="openlms-page" data-openlms-live><h2>Week 1</h2></div>');
  } finally {
    await mock.close();
  }
});

test("course_links lists every item the learner can open, with relative URLs", async () => {
  const mock = await startMockCanvas(COURSE_10);
  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "course_links", arguments: { course_id: 10 } } });
    const links = JSON.parse(res.result.content[0].text);
    assert.equal(links.course.syllabus, "/courses/10/assignments/syllabus");
    assert.deepEqual(links.modules[0].items.map((i) => i.url), ["/courses/10/modules/items/51", "/courses/10/modules/items/52"]);
    assert.equal(links.assignments[0].url, "/courses/10/assignments/7");
    assert.equal(links.pages[0].url, "/courses/10/pages/session-1");
    assert.deepEqual(links.files[0], { name: "map.png", url: "/courses/10/files/9", image_src: "/courses/10/files/9/preview" });
  } finally {
    await mock.close();
  }
});

test("search_course_text finds a term in everything the learner reads", async () => {
  const mock = await startMockCanvas({
    ...COURSE_10,
    "GET /api/v1/courses/10": { id: 10, name: "MIT 1.050: Mechanics", course_code: "MIT 1.050", syllabus_body: "<p>As taught at <b>MIT</b> in 2007.</p>" },
    "GET /api/v1/courses/10/pages/session-1": { url: "session-1", title: "Session 1", body: "<p>Submit it by Friday; 11.050 is not a match.</p>" },
    "GET /api/v1/calendar_events": [{ id: 4, title: "1.050 Day 1", description: "" }],
  });
  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const res = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_course_text", arguments: { course_id: 10, terms: ["mit", "1.050"] } } });
    const { hits } = JSON.parse(res.result.content[0].text);
    assert.deepEqual(hits.map((h) => [h.term, h.where]), [
      ["mit", "course name"],
      ["1.050", "course name"],
      ["mit", "syllabus"],
      ["1.050", 'calendar event "1.050 Day 1"'],
    ]);
    assert.equal(hits[2].snippet, "As taught at MIT in 2007.");
  } finally {
    await mock.close();
  }
});

test("preview_page returns the learner's view of a course page as an image, and stays inside the course", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openlms-snap-"));
  // Stands in for openlms-snapshot: writes a 1x1 PNG and reports its size.
  const fake = path.join(dir, "snap");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  fs.writeFileSync(
    fake,
    `#!${process.execPath}\nconst a = process.argv.slice(2); const out = a[a.indexOf("--out") + 1];\n` +
      `require("fs").writeFileSync(out, Buffer.from("${png}", "base64"));\n` +
      `console.log(JSON.stringify({ ok: true, width: 600, height: 900 }));\n`,
    { mode: 0o755 },
  );
  const prev = process.env.OPENLMS_SNAPSHOT;
  process.env.OPENLMS_SNAPSHOT = fake;
  try {
    const client = new OpenLMSClient({ baseUrl: "http://127.0.0.1:1", token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "10" });
    registerFacultyCapabilities(server, client);
    const call = (args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "preview_page", arguments: args } });
    const res = await call({ course_id: 10, path: "/courses/10/pages/week-1", width: 1280 });
    assert.equal(res.result.isError, false);
    const [text, image] = res.result.content;
    assert.deepEqual(JSON.parse(text.text), { path: "/courses/10/pages/week-1", window_width: 1280, captured_width: 600, captured_height: 900 });
    assert.deepEqual([image.type, image.mimeType, image.data], ["image", "image/png", png]);
    assert.equal((await call({ course_id: 10, path: "/courses/11" })).result.isError, true, "another course");
    assert.equal((await call({ course_id: 10, path: "/accounts/1" })).result.isError, true, "outside courses");
  } finally {
    if (prev === undefined) delete process.env.OPENLMS_SNAPSHOT;
    else process.env.OPENLMS_SNAPSHOT = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("faculty_rename_course renames the professor's record, then its Canvas course, for the Dean or the course's own professor", async () => {
  const mockCanvas = await startMockCanvas({ "PUT /api/v1/courses/88": { id: 88, name: "MIT 1.050: Engineering Mechanics I", course_code: "MIT 1.050" } });
  const mockRuntime = await startMockCanvas({
    "PATCH /faculty/courses/88": { course_id: 88, bot: "course-88", code: "MIT 1.050", title: "Engineering Mechanics I" },
  });
  const prevUrl = process.env.OPENLMS_AGENTS_URL;
  const prevToken = process.env.OPENLMS_RUN_TOKEN;
  process.env.OPENLMS_AGENTS_URL = mockRuntime.baseUrl;
  process.env.OPENLMS_RUN_TOKEN = "rt_test_course_token";
  try {
    const client = new OpenLMSClient({ baseUrl: mockCanvas.baseUrl, token: "prof-token" });
    const server = new MCPServer({ name: "openlms", version: "0.1.0", role: "course", scopedCourseId: "88" });
    registerFacultyCapabilities(server, client);
    const call = (args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "faculty_rename_course", arguments: args } });

    assert.equal((await call({})).result.isError, true);
    assert.equal(mockRuntime.requests.length, 0);

    const res = await call({ code: "MIT 1.050" });
    assert.equal(res.result.isError, false);
    assert.equal(mockRuntime.requests[0].path, "/faculty/courses/88");
    assert.deepEqual(mockRuntime.requests[0].body, { code: "MIT 1.050" });
    assert.deepEqual(mockCanvas.requests[0].body, { course: { name: "MIT 1.050: Engineering Mechanics I", course_code: "MIT 1.050" } });

    assert.equal((await call({ course_id: 99, code: "X 1" })).result.isError, true, "a professor renames only its own course");
    assert.equal(mockRuntime.requests.length, 1);

    const dean = new MCPServer({ name: "openlms", version: "0.1.0", role: "dean" });
    registerFacultyCapabilities(dean, client);
    const deanCall = (args) => dean.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "faculty_rename_course", arguments: args } });
    assert.equal((await deanCall({ code: "MIT 1.050" })).result.isError, true, "the Dean must name the course");
    assert.equal((await deanCall({ course_id: 88, code: "MIT 1.050" })).result.isError, false);
    assert.equal(mockRuntime.requests[1].path, "/faculty/courses/88");
    assert.equal(mockCanvas.requests[1].path, "/api/v1/courses/88");
  } finally {
    if (prevUrl === undefined) delete process.env.OPENLMS_AGENTS_URL;
    else process.env.OPENLMS_AGENTS_URL = prevUrl;
    if (prevToken === undefined) delete process.env.OPENLMS_RUN_TOKEN;
    else process.env.OPENLMS_RUN_TOKEN = prevToken;
    await mockCanvas.close();
    await mockRuntime.close();
  }
});

test("faculty_complete_course checks the learner's progress before concluding the course", async () => {
  const state = { modules: [{ name: "Week 1", state: "completed" }, { name: "Week 2", state: "started" }], ungraded: [{ id: 9 }] };
  const mockCanvas = await startMockCanvas({
    ...LEARNER_ROUTES,
    "GET /api/v1/courses/10/modules": () => ({ data: state.modules }),
    "GET /api/v1/courses/10/students/submissions": () => ({ data: state.ungraded }),
    "DELETE /api/v1/courses/10": { conclude: true },
  });
  const mockRuntime = await startMockCanvas({ "POST /faculty/courses/10/close": { closed_as: "completed" } });
  const prev = { url: process.env.OPENLMS_AGENTS_URL, token: process.env.OPENLMS_RUN_TOKEN };
  Object.assign(process.env, { OPENLMS_AGENTS_URL: mockRuntime.baseUrl, OPENLMS_RUN_TOKEN: "rt_test_course_token" });
  try {
    const call = scopedServer(mockCanvas.baseUrl);
    const early = await call("faculty_complete_course", { evidence: "Passed the final exam" });
    assert.match(early.result.content[0].text, /Not ready: unfinished modules: Week 2\. 1 submission\(s\) to grade\./);
    assert.equal(mockCanvas.requests.some((r) => r.method === "DELETE"), false);

    state.modules[1].state = "completed";
    state.ungraded = [];
    assert.equal((await call("faculty_complete_course", { evidence: "Passed the final exam" })).result.isError, false);
    const del = mockCanvas.requests.find((r) => r.method === "DELETE");
    assert.match(del.search + del.rawBody, /event=conclude|"event":"conclude"/);
    assert.deepEqual(mockRuntime.requests[0].body, { outcome: "completed", reason: "Passed the final exam" });
  } finally {
    for (const [key, value] of [["OPENLMS_AGENTS_URL", prev.url], ["OPENLMS_RUN_TOKEN", prev.token]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await mockCanvas.close();
    await mockRuntime.close();
  }
});

function scopedServer(baseUrl, { guarded = true } = {}) {
  const client = new OpenLMSClient({ baseUrl, token: "test-token-123" });
  const server = new MCPServer({ name: "openlms-faculty", version: "0.1.0", scopedCourseId: "10", role: "course", guarded });
  registerFacultyCapabilities(server, client);
  return (name, args) => server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
}

const LEARNER_ROUTES = {
  "GET /api/v1/users/self": { id: 1, name: "AI Professor" },
  "GET /api/v1/accounts/1/users": { data: [{ id: 1 }, { id: 2, login_id: "student@openlms.local" }] },
};

test("upload_file republishes in place: one module item, one assignment link, visibility applied", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-publish-")));
  const file = path.join(dir, "ps1.pdf");
  fs.writeFileSync(file, "%PDF-1.5 problem set");
  const digest = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const mock = await startMockCanvas({
    "POST /api/v1/courses/10/files": { upload_url: "/upload", upload_params: { key: "k" } },
    "POST /upload": { id: 300, display_name: "ps1.pdf" },
    "PUT /api/v1/files/300": ({ body }) => ({ id: 300, display_name: "ps1.pdf", ...body }),
    "GET /api/v1/courses/10/modules/5/items": { data: [{ id: 77, type: "File", content_id: 300 }] },
    "GET /api/v1/courses/10/assignments/24": {
      id: 24,
      description: '<p>Intro</p>\n<p data-openlms-file="ps1.pdf"><a href="/courses/10/files/299?wrap=1">ps1.pdf</a></p>',
    },
    "PUT /api/v1/courses/10/assignments/24": ({ body }) => ({ id: 24, ...body.assignment }),
  });
  try {
    const call = scopedServer(mock.baseUrl);
    const out = await call("upload_file", {
      course_id: 10, file_path: file, file_sha256: digest, module_id: 5, hidden: true, attach_to: { assignment_id: 24 },
    });
    assert.equal(out.result.isError, false, out.result.content[0].text);
    const result = JSON.parse(out.result.content[0].text);
    assert.equal(result.module_item_id, 77);
    assert.equal(result.file.hidden, true);
    assert.equal(mock.requests[0].body.content_type, "application/pdf");
    assert.equal(mock.requests[0].body.on_duplicate, "overwrite");
    assert.ok(!mock.requests.some((r) => r.method === "POST" && r.path.endsWith("/items")), "no duplicate module item");
    const description = mock.requests.find((r) => r.method === "PUT" && r.path.endsWith("/assignments/24")).body.assignment.description;
    assert.equal(description.match(/data-openlms-file=/g).length, 1);
    assert.match(description, /files\/300\?wrap=1/);
    assert.doesNotMatch(description, /files\/299/);
    assert.match(description, /^<p>Intro<\/p>/);

    fs.writeFileSync(file, "swapped after the guard checked it");
    const swapped = await call("upload_file", { course_id: 10, file_path: file, file_sha256: digest });
    assert.equal(swapped.result.isError, true);
    assert.match(swapped.result.content[0].text, /changed after it was checked/);
  } finally {
    await mock.close();
  }
});

test("solution files are released only after the learner's submission is graded", async () => {
  const mock = await startMockCanvas({
    ...LEARNER_ROUTES,
    "GET /api/v1/courses/10/assignments/3/submissions/2": { id: 50, workflow_state: "submitted" },
  });
  try {
    const call = scopedServer(mock.baseUrl);
    const out = await call("upload_file", { course_id: 10, filename: "key.txt", content: "answers", release_after_assignment_id: 3 });
    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /stay private until/);
    const nonString = await call("upload_file", { course_id: 10, filename: "a.txt", content: [104, 105] });
    assert.match(nonString.result.content[0].text, /content must be a string/);
    assert.ok(!mock.requests.some((r) => r.path === "/api/v1/courses/10/files"), "nothing uploaded");
  } finally {
    await mock.close();
  }
});

test("update_file and delete_file only touch the assigned course's files", async () => {
  const mock = await startMockCanvas({
    "GET /api/v1/courses/10/files/400": { id: 400 },
    "PUT /api/v1/files/400": ({ body }) => ({ id: 400, display_name: "a.pdf", ...body }),
    "DELETE /api/v1/files/400": {},
  });
  try {
    const call = scopedServer(mock.baseUrl);
    assert.equal((await call("update_file", { course_id: 10, file_id: 999, hidden: true })).result.isError, true);
    assert.equal((await call("delete_file", { course_id: 10, file_id: 999 })).result.isError, true);
    assert.ok(!mock.requests.some((r) => r.method !== "GET"), "nothing changed outside the course");

    const updated = await call("update_file", { course_id: 10, file_id: 400, unlock_at: "2027-01-04T09:00:00Z" });
    assert.equal(JSON.parse(updated.result.content[0].text).file.unlock_at, "2027-01-04T09:00:00Z");
    assert.equal((await call("delete_file", { course_id: 10, file_id: 400 })).result.isError, false);
  } finally {
    await mock.close();
  }
});

test("download_file saves a submission into the guard-pinned folder without overwriting", async () => {
  const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-inbox-"))), "inbox");
  const mock = await startMockCanvas({
    ...LEARNER_ROUTES,
    "GET /api/v1/courses/10/assignments/3/submissions/2": () => ({
      attachments: [{ id: 9, display_name: "../hw1.py", "content-type": "text/x-python", url: `${mock.baseUrl}/files/9/download?verifier=v` }],
    }),
    "GET /files/9/download": { data: "print('hi')" },
  });
  try {
    const call = scopedServer(mock.baseUrl);
    const first = JSON.parse((await call("download_file", { course_id: 10, assignment_id: 3, dest_dir: dir })).result.content[0].text);
    const second = JSON.parse((await call("download_file", { course_id: 10, assignment_id: 3, dest_dir: dir })).result.content[0].text);
    assert.equal(first.path, path.join(dir, "hw1.py"));
    assert.equal(second.path, path.join(dir, "hw1-1.py"));
    assert.equal(fs.readFileSync(first.path, "utf8"), JSON.stringify("print('hi')"));
    assert.equal(mock.requests.find((r) => r.path === "/files/9/download").headers.authorization, "Bearer test-token-123");

    const unguarded = scopedServer(mock.baseUrl, { guarded: false });
    const refused = await unguarded("download_file", { course_id: 10, assignment_id: 3, dest_dir: dir });
    assert.match(refused.result.content[0].text, /file guard/);
  } finally {
    await mock.close();
  }
});

test("withFileLink appends once and replaces on republish", () => {
  const file = { id: 5, display_name: 'notes "v1".pdf' };
  const once = withFileLink("<p>Read this.</p>", { courseId: 10, file });
  const twice = withFileLink(once, { courseId: 10, file: { ...file, id: 6 } });
  assert.equal(twice.match(/data-openlms-file=/g).length, 1);
  assert.match(twice, /files\/6\?wrap=1/);
  assert.match(twice, /notes &quot;v1&quot;\.pdf/);
});

test("fetch guard refuses private addresses, including names that resolve to them", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  assert.equal(isPrivateAddress("93.184.215.14"), false);
  assert.equal(isPrivateAddress("2606:2800:21f:cb07:6820:80da:af6b:8b2c"), false);

  const rebinding = async () => [{ address: "127.0.0.1", family: 4 }];
  assert.match(await urlViolation("https://evil.example/", { lookup: rebinding }), /private address/);
  assert.match(await urlViolation("http://localhost:3939/"), /local or private/);
  assert.match(await urlViolation("ftp://example.org/x"), /only http and https/);
  assert.match(await urlViolation("https://user:pw@example.org/"), /credentials/);
  await assert.rejects(fetchPublic("http://127.0.0.1:3939/api/v1/users/self"), /private/);
});

test("fetchPublic re-checks every redirect hop and only saves documents", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/start") return res.writeHead(302, { location: "/notes.pdf" }).end();
    if (req.url === "/notes.pdf") return res.writeHead(200, { "content-type": "application/pdf" }).end("%PDF-1.4");
    if (req.url === "/to-private") return res.writeHead(302, { location: "http://10.0.0.1/" }).end();
    return res.writeHead(200, { "content-type": "application/x-msdownload" }).end("MZ");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const seen = [];
  // Allow the loopback test server itself; everything else uses the real check.
  const check = async (url) => (seen.push(url), url.startsWith(base) ? null : urlViolation(url));
  try {
    const got = await fetchPublic(`${base}/start`, { check });
    assert.equal(got.contentType, "application/pdf");
    assert.equal(got.buffer.toString(), "%PDF-1.4");
    assert.deepEqual(seen, [`${base}/start`, `${base}/notes.pdf`]);
    await assert.rejects(fetchPublic(`${base}/to-private`, { check }), /private/);
    await assert.rejects(fetchPublic(`${base}/setup.exe`, { check }), /refusing application\/x-msdownload/);
  } finally {
    server.close();
  }
});

test("writeNewFile refuses folders that are, or sit under, a symlink", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "openlms-write-")));
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(root, "ws"));
  fs.symlinkSync(outside, path.join(root, "ws", "inbox"));
  assert.throws(() => writeNewFile(path.join(root, "ws", "inbox"), "a.txt", Buffer.from("x")), /symlink/);
  assert.throws(() => writeNewFile(path.join(root, "ws", "inbox", "deeper"), "a.txt", Buffer.from("x")), /symlink/);
  assert.deepEqual(fs.readdirSync(outside).filter((f) => f !== "deeper"), []);
  assert.equal(fs.readFileSync(writeNewFile(path.join(root, "ws", "real"), "a.txt", Buffer.from("x"))).toString(), "x");
});

test("withFileLink matches filenames with apostrophes after Canvas re-serialises the HTML", () => {
  const file = { id: 5, display_name: "Week 1's notes.pdf" };
  const saved = withFileLink("", { courseId: 10, file }); // Canvas keeps ' unescaped inside "..."
  assert.equal(withFileLink(saved, { courseId: 10, file: { ...file, id: 6 } }).match(/data-openlms-file=/g).length, 1);
});

test("a course professor cannot delete its course", async () => {
  const mock = await startMockCanvas({});
  try {
    const client = new OpenLMSClient({ baseUrl: mock.baseUrl, token: "test-token-123" });
    const server = new MCPServer({ name: "openlms-faculty", version: "0.1.0", role: "course", scopedCourseId: "10", guarded: true });
    registerFacultyCapabilities(server, client);
    const del = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "update_course", arguments: { course_id: 10, event: "delete" } } });
    assert.equal(del.result.isError, true);
    assert.match(del.result.content[0].text, /cannot delete/);
    assert.equal(mock.requests.length, 0, "refused before reaching Canvas");
  } finally {
    await mock.close();
  }
});
