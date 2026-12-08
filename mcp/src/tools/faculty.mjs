import { omitUndefined, requireParam, summarizeCourse } from "../helpers.mjs";

function runtimeBaseUrl() {
  const raw = process.env.OPENLMS_AGENTS_URL || `http://127.0.0.1:${process.env.OPENLMS_AGENTS_PORT || "3941"}`;
  return raw.replace(/\/+$/, "");
}

async function callRuntime(method, path, body = undefined, { timeoutMs = 170_000 } = {}) {
  const token = process.env.OPENLMS_RUN_TOKEN;
  if (!token) {
    throw new Error("Faculty network tools require OPENLMS_RUN_TOKEN from the OpenLMS agent runtime.");
  }
  const url = `${runtimeBaseUrl()}${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }
  if (!res.ok) {
    throw new Error(json.error || `Faculty runtime error (${res.status})`);
  }
  return json;
}

export function createFacultyNetworkTools(client) {
  return [
    {
      name: "faculty_roster",
      roles: ["dean", "course", "consult"],
      annotations: { readOnlyHint: true },
      description:
        "List academic departments, provisioned Course Professors (with bot IDs, live working/idle state, syllabus_hours, authored_through, and safe memory excerpts), and active faculty assignments.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => callRuntime("GET", "/faculty/roster", undefined, { timeoutMs: 15_000 }),
    },

    {
      name: "faculty_open_course",
      roles: ["dean"],
      description: [
        "Open a course in OpenLMS AND provision its isolated PR #12 Course Professor workspace and department in one step.",
        "If course_id is omitted, creates and publishes the Canvas course and enrolls the learner.",
        "If course_id is passed, idempotently provisions/updates the workspace without creating a duplicate course.",
        "Pass kickoff to immediately assign the new Course Professor its initial build task.",
      ].join(" "),
      inputSchema: {
        type: "object",
        required: ["code", "title", "department"],
        properties: {
          course_id: {
            type: "integer",
            description: "Optional existing Canvas course ID (for idempotent retry if provisioning previously failed).",
          },
          code: { type: "string", description: "Short course code (e.g., 'MATH 101', 'CS 201')." },
          title: { type: "string", description: "Course title (e.g., 'Linear Algebra')." },
          department: { type: "string", description: "Academic department name (e.g., 'Mathematics', 'Computer Science')." },
          goal_id: { type: "string", description: "Optional learning goal ID this course belongs to." },
          syllabus_hours: { type: "number", description: "Estimated total study hours from your drafted syllabus." },
          materials: {
            type: "array",
            items: { type: "string" },
            description: "Optional absolute paths to learner-supplied local folders to mount read-only.",
          },
          source_urls: {
            type: "array",
            items: { type: "string" },
            description: "Optional reference URLs (e.g., MIT OCW course page).",
          },
          weekly_availability: {
            type: "object",
            description: "Optional per-day hours map (e.g., { mon: 2, wed: 2, sat: 4 }).",
          },
          weekly_hours: { type: "number", description: "Optional total weekly study hours." },
          kickoff: {
            type: "string",
            description: "Optional self-contained initial work brief for the Course Professor (starts a work assignment immediately).",
          },
          done_when: {
            type: "string",
            description: "Optional completion criteria for the kickoff work assignment.",
          },
        },
      },
      handler: async (args) => {
        const code = requireParam(args, "code");
        const title = requireParam(args, "title");
        const department = requireParam(args, "department");

        let courseId = args.course_id ? Number(args.course_id) : null;
        let canvasCourse = null;

        if (!courseId) {
          const accountId = client.defaultAccountId;
          const course = await client.post(`/accounts/${accountId}/courses`, {
            offer: true,
            course: omitUndefined({
              name: `${code}: ${title}`,
              course_code: code,
              default_view: "modules",
            }),
          });
          courseId = course.id;
          canvasCourse = summarizeCourse(course);
        }

        try {
          const learner = await client.getLearner();
          let alreadyEnrolled = false;
          if (!canvasCourse) {
            const enrollments = await client.paginate(`/courses/${courseId}/enrollments`, {
              user_id: learner.id,
              type: ["StudentEnrollment"],
              state: ["active", "invited"],
            });
            alreadyEnrolled = enrollments.length > 0;
          }
          if (!alreadyEnrolled) {
            await client.post(`/courses/${courseId}/enrollments`, {
              enrollment: {
                user_id: learner.id,
                type: "StudentEnrollment",
                enrollment_state: "active",
                notify: false,
              },
            });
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
          return {
            ...provisioned,
            ...(canvasCourse ? { canvas_course: canvasCourse } : {}),
          };
        } catch (err) {
          throw new Error(
            `Canvas course ${courseId} exists, but setup failed: ${err.message}. Retry faculty_open_course with course_id=${courseId}.`,
          );
        }
      },
    },

    {
      name: "faculty_coordinate",
      roles: ["dean", "course"],
      description: [
        "Communicate with another bot in the OpenLMS faculty network ('dean' or 'course-<id>' from faculty_roster).",
        "mode='consult': read-only question answered from their memory/workspace/LMS checks; waits briefly and returns inline if ready (never mutates files or LMS).",
        "mode='work' (Dean only): hands concrete course authoring/updating work to a Course Professor; returns immediately with an assignment ID, and their report resumes office hours automatically when done.",
      ].join(" "),
      inputSchema: {
        type: "object",
        required: ["bot", "mode", "message"],
        properties: {
          bot: { type: "string", description: "Target bot ID from faculty_roster (e.g., 'course-12' or 'dean')." },
          mode: { type: "string", enum: ["consult", "work"], description: "'consult' (read-only advice) or 'work' (Dean only, async task)." },
          message: { type: "string", description: "Clear, self-contained question or task brief." },
          done_when: { type: "string", description: "For mode='work': concrete completion criteria." },
          wait_seconds: {
            type: "integer",
            minimum: 5,
            maximum: 150,
            description: "For mode='consult': max seconds to wait for an inline reply (default 90).",
          },
        },
      },
      handler: async (args) => {
        const waitMs = Math.min(165_000, Math.max(20_000, (Number(args.wait_seconds || 90) + 15) * 1000));
        return callRuntime(
          "POST",
          "/faculty/coordinate",
          {
            bot: requireParam(args, "bot"),
            mode: requireParam(args, "mode"),
            message: requireParam(args, "message"),
            done_when: args.done_when,
            wait_seconds: args.wait_seconds,
          },
          { timeoutMs: waitMs },
        );
      },
    },

    {
      name: "faculty_course_update",
      roles: ["course"],
      description:
        "Update your course's authoritative metadata in host-owned state/<id>.json (syllabus_hours, authored_through ISO date, projected_completion, status_note). Your course ID is inferred from your run identity.",
      inputSchema: {
        type: "object",
        properties: {
          syllabus_hours: { type: "number", description: "Authoritative total study hours from your drafted syllabus." },
          authored_through: { type: "string", description: "ISO date (YYYY-MM-DD) through which modules/materials are authored." },
          projected_completion: { type: "string", description: "Optional adaptive projected completion ISO date (YYYY-MM-DD)." },
          status_note: { type: "string", description: "Short one-line status note shown to the Dean and learner." },
        },
      },
      handler: async (args) =>
        callRuntime(
          "PATCH",
          "/faculty/course",
          omitUndefined({
            syllabus_hours: args.syllabus_hours,
            authored_through: args.authored_through,
            projected_completion: args.projected_completion,
            status_note: args.status_note,
          }),
          { timeoutMs: 15_000 },
        ),
    },
  ];
}
