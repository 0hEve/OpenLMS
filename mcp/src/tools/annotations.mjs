import { omitUndefined, requireParam } from "../helpers.mjs";

const ANNOTATION_TYPES = [
  "highlight",
  "point",
  "area",
  "freetext",
  "strikeout",
  "ink",
  "comment_reply",
];

const CATEGORIES = ["praise", "rubric", "suggestion", "issue", "question"];

async function resolveTargetFile(client, args) {
  let fileId = args.file_id;
  let submissionId = args.submission_id;

  if (!fileId && args.course_id && args.assignment_id) {
    const userId = args.user_id || (await client.getLearner()).id;
    const sub = await client.get(
      `/courses/${args.course_id}/assignments/${args.assignment_id}/submissions/${userId}`,
      { include: ["submission_history"] },
    );
    submissionId = submissionId || sub?.id;
    const attachments = Array.isArray(sub?.attachments) ? sub.attachments : [];
    const target = attachments[args.attachment_index || 0];
    if (!target?.id) {
      throw new Error(
        `No uploaded file attachments found on submission for course ${args.course_id}, assignment ${args.assignment_id}.`,
      );
    }
    fileId = target.id;
  }

  if (!fileId) {
    throw new Error(
      "Provide either file_id, or course_id + assignment_id to automatically target the student's uploaded submission attachment.",
    );
  }

  return { fileId, submissionId };
}

function summarizeAnnotation(a) {
  if (!a) return null;
  return omitUndefined({
    id: a.id,
    attachment_id: a.attachment_id,
    submission_id: a.submission_id,
    annotation_context: a.annotation_context,
    parent_id: a.parent_id,
    annotation_type: a.annotation_type,
    page: a.page,
    color: a.color,
    category: a.geometry?.category,
    rubric_criterion: a.geometry?.rubric_criterion,
    quote: a.geometry?.selectedText,
    contents: a.contents,
    author_name: a.author_name,
    geometry: a.geometry,
    created_at: a.created_at,
  });
}

export function createAnnotationTools(client) {
  return [
    {
      name: "inspect_document",
      description:
        "Extract structured per-page text, line indices, normalized bounding boxes, and the live viewer URL from an uploaded PDF, text, or Office document so you can read it and anchor annotations semantically by quote. Pass either file_id OR course_id + assignment_id (to inspect the learner's uploaded submission file directly).",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          file_id: { type: "integer", description: "OpenLMS attachment/file ID." },
          course_id: {
            type: "integer",
            description: "Optional: resolve file_id from a student submission when paired with assignment_id.",
          },
          assignment_id: {
            type: "integer",
            description: "Optional: resolve file_id from a student submission when paired with course_id.",
          },
          user_id: {
            type: "integer",
            description: "Optional student user ID (defaults to local learner when resolving a submission).",
          },
          submission_id: {
            type: "integer",
            description: "Optional submission ID to scope annotations and viewer session.",
          },
          annotation_context: {
            type: "string",
            description: "Optional Canvadocs annotation_context launch ID for student_annotation assignments.",
          },
          include_words: {
            type: "boolean",
            description: "Include per-word bounding boxes (default false; line-level boxes are always returned).",
          },
        },
      },
      handler: async (args) => {
        const { fileId, submissionId } = await resolveTargetFile(client, args);
        const map = await client.get(
          `/files/${fileId}/document_map`,
          omitUndefined({
            submission_id: submissionId,
            annotation_context: args.annotation_context,
            include_words: args.include_words,
          }),
        );
        return {
          ...map,
          submission_id: submissionId || null,
          full_viewer_url: map.viewer_url ? `${client.baseUrl}${map.viewer_url}` : null,
        };
      },
    },

    {
      name: "list_document_annotations",
      description:
        "List all active annotations and threaded learner/faculty replies on a document or submission attachment.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          file_id: { type: "integer" },
          course_id: { type: "integer" },
          assignment_id: { type: "integer" },
          user_id: { type: "integer" },
          submission_id: { type: "integer" },
          annotation_context: { type: "string" },
        },
      },
      handler: async (args) => {
        const { fileId, submissionId } = await resolveTargetFile(client, args);
        const list = await client.get(
          `/files/${fileId}/annotations`,
          omitUndefined({
            submission_id: submissionId,
            annotation_context: args.annotation_context,
          }),
        );
        const annotations = Array.isArray(list) ? list : [];
        return {
          file_id: fileId,
          submission_id: submissionId || null,
          count: annotations.length,
          annotations: annotations.map(summarizeAnnotation),
        };
      },
    },

    {
      name: "annotate_document",
      description:
        "Create a single agent-steered annotation on a PDF or document. Preferred usage: pass `quote` (exact text snippet from inspect_document) instead of manual coordinates—OpenLMS automatically computes exact normalized bounding boxes on the PDF! Also supports threaded replies (`annotation_type='comment_reply'` + `parent_id`) and optional category/rubric badges.",
      inputSchema: {
        type: "object",
        required: ["annotation_type"],
        properties: {
          file_id: { type: "integer" },
          course_id: { type: "integer" },
          assignment_id: { type: "integer" },
          user_id: { type: "integer" },
          submission_id: { type: "integer" },
          annotation_context: { type: "string" },
          annotation_type: { type: "string", enum: ANNOTATION_TYPES },
          quote: {
            type: "string",
            description:
              "Exact phrase or passage from the document to anchor this annotation to (resolved automatically to PDF coordinates).",
          },
          page: {
            type: "integer",
            description: "Optional 0-indexed page number (auto-detected from quote if omitted).",
          },
          occurrence: {
            type: "integer",
            description: "1-indexed occurrence when quote appears multiple times (default: 1).",
          },
          contents: {
            type: "string",
            description: "Feedback comment, explanation, or inline freetext body.",
          },
          category: {
            type: "string",
            enum: CATEGORIES,
            description: "Semantic feedback badge (auto-selects color if color is omitted).",
          },
          rubric_criterion: {
            type: "string",
            description: "Optional rubric criterion name linked to this annotation.",
          },
          color: {
            type: "string",
            description: "Optional #RRGGBB hex color override.",
          },
          parent_id: {
            type: "integer",
            description: "Required when annotation_type='comment_reply'.",
          },
          geometry: {
            type: "object",
            description: "Optional explicit normalized (0..1) geometry override when not anchoring by quote.",
          },
        },
      },
      handler: async (args) => {
        const { fileId, submissionId } = await resolveTargetFile(client, args);
        const annotationType = requireParam(args, "annotation_type");
        const created = await client.post(
          `/files/${fileId}/annotations`,
          omitUndefined({
            submission_id: submissionId,
            annotation_context: args.annotation_context,
            annotation_type: annotationType,
            quote: args.quote,
            page: args.page,
            occurrence: args.occurrence,
            contents: args.contents,
            category: args.category,
            rubric_criterion: args.rubric_criterion,
            color: args.color,
            parent_id: args.parent_id,
            geometry: args.geometry,
          }),
        );
        return { annotation: summarizeAnnotation(created) };
      },
    },

    {
      name: "batch_annotate_document",
      description:
        "Apply a complete set of AI Faculty annotations to a PDF/document in a single atomic call (e.g., an entire rubric grading pass). Each item can anchor semantically by `quote` without computing coordinates. Set `replace_mine=true` to cleanly replace your previous annotations on a re-grade.",
      inputSchema: {
        type: "object",
        required: ["annotations"],
        properties: {
          file_id: { type: "integer" },
          course_id: { type: "integer" },
          assignment_id: { type: "integer" },
          user_id: { type: "integer" },
          submission_id: { type: "integer" },
          annotation_context: { type: "string" },
          replace_mine: {
            type: "boolean",
            description: "If true, soft-deletes your prior top-level annotations on this document scope before inserting the new batch.",
          },
          annotations: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              required: ["annotation_type"],
              properties: {
                annotation_type: { type: "string", enum: ANNOTATION_TYPES },
                quote: { type: "string" },
                page: { type: "integer" },
                occurrence: { type: "integer" },
                contents: { type: "string" },
                category: { type: "string", enum: CATEGORIES },
                rubric_criterion: { type: "string" },
                color: { type: "string" },
                parent_id: { type: "integer" },
                geometry: { type: "object" },
              },
            },
          },
        },
      },
      handler: async (args) => {
        const { fileId, submissionId } = await resolveTargetFile(client, args);
        const items = requireParam(args, "annotations");
        const result = await client.post(
          `/files/${fileId}/annotations/batch`,
          omitUndefined({
            submission_id: submissionId,
            annotation_context: args.annotation_context,
            replace_mine: args.replace_mine,
            annotations: items,
          }),
        );
        return {
          file_id: fileId,
          submission_id: submissionId || null,
          created_count: result.created_count,
          warnings: result.warnings || [],
          viewer_url: result.viewer_url ? `${client.baseUrl}${result.viewer_url}` : null,
          annotations: (result.annotations || []).map(summarizeAnnotation),
        };
      },
    },

    {
      name: "update_document_annotation",
      description:
        "Update an existing annotation's comment, category, rubric tag, color, or re-anchor it to a new quote.",
      inputSchema: {
        type: "object",
        required: ["file_id", "annotation_id"],
        properties: {
          file_id: { type: "integer" },
          annotation_id: { type: "integer" },
          contents: { type: "string" },
          category: { type: "string", enum: CATEGORIES },
          rubric_criterion: { type: "string" },
          color: { type: "string" },
          quote: { type: "string" },
          page: { type: "integer" },
          occurrence: { type: "integer" },
          geometry: { type: "object" },
        },
      },
      handler: async (args) => {
        const fileId = requireParam(args, "file_id");
        const annotationId = requireParam(args, "annotation_id");
        const updated = await client.patch(
          `/files/${fileId}/annotations/${annotationId}`,
          omitUndefined({
            contents: args.contents,
            category: args.category,
            rubric_criterion: args.rubric_criterion,
            color: args.color,
            quote: args.quote,
            page: args.page,
            occurrence: args.occurrence,
            geometry: args.geometry,
          }),
        );
        return { annotation: summarizeAnnotation(updated) };
      },
    },

    {
      name: "delete_document_annotation",
      description: "Delete an annotation (and its replies) from a document.",
      inputSchema: {
        type: "object",
        required: ["file_id", "annotation_id"],
        properties: {
          file_id: { type: "integer" },
          annotation_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const fileId = requireParam(args, "file_id");
        const annotationId = requireParam(args, "annotation_id");
        return client.delete(`/files/${fileId}/annotations/${annotationId}`);
      },
    },
  ];
}
