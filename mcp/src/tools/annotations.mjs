import { omitUndefined, requireParam } from "../helpers.mjs";

// Agent workflow: inspect_document (numbered text + existing feedback) ->
// annotate_document (quote-anchored batch) -> update/delete as needed.
// Pages and lines are 1-indexed everywhere.

const TYPES = ["highlight", "strikeout", "point", "area", "freetext"];
const CATEGORIES = ["praise", "issue", "suggestion", "question", "rubric"];

const TARGET = {
  file_id: { type: "integer", description: "File to annotate. Or pass course_id + assignment_id instead." },
  course_id: { type: "integer", description: "With assignment_id: target the learner's uploaded submission file." },
  assignment_id: { type: "integer" },
  user_id: { type: "integer", description: "Student whose submission to open (defaults to the local learner)." },
  attachment_index: { type: "integer", description: "Which uploaded file on the submission (0-based, default 0)." },
  submission_id: { type: "integer", description: "Scope to a submission when you pass file_id directly." },
  annotation_context: { type: "string", description: "Student-annotation assignments only: the attempt's launch id." },
};

const ANCHOR = {
  quote: { type: "string", description: "Exact text from the document (case, spacing and curly quotes are ignored). Keep it short and distinctive." },
  page: { type: "integer", description: "1-based page. Narrows a quote; required with line." },
  line: { type: "integer", description: "1-based line number from inspect_document, as an alternative to quote." },
  occurrence: { type: "integer", description: "Which match to use when the quote appears more than once (default 1)." },
};

const ITEM = {
  type: "object",
  properties: {
    type: { type: "string", enum: TYPES, description: "highlight (default) marks text; strikeout flags wrong text; point drops a numbered comment pin; area boxes a region; freetext writes on the page." },
    comment: { type: "string", description: "Feedback the learner reads in the sidebar." },
    category: { type: "string", enum: CATEGORIES, description: "Badge and color: praise=green, issue=red, suggestion=blue, question=orange, rubric=purple." },
    rubric_criterion: { type: "string", description: "Rubric criterion this comment supports." },
    ...ANCHOR,
    reply_to: { type: "integer", description: "Reply to an existing annotation (e.g. a learner question) instead of anchoring new markup." },
    geometry: { type: "object", description: "Images only: normalized 0..1 {x, y, width, height} (area) or {x, y} (point), with page." },
    color: { type: "string", description: "#RRGGBB override; normally let category pick it." },
  },
};

async function resolveTarget(client, args, scopedCourseId) {
  if (args.file_id) {
    if (scopedCourseId) {
      // A course-scoped agent may only reach that course's files; submissions go through the assignment.
      if (args.submission_id) throw new Error("In course scope, target submission files with course_id + assignment_id.");
      await client.get(`/courses/${scopedCourseId}/files/${args.file_id}`);
    }
    return { fileId: args.file_id, submissionId: args.submission_id };
  }
  if (!(args.course_id && args.assignment_id)) {
    throw new Error("Pass file_id, or course_id + assignment_id to target the learner's submission file.");
  }
  const userId = args.user_id || (await client.getLearner()).id;
  const sub = await client.get(`/courses/${args.course_id}/assignments/${args.assignment_id}/submissions/${userId}`);
  const files = Array.isArray(sub?.attachments) ? sub.attachments : [];
  const file = files[args.attachment_index || 0];
  if (!file?.id) {
    throw new Error(
      `Submission for assignment ${args.assignment_id} has no uploaded file${files.length ? ` at index ${args.attachment_index}` : ""}. Files: ${files.map((f, i) => `${i}=${f.display_name}`).join(", ") || "none"}.`,
    );
  }
  return { fileId: file.id, submissionId: sub.id };
}

const scopeQuery = (target, args) =>
  omitUndefined({ submission_id: target.submissionId, annotation_context: args.annotation_context });

export function createAnnotationTools(client) {
  return [
    {
      name: "inspect_document",
      description:
        "Read an uploaded PDF, text or Word document before giving feedback. Returns numbered text per page, the feedback already on it (including learner replies you may want to answer), and the viewer_url the learner sees. Use the numbers with annotate_document's page + line, or quote the text directly.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          ...TARGET,
          include_text: { type: "boolean", description: "Include page text (default true). Set false to just re-check annotations." },
        },
      },
      handler: async (args, ctx = {}) => {
        const target = await resolveTarget(client, args, ctx.scopedCourseId);
        const data = await client.get(`/files/${target.fileId}/annotations`, {
          ...scopeQuery(target, args),
          include_text: args.include_text !== false,
        });
        return { file_id: target.fileId, ...data };
      },
    },

    {
      name: "annotate_document",
      description:
        "Add feedback to a document in one call: a single comment or a whole grading pass. Anchor each item by quoting the document (or page + line from inspect_document); OpenLMS finds the exact position. All-or-nothing: if any quote is not found, nothing is saved and the error lists the closest lines so you can fix and retry. Set replace_mine to swap out your earlier feedback when re-grading.",
      inputSchema: {
        type: "object",
        required: ["annotations"],
        properties: {
          ...TARGET,
          annotations: { type: "array", minItems: 1, items: ITEM },
          replace_mine: { type: "boolean", description: "Delete your previous feedback on this document first (idempotent re-grade)." },
        },
      },
      handler: async (args, ctx = {}) => {
        const target = await resolveTarget(client, args, ctx.scopedCourseId);
        const items = requireParam(args, "annotations").map((item) => ({ type: "highlight", ...item }));
        const result = await client.post(`/files/${target.fileId}/annotations`, {
          ...scopeQuery(target, args),
          replace_mine: args.replace_mine,
          annotations: items,
        });
        return { file_id: target.fileId, saved: result.created.length, annotations: result.created, viewer_url: result.viewer_url };
      },
    },

    {
      name: "update_document_annotation",
      description: "Edit one annotation: change its comment, category or rubric criterion, or move it by giving a new quote (or page + line).",
      inputSchema: {
        type: "object",
        required: ["file_id", "annotation_id"],
        properties: {
          file_id: { type: "integer" },
          annotation_id: { type: "integer" },
          comment: ITEM.properties.comment,
          category: ITEM.properties.category,
          rubric_criterion: ITEM.properties.rubric_criterion,
          color: ITEM.properties.color,
          ...ANCHOR,
        },
      },
      handler: async (args) => {
        const { file_id: fileId, annotation_id: annotationId, ...changes } = args;
        requireParam(args, "file_id");
        requireParam(args, "annotation_id");
        return client.put(`/files/${fileId}/annotations/${annotationId}`, omitUndefined(changes));
      },
    },

    {
      name: "delete_document_annotation",
      description: "Delete one annotation and its replies.",
      annotations: { destructiveHint: true },
      inputSchema: {
        type: "object",
        required: ["file_id", "annotation_id"],
        properties: { file_id: { type: "integer" }, annotation_id: { type: "integer" } },
      },
      handler: async (args) =>
        client.delete(`/files/${requireParam(args, "file_id")}/annotations/${requireParam(args, "annotation_id")}`),
    },
  ];
}
