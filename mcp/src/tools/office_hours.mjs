// Tools the Dean uses in office hours: structured widgets and learning-plan updates.
const BASE = "/openlms/office_hours";

const courseSchema = {
  type: "object",
  required: ["code", "title"],
  properties: {
    code: { type: "string" },
    title: { type: "string" },
    department: { type: "string" },
    status: { type: "string", enum: ["placed", "review", "full"] },
    why: { type: "string" },
    syllabus_hours: { type: "number", description: "Hours from a drafted syllabus (never guessed)." },
    course_id: { type: "integer" },
  },
};

export function createOfficeHoursTools(client) {
  return [
    {
      name: "office_hours_ask",
      roles: ["dean"],
      description:
        "Show one structured widget under your reply (choice, quiz, availability, material, proposal). Use ONLY when structured input is needed — never during casual chat. Keep quiz answer keys in your workspace.",
      inputSchema: {
        type: "object",
        required: ["kind"],
        properties: {
          kind: { type: "string", enum: ["choice", "quiz", "availability", "material", "proposal"] },
          title: { type: "string" },
          options: {
            type: "array",
            items: { type: "object", required: ["label"], properties: { id: { type: "string" }, label: { type: "string" }, hint: { type: "string" } } },
          },
          multiple: { type: "boolean" },
          allow_other: { type: "boolean" },
          questions: {
            type: "array",
            items: { type: "object", required: ["prompt"], properties: { id: { type: "string" }, prompt: { type: "string" }, topic: { type: "string" }, options: { type: "array", items: { type: "string" } } } },
          },
          courses: { type: "array", items: courseSchema },
          note: { type: "string" },
        },
      },
      // OPENLMS_LANE names the office-hours thread this Dean run answers in.
      handler: (args) => client.post(`${BASE}/widgets`, { widget: args, lane: process.env.OPENLMS_LANE || null }),
    },
    {
      name: "office_hours_close",
      roles: ["dean"],
      description:
        "Fold open forms from earlier turns into the chat history. Use it when the learner answered a form in their own words or has clearly moved on from it. If they are asking about a form, answer and leave it open.",
      inputSchema: {
        type: "object",
        required: ["ids"],
        properties: { ids: { type: "array", minItems: 1, items: { type: "string" }, description: "Form ids from the turn's list of open forms." } },
      },
      handler: (args) => client.post(`${BASE}/widgets/close`, { ids: args.ids, lane: process.env.OPENLMS_LANE || null }),
    },
    {
      name: "office_hours_update_plan",
      roles: ["dean"],
      description:
        "Update the learning plan (goals, knowledge, materials, availability, pace). Set `availability` yourself whenever the learner states or delegates their study time; projected finish is derived automatically from availability, pace, and syllabus_hours.",
      inputSchema: {
        type: "object",
        properties: {
          goals: {
            type: "array",
            items: {
              type: "object",
              required: ["text"],
              properties: {
                id: { type: "string" },
                text: { type: "string" },
                breadth: { type: "string", enum: ["broad", "focused", "specific"] },
                summary: { type: "string" },
                stage: { type: "string", enum: ["intake", "placement", "planning", "proposed", "approved", "building", "teaching", "completed"] },
                path: { type: "array", items: courseSchema },
              },
            },
          },
          goal: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, breadth: { type: "string", enum: ["broad", "focused", "specific"] }, summary: { type: "string" } } },
          knowledge: { type: "object", properties: { summary: { type: "string" }, strengths: { type: "array", items: { type: "string" } }, gaps: { type: "array", items: { type: "string" } }, evidence: { type: "string" } } },
          path: { type: "array", items: courseSchema },
          materials: {
            type: "array",
            description: "Replaces the material list. Closes any open material form, so record material the learner named in chat here.",
            items: { type: "object", required: ["ref"], properties: { kind: { type: "string", enum: ["folder", "url", "library"] }, ref: { type: "string" }, label: { type: "string" }, status: { type: "string", enum: ["linked", "reading", "read", "refused"] }, note: { type: "string" } } },
          },
          stage: {
            type: "string",
            enum: ["intake", "placement", "planning", "proposed", "approved", "building", "teaching", "completed"],
            description: "Active goal's stage. Moving past placement closes open placement quizzes; moving past proposed closes open proposals.",
          },
          availability: {
            type: "object",
            required: ["days"],
            description: "Weekly study hours per day. Replaces the whole schedule; leave a day out for no study. Closes any open availability form.",
            properties: {
              days: {
                type: "object",
                properties: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => [d, { type: "number", minimum: 0, maximum: 24 }])),
              },
            },
          },
          pace: { type: "number", minimum: 0.5, maximum: 2.0, description: "Study-hours multiplier (1.0 = normal, <1.0 = faster / fewer hours, >1.0 = slower / more hours)." },
        },
      },
      handler: (args) => client.put(`${BASE}/plan`, { plan: args }),
    },
  ];
}
