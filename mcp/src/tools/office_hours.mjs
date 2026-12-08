// Tools the Dean of Faculty uses during office hours: structured questions
// shown under its reply (widgets) and updates to the learning plan shown beside
// the chat. The plan arrives with every turn, so there is no read tool.

const BASE = "/openlms/office_hours";

const courseSchema = {
  type: "object",
  required: ["code", "title"],
  properties: {
    code: { type: "string", description: "Short code, e.g. MATH 101" },
    title: { type: "string" },
    department: { type: "string", description: "Academic department name, e.g. Mathematics" },
    status: {
      type: "string",
      enum: ["placed", "review", "full"],
      description: "placed = already mastered, review = fill gaps, full = take the whole course.",
    },
    why: { type: "string", description: "One short line explaining the placement." },
    syllabus_hours: {
      type: "number",
      description: "Total study hours from a drafted syllabus (never guessed before drafting).",
    },
    course_id: { type: "integer", description: "Canvas course ID once opened via faculty_open_course." },
  },
};

const goalSchema = {
  type: "object",
  required: ["text"],
  properties: {
    id: { type: "string", description: "Stable short goal slug/ID (e.g. 'maths-core')." },
    text: { type: "string", description: "The learner's goal in their words, tidied." },
    breadth: { type: "string", enum: ["broad", "focused", "specific"] },
    summary: { type: "string", description: "What reaching the goal means, in one line." },
    stage: {
      type: "string",
      enum: ["intake", "placement", "planning", "proposed", "approved", "building", "teaching", "completed"],
    },
    path: { type: "array", items: courseSchema },
  },
};

export function createOfficeHoursTools(client) {
  return [
    {
      name: "office_hours_ask",
      roles: ["dean"],
      description: [
        "Put a structured interactive widget under your reply in office hours.",
        "Use ONLY when you genuinely need structured input (e.g. intake choice, placement quiz, weekly availability, material path/URL, or path proposal).",
        "Do NOT emit a widget during casual conversation, status check-ins, or open-ended advice.",
        "Write the question itself in your reply text; the widget only collects the answer. At most one per turn.",
      ].join(" "),
      inputSchema: {
        type: "object",
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["choice", "quiz", "availability", "material", "proposal"] },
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
          questions: {
            type: "array",
            description:
              "quiz: 1-20 questions. Each question may have options (multiple choice) or none (free text). Never include the answer key; keep it in your workspace.",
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
      roles: ["dean"],
      description: [
        "Update the learning plan shown beside office hours. Send only the fields that changed.",
        "Supports multiple goals via `goals` (each with its own stage and course path) as well as learner `knowledge`, `materials`, and `pace` (0.5..2.0).",
        "Availability is entered by the learner; projected finish date is computed automatically once every open course has syllabus_hours and weekly availability is set.",
      ].join(" "),
      inputSchema: {
        type: "object",
        properties: {
          goals: {
            type: "array",
            description: "The learner's learning goals and their ordered course paths.",
            items: goalSchema,
          },
          goal: {
            type: "object",
            description: "Shorthand for updating the primary/active goal.",
            properties: {
              id: { type: "string" },
              text: { type: "string" },
              breadth: { type: "string", enum: ["broad", "focused", "specific"] },
              summary: { type: "string" },
            },
          },
          knowledge: {
            type: "object",
            description: "What the learner already knows, from interviews and placement quizzes.",
            properties: {
              summary: { type: "string" },
              strengths: { type: "array", items: { type: "string" } },
              gaps: { type: "array", items: { type: "string" } },
              evidence: { type: "string", description: "Where this comes from, e.g. 'placement quiz 5/7'." },
            },
          },
          path: {
            type: "array",
            description: "Shorthand for updating the primary/active goal's course path.",
            items: courseSchema,
          },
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
            enum: ["intake", "placement", "planning", "proposed", "approved", "building", "teaching", "completed"],
            description: "Shorthand for updating the primary/active goal's stage.",
          },
          pace: {
            type: "number",
            minimum: 0.5,
            maximum: 2.0,
            description:
              "Study-hours multiplier (1.0 = normal, <1.0 = faster learner needing fewer hours, >1.0 = slower pace needing more hours).",
          },
        },
      },
      handler: async (args) => client.put(`${BASE}/plan`, { plan: args }),
    },
  ];
}
