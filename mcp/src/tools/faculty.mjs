import { CREDIT_HOURS_SCHEMA, checkCreditHours, omitUndefined, requireParam, summarizeCourse } from "../helpers.mjs";

const runtimeUrl = () =>
  (process.env.OPENLMS_AGENTS_URL || `http://127.0.0.1:${process.env.OPENLMS_AGENTS_PORT || "3941"}`).replace(/\/+$/, "");

async function callRuntime(method, path, body = undefined, timeoutMs = 170_000) {
  const token = process.env.OPENLMS_RUN_TOKEN;
  if (!token) throw new Error("Faculty network tools require OPENLMS_RUN_TOKEN from the OpenLMS agent runtime.");
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) };
  const res = await fetch(`${runtimeUrl()}${path}`, {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }
  if (!res.ok) throw new Error(json.error || `Faculty runtime error (${res.status})`);
  return json;
}

const MIN_REASON_CHARS = 10;

export function createFacultyNetworkTools(client) {
  return [
    {
      name: "faculty_roster",
      roles: ["dean", "course", "consult"],
      annotations: { readOnlyHint: true },
      description: "List academic departments, Course Professors (bot IDs, live state, syllabus_hours, authored_through, safe memory excerpts), and active assignments.",
      inputSchema: { type: "object", properties: {} },
      handler: () => callRuntime("GET", "/faculty/roster", undefined, 15_000),
    },
    {
      name: "faculty_open_course",
      roles: ["dean"],
      description: "Create & publish a Canvas course (or retry with course_id), enroll the learner, appoint its Course Professor and department, and optionally start a kickoff work assignment.",
      inputSchema: {
        type: "object",
        required: ["code", "title", "department"],
        properties: {
          course_id: { type: "integer", description: "Existing Canvas course ID for idempotent retry." },
          code: { type: "string", description: "This school's own course code, never a source's institution or course number unless the learner asked for it." },
          title: { type: "string" },
          department: { type: "string" },
          goal_id: { type: "string" },
          syllabus_hours: { type: "number" },
          credit_hours: CREDIT_HOURS_SCHEMA,
          materials: { type: "array", items: { type: "string" } },
          source_urls: { type: "array", items: { type: "string" } },
          weekly_availability: { type: "object" },
          weekly_hours: { type: "number" },
          kickoff: { type: "string", description: "Brief for the new Course Professor about the learner: goal, placement, weekly time and material. The professor designs the course." },
          done_when: { type: "string" },
        },
      },
      handler: async (args) => {
        const code = requireParam(args, "code");
        const title = requireParam(args, "title");
        const department = requireParam(args, "department");
        checkCreditHours(args.credit_hours);

        let courseId = args.course_id ? Number(args.course_id) : null;
        let canvasCourse = null;
        if (!courseId) {
          const course = await client.post(`/accounts/${client.defaultAccountId}/courses`, {
            offer: true,
            course: omitUndefined({ name: `${code}: ${title}`, course_code: code, default_view: "modules" }),
          });
          courseId = course.id;
          canvasCourse = summarizeCourse(course);
        }

        try {
          const learner = await client.getLearner();
          const enrolled =
            !canvasCourse &&
            (await client.paginate(`/courses/${courseId}/enrollments`, { user_id: learner.id, type: ["StudentEnrollment"], state: ["active", "invited"] })).length > 0;
          if (!enrolled) {
            await client.post(`/courses/${courseId}/enrollments`, {
              enrollment: { user_id: learner.id, type: "StudentEnrollment", enrollment_state: "active", notify: false },
            });
          }
          if (args.credit_hours !== undefined) {
            await client.put(`/courses/${courseId}/settings`, { credit_hours: args.credit_hours });
          }
          const provisioned = await callRuntime(
            "POST",
            "/faculty/courses",
            omitUndefined({
              course_id: courseId,
              code,
              title,
              department,
              goal_id: args.goal_id,
              syllabus_hours: args.syllabus_hours,
              materials: args.materials,
              source_urls: args.source_urls,
              weekly_availability: args.weekly_availability,
              weekly_hours: args.weekly_hours,
              kickoff: args.kickoff,
              done_when: args.done_when,
            }),
          );
          return { ...provisioned, ...(canvasCourse ? { canvas_course: canvasCourse } : {}) };
        } catch (err) {
          throw new Error(`Canvas course ${courseId} exists, but setup failed: ${err.message}. Retry faculty_open_course with course_id=${courseId}.`);
        }
      },
    },
    {
      name: "faculty_close_course",
      roles: ["dean"],
      annotations: { destructiveHint: true },
      description:
        "Drop or complete a course for the learner and retire its Course Professor (its in-flight work stops; its workspace and memory are kept). " +
        "'dropped' deletes the Canvas course so it leaves every view; 'completed' concludes it so it stays under past courses with its grades. " +
        "Only when the learner asked for it and said why.",
      inputSchema: {
        type: "object",
        required: ["course_id", "outcome", "reason"],
        properties: {
          course_id: { type: "integer" },
          outcome: { type: "string", enum: ["dropped", "completed"] },
          reason: { type: "string", description: "The learner's own reason, quoted from their message." },
        },
      },
      handler: async (args) => {
        const courseId = Number(requireParam(args, "course_id"));
        const outcome = requireParam(args, "outcome");
        if (!["dropped", "completed"].includes(outcome)) throw new Error("outcome must be 'dropped' or 'completed'.");
        if (String(args.reason ?? "").trim().length < MIN_REASON_CHARS) {
          throw new Error("reason must quote why the learner wants this. Ask them why before closing the course.");
        }
        await client.delete(`/courses/${courseId}`, { event: outcome === "dropped" ? "delete" : "conclude" });
        try {
          return await callRuntime("POST", `/faculty/courses/${courseId}/close`, omitUndefined({ outcome, reason: args.reason }), 30_000);
        } catch (err) {
          throw new Error(`Canvas course ${courseId} is ${outcome}, but retiring its professor failed: ${err.message}. Retry faculty_close_course.`);
        }
      },
    },
    {
      name: "faculty_complete_course",
      roles: ["course"],
      annotations: { destructiveHint: true },
      description:
        "Close your course for good once the learner has mastered it: concludes it (it moves to their past courses with its grades) and retires you. " +
        "Refused while any published module is unfinished or any submission is ungraded.",
      inputSchema: { type: "object", required: ["evidence"], properties: { evidence: { type: "string", description: "How the learner showed mastery." } } },
      handler: async (args, { scopedCourseId: courseId } = {}) => {
        const evidence = requireParam(args, "evidence");
        const learner = await client.getLearner();
        const [modules, ungraded] = await Promise.all([
          client.paginate(`/courses/${courseId}/modules`, { student_id: learner.id }),
          client.paginate(`/courses/${courseId}/students/submissions`, { student_ids: [learner.id], workflow_state: "submitted" }),
        ]);
        const unfinished = modules.filter((m) => m.published !== false && m.state !== "completed").map((m) => m.name);
        if (!modules.length || unfinished.length || ungraded.length) {
          throw new Error(`Not ready: ${modules.length ? "" : "no modules yet. "}${unfinished.length ? `unfinished modules: ${unfinished.join("; ")}. ` : ""}${ungraded.length ? `${ungraded.length} submission(s) to grade.` : ""}`.trim());
        }
        await client.delete(`/courses/${courseId}`, { event: "conclude" });
        return callRuntime("POST", `/faculty/courses/${courseId}/close`, { outcome: "completed", reason: evidence }, 30_000);
      },
    },
    {
      name: "faculty_rename_course",
      roles: ["dean", "course"],
      description:
        "Rename a course: its code, its title, or both. Renames the Canvas course the learner sees (\"<code>: <title>\") and its professor's faculty record, so the roster and the professor's label match. " +
        "The Dean passes course_id; a professor renames only its own course.",
      inputSchema: {
        type: "object",
        properties: {
          course_id: { type: "integer", description: "Course to rename (the Dean must pass it; a professor may leave it out)." },
          code: { type: "string", description: "New course code, e.g. 'MIT 1.050'." },
          title: { type: "string", description: "New course title." },
        },
      },
      handler: async (args, { scopedCourseId } = {}) => {
        if (scopedCourseId && args.course_id != null && String(args.course_id) !== String(scopedCourseId)) {
          throw new Error(`You may only rename your own course (${scopedCourseId}).`);
        }
        const courseId = scopedCourseId || Number(requireParam(args, "course_id"));
        if (!String(args.code ?? "").trim() && !String(args.title ?? "").trim()) throw new Error("Provide a new code, title, or both.");
        const renamed = await callRuntime("PATCH", `/faculty/courses/${courseId}`, omitUndefined({ code: args.code, title: args.title }), 15_000);
        const name = renamed.code ? `${renamed.code}: ${renamed.title}` : renamed.title;
        try {
          await client.put(`/courses/${courseId}`, { course: omitUndefined({ name, course_code: renamed.code || undefined }) });
        } catch (err) {
          throw new Error(`Your faculty record is renamed, but renaming the Canvas course failed: ${err.message}. Retry faculty_rename_course.`);
        }
        return { ...renamed, name };
      },
    },
    {
      name: "faculty_coordinate",
      roles: ["dean", "course"],
      description:
        "Consult ('consult', read-only bounded wait) or instruct ('work', Dean only, async: the professor's reply or report resumes you) a faculty bot ('dean' or 'course-<id>'). " +
        "Dean only: pass answers=<instruction id> to answer a professor that wrote back, or to argue with one that reported; it resumes the same conversation.",
      inputSchema: {
        type: "object",
        required: ["bot", "mode", "message"],
        properties: {
          bot: { type: "string" },
          mode: { type: "string", enum: ["consult", "work"] },
          message: { type: "string" },
          done_when: { type: "string" },
          wait_seconds: { type: "integer", minimum: 5, maximum: 150 },
          answers: { type: "string", description: "Dean only: the instruction id (as_…) you are answering." },
        },
      },
      handler: (args) =>
        callRuntime(
          "POST",
          "/faculty/coordinate",
          omitUndefined({ bot: requireParam(args, "bot"), mode: requireParam(args, "mode"), message: requireParam(args, "message"), done_when: args.done_when, wait_seconds: args.wait_seconds, answers: args.answers }),
          Math.min(165_000, Math.max(20_000, (Number(args.wait_seconds || 90) + 15) * 1000)),
        ),
    },
    {
      name: "faculty_ask_dean",
      roles: ["course"],
      description:
        "While working on an instruction from the Dean: write back to it, to ask what is unclear or to argue against the instruction before you decide. " +
        "End your turn after calling it; the Dean's answer resumes you in this conversation. The decision stays yours.",
      inputSchema: { type: "object", required: ["message"], properties: { message: { type: "string", description: "Your question or argument for the Dean." } } },
      handler: (args) => callRuntime("POST", "/faculty/ask-dean", { message: requireParam(args, "message") }, 15_000),
    },
    {
      name: "faculty_course_update",
      roles: ["course"],
      description:
        "Update your course's authoritative host state (syllabus_hours, authored_through ISO date, projected_completion, status_note) and its build plan. " +
        "add_tasks appends authoring tasks in build order; done_tasks closes built ones and drop_tasks unneeded ones, by id. OpenLMS wakes you to build open tasks until none is left. " +
        "Set course_complete: true once the syllabus is covered and the learner has shown mastery, which stops new authoring; false reopens it.",
      inputSchema: {
        type: "object",
        properties: {
          syllabus_hours: { type: "number" },
          authored_through: { type: "string" },
          projected_completion: { type: "string" },
          status_note: { type: "string" },
          course_complete: { type: "boolean" },
          add_tasks: { type: "array", items: { type: "string" }, maxItems: 40, description: "Task titles, one deliverable each." },
          done_tasks: { type: "array", items: { type: "string" }, description: "Ids of tasks now published." },
          drop_tasks: { type: "array", items: { type: "string" }, description: "Ids of tasks no longer needed." },
        },
      },
      handler: (args) =>
        callRuntime(
          "PATCH",
          "/faculty/course",
          omitUndefined({
            syllabus_hours: args.syllabus_hours,
            authored_through: args.authored_through,
            projected_completion: args.projected_completion,
            status_note: args.status_note,
            course_complete: args.course_complete,
            add_tasks: args.add_tasks,
            done_tasks: args.done_tasks,
            drop_tasks: args.drop_tasks,
          }),
          15_000,
        ),
    },
  ];
}
