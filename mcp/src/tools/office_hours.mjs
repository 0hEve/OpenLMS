// Office hours: how the Dean of Faculty talks to the learner in the Faculty tab.
// The Dean writes its reply as plain text; these tools add the structured
// question under that reply and keep the learning plan beside the chat current.
// State lives in Rails (OpenLms::OfficeHours), reached with the professor token.

const BASE = "/api/v1/openlms/office_hours";

const courseSchema = {
  type: "object",
  required: ["code", "title"],
  properties: {
    code: { type: "string", description: "Short code, e.g. MATH 221." },
    title: { type: "string" },
    status: {
      type: "string",
      enum: ["placed", "review", "full"],
      description: "placed: already known, skipped. review: known in part, condensed. full: taught from scratch.",
    },
    why: { type: "string", description: "One line on why this course is on the path, or why it was placed out." },
    syllabus_hours: {
      type: "number",
      description: "Study hours from the drafted syllabus. Leave out until the syllabus exists.",
    },
    course_id: { type: "integer", description: "The OpenLMS course id once the course is created." },
  },
};

export function createOfficeHoursTools(client) {
  return [
    {
      name: "office_hours_get",
      description:
        "Read the office-hours conversation with the learner (messages and answered questions) and the current learning plan.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: {} },
      handler: async () => client.get(BASE),
    },

    {
      name: "office_hours_ask",
      description: [
        "Put a structured question under your next office-hours reply, for the learner to answer in the chat.",
        "Write the question itself in your reply text; the widget only collects the answer. One per turn.",
        "Kinds: choice (options, multiple?, allow_other?), ratings (topics to self-rate on a scale),",
        "quiz (placement questions; options or free text; never include the answer key),",
        "availability (days of the week and hours per day; no deadline), material (one folder path or URL),",
        "proposal (the learning path to approve).",
      ].join(" "),
      inputSchema: {
        type: "object",
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["choice", "ratings", "quiz", "availability", "material", "proposal"] },
          title: { type: "string", description: "Short label shown above the widget." },
          options: {
            type: "array",
            description: "choice: 2-12 options.",
            items: {
              type: "object",
              required: ["label"],
              properties: { id: { type: "string" }, label: { type: "string" }, hint: { type: "string" } },
            },
          },
          multiple: { type: "boolean", description: "choice: allow several options." },
          allow_other: { type: "boolean", description: "choice: allow a free-text answer." },
          topics: {
            type: "array",
            description: "ratings: topics the learner rates themselves on.",
            items: {
              type: "object",
              required: ["label"],
              properties: { id: { type: "string" }, label: { type: "string" }, hint: { type: "string" } },
            },
          },
          scale: {
            type: "array",
            items: { type: "string" },
            description: "ratings: 2-6 labels from weakest to strongest. Default: Never seen it … Could teach it.",
          },
          questions: {
            type: "array",
            description: "quiz: 1-20 questions. Each question may have options (multiple choice) or none (free text). The learner can always answer 'I don't know yet'.",
            items: {
              type: "object",
              required: ["prompt"],
              properties: {
                id: { type: "string" },
                prompt: { type: "string", description: "The question. Plain text; use Unicode for maths." },
                topic: { type: "string", description: "What this question probes." },
                options: { type: "array", items: { type: "string" } },
              },
            },
          },
          courses: { type: "array", description: "proposal: the courses on the path, in order.", items: courseSchema },
          note: { type: "string", description: "availability, material or proposal: a short line under the widget." },
        },
      },
      handler: async (args) => client.post(`${BASE}/widgets`, { widget: args }),
    },

    {
      name: "office_hours_update_plan",
      description: [
        "Update the learning plan shown beside the office-hours chat. Send only the fields that changed.",
        "path replaces the whole list of courses. projection (the finish date) is refused until every course",
        "not placed out has syllabus_hours from a drafted syllabus and the learner has given weekly availability.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          goal: {
            type: "object",
            properties: {
              text: { type: "string", description: "The learner's goal in their words, tidied." },
              breadth: { type: "string", enum: ["broad", "focused", "specific"] },
              summary: { type: "string", description: "What reaching the goal means, in one line." },
            },
          },
          knowledge: {
            type: "object",
            description: "What the learner already knows, from the interview and placement quiz.",
            properties: {
              summary: { type: "string" },
              strengths: { type: "array", items: { type: "string" } },
              gaps: { type: "array", items: { type: "string" } },
              evidence: { type: "string", description: "Where this comes from, e.g. 'placement quiz 5/7'." },
            },
          },
          path: { type: "array", items: courseSchema },
          materials: {
            type: "array",
            items: {
              type: "object",
              required: ["ref"],
              properties: {
                kind: { type: "string", enum: ["folder", "url", "library"] },
                ref: { type: "string" },
                label: { type: "string" },
                status: { type: "string", enum: ["linked", "reading", "read", "refused"] },
                note: { type: "string" },
              },
            },
          },
          stage: {
            type: "string",
            enum: ["intake", "placement", "planning", "proposed", "approved", "building", "teaching"],
          },
          projection: {
            type: "object",
            properties: {
              finish_on: { type: "string", description: "YYYY-MM-DD" },
              basis: { type: "string", description: "One line on how you got there." },
            },
          },
        },
      },
      handler: async (args) => client.put(`${BASE}/plan`, { plan: args }),
    },
  ];
}
