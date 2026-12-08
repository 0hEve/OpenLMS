import path from "node:path";
import { omitUndefined, requireParam } from "../helpers.mjs";
import { guessContentType, readCheckedFile, safeFilename, writeNewFile } from "../local-files.mjs";

const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

function summarizeFile(f) {
  if (!f) return null;
  return omitUndefined({
    id: f.id,
    folder_id: f.folder_id,
    display_name: f.display_name,
    filename: f.filename,
    content_type: f["content-type"] || f.content_type,
    size: f.size,
    url: f.url,
    hidden: f.hidden || undefined,
    locked: f.locked || undefined,
    unlock_at: f.unlock_at || undefined,
    lock_at: f.lock_at || undefined,
    created_at: f.created_at,
    updated_at: f.updated_at,
  });
}

const VISIBILITY = {
  hidden: { type: "boolean", description: "Hide from the learner's Files list (still reachable through links and modules)." },
  locked: { type: "boolean", description: "Lock the file so the learner cannot open it." },
  unlock_at: { type: "string", description: "ISO 8601 time the file becomes available. Use for material authored ahead of the learner." },
  lock_at: { type: "string", description: "ISO 8601 time the file locks again." },
};

function visibilityChanges(args) {
  return omitUndefined({ hidden: args.hidden, locked: args.locked, unlock_at: args.unlock_at, lock_at: args.lock_at });
}

function integerId(value, name) {
  if (value == null || !/^[1-9]\d*$/.test(String(value))) throw new Error(`${name} must be a positive integer`);
  return String(value);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/**
 * Put one link to `file` in an assignment description or page body, keyed by
 * filename, replacing the previous link for the same file on republish.
 */
export function withFileLink(html, { courseId, file, linkText }) {
  // Only & and " are escaped in the key: Canvas's HTML sanitizer writes other
  // characters (like ') back unescaped, and the key must match on republish.
  const key = String(file.display_name).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const href = `/courses/${courseId}/files/${file.id}`;
  const link =
    `<p data-openlms-file="${key}"><a class="instructure_file_link" href="${href}?wrap=1" ` +
    `data-api-endpoint="/api/v1/courses/${courseId}/files/${file.id}" data-api-returntype="File" title="${key}">` +
    `${escapeHtml(linkText || file.display_name)}</a></p>`;
  const pattern = new RegExp(`<p data-openlms-file="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">[\\s\\S]*?</p>`);
  const body = html || "";
  return pattern.test(body) ? body.replace(pattern, () => link) : `${body}${body ? "\n" : ""}${link}`;
}

async function attachLink(client, courseId, attachTo, file, linkText) {
  if (attachTo.assignment_id != null) {
    const assignmentId = integerId(attachTo.assignment_id, "attach_to.assignment_id");
    const assignment = await client.get(`/courses/${courseId}/assignments/${assignmentId}`);
    const description = withFileLink(assignment.description, { courseId, file, linkText });
    await client.put(`/courses/${courseId}/assignments/${assignmentId}`, { assignment: { description } });
    return { assignment_id: Number(assignmentId) };
  }
  if (attachTo.page_url != null) {
    const pageUrl = String(attachTo.page_url);
    if (!pageUrl || pageUrl === "." || pageUrl === "..") throw new Error("Invalid attach_to.page_url");
    const encoded = encodeURIComponent(pageUrl);
    const page = await client.get(`/courses/${courseId}/pages/${encoded}`);
    const body = withFileLink(page.body, { courseId, file, linkText });
    await client.put(`/courses/${courseId}/pages/${encoded}`, { wiki_page: { body } });
    return { page_url: pageUrl };
  }
  throw new Error("attach_to needs assignment_id or page_url");
}

/** Add `fileId` to a module unless the module already links it. */
async function ensureModuleItem(client, courseId, moduleId, fileId, position) {
  const items = await client.paginate(`/courses/${courseId}/modules/${moduleId}/items`);
  const existing = Array.isArray(items) && items.find((i) => i.type === "File" && Number(i.content_id) === Number(fileId));
  if (existing) return existing;
  return client.post(`/courses/${courseId}/modules/${moduleId}/items`, {
    module_item: omitUndefined({ type: "File", content_id: fileId, position }),
  });
}

async function requireGraded(client, courseId, assignmentId) {
  const learner = await client.getLearner();
  const sub = await client.get(`/courses/${courseId}/assignments/${integerId(assignmentId, "release_after_assignment_id")}/submissions/${learner.id}`);
  // Graded and visible to the learner (Canvas leaves posted_at empty until grades are posted).
  if (sub?.workflow_state !== "graded" || ("posted_at" in sub && !sub.posted_at)) {
    throw new Error(`Solutions for assignment ${assignmentId} stay private until the learner's graded submission is posted (it is ${sub?.workflow_state || "missing"}).`);
  }
}

export function createFileTools(client) {
  return [
    {
      name: "list_files",
      description: "List files uploaded to a course.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          search_term: { type: "string" },
          content_types: { type: "array", items: { type: "string" } },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const files = await client.paginate(
          `/courses/${courseId}/files`,
          omitUndefined({
            search_term: args.search_term,
            content_types: args.content_types,
          }),
        );
        return {
          count: files.length,
          files: files.map(summarizeFile),
        };
      },
    },

    {
      name: "list_folders",
      description: "List a course's file folders (ids for update_file.parent_folder_id; upload_file.folder_path creates folders as needed).",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", required: ["course_id"], properties: { course_id: { type: "integer" } } },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        const folders = await client.paginate(`/courses/${courseId}/folders`);
        return {
          folders: folders.map((f) =>
            omitUndefined({ id: f.id, path: f.full_name, files_count: f.files_count, hidden: f.hidden || undefined, locked: f.locked || undefined }),
          ),
        };
      },
    },

    {
      name: "upload_file",
      description:
        "Publish a file to a course: a build output from your workspace's artifacts/ folder (PDF notes, problem sets, slides, worksheets), a file from the learner's material folders, or inline content. " +
        "Uploading the same filename again replaces the file in place: module links, assignment links and annotations follow the new version. " +
        "Solutions and mark schemes (solution_keys/, or files marked OPENLMS-PRIVATE-SOLUTIONS) are course material too, but publish them on purpose: " +
        "publish_solutions for now (worked examples, self-marking), or release_after_assignment_id to hold them until the learner's work is graded.",
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          file_path: {
            type: "string",
            description: "Local file to upload, e.g. artifacts/build/week1-notes.pdf (relative to your workspace) or an absolute path.",
          },
          filename: {
            type: "string",
            description: "Filename in OpenLMS (required with inline content; optional rename for file_path).",
          },
          content: {
            type: "string",
            description: "Inline file content (UTF-8 text, or base64 if encoding='base64').",
          },
          encoding: {
            type: "string",
            enum: ["utf8", "base64"],
            description: "Encoding of inline content (default: 'utf8').",
          },
          content_type: { type: "string", description: "Optional MIME type override." },
          folder_path: {
            type: "string",
            description: "Optional course subfolder path (e.g., 'readings/week1').",
          },
          module_id: {
            type: "integer",
            description: "Optional module to link the file from (added once; republishing keeps the same item).",
          },
          module_position: { type: "integer" },
          attach_to: {
            type: "object",
            description: "Also link the file from an assignment description or a page body (one link per filename, replaced on republish).",
            properties: {
              assignment_id: { type: "integer" },
              page_url: { type: "string" },
              link_text: { type: "string" },
            },
          },
          ...VISIBILITY,
          publish_solutions: {
            type: "boolean",
            description: "This is a solution or mark scheme and the learner should have it now (worked examples, self-marking, revision).",
          },
          release_after_assignment_id: {
            type: "integer",
            description: "This is a solution or mark scheme: publish it only once the learner's submission to this assignment is graded and posted.",
          },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        if (args.release_after_assignment_id != null) await requireGraded(client, courseId, args.release_after_assignment_id);

        let buffer;
        let filename;
        if (args.file_path) {
          buffer = readCheckedFile(args.file_path, args.file_sha256);
          filename = args.filename || path.basename(args.file_path);
        } else if (args.content !== undefined) {
          if (typeof args.content !== "string") throw new Error("content must be a string");
          filename = requireParam(args, "filename");
          buffer = Buffer.from(args.content, args.encoding === "base64" ? "base64" : "utf8");
        } else {
          throw new Error("Provide either file_path or content + filename.");
        }

        let uploaded = await client.uploadCourseFile(courseId, {
          filename,
          buffer,
          contentType: args.content_type || guessContentType(filename),
          folderPath: args.folder_path,
        });

        const changes = visibilityChanges(args);
        if (uploaded?.id && Object.keys(changes).length) {
          try {
            uploaded = await client.put(`/files/${uploaded.id}`, changes);
          } catch (error) {
            throw new Error(`Uploaded file ${uploaded.id} but could not set its visibility; fix it with update_file: ${error.message}`);
          }
        }

        const moduleItem = args.module_id && uploaded?.id
          ? await ensureModuleItem(client, courseId, args.module_id, uploaded.id, args.module_position)
          : null;
        const linked = args.attach_to && uploaded?.id
          ? await attachLink(client, courseId, args.attach_to, uploaded, args.attach_to.link_text)
          : undefined;

        return omitUndefined({
          file: summarizeFile(uploaded),
          module_item_id: moduleItem?.id,
          linked_from: linked,
        });
      },
    },

    {
      name: "update_file",
      description: "Rename, move, hide, lock or schedule a course file (e.g. unlock_at for material authored ahead).",
      inputSchema: {
        type: "object",
        required: ["course_id", "file_id"],
        properties: {
          course_id: { type: "integer" },
          file_id: { type: "integer" },
          name: { type: "string" },
          parent_folder_id: { type: "integer", description: "Move into this folder (see list_folders)." },
          ...VISIBILITY,
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        // Must belong to this course. An overwritten id resolves to its replacement; act on that one.
        const { id: fileId } = await client.get(`/courses/${courseId}/files/${integerId(requireParam(args, "file_id"), "file_id")}`);
        const changes = omitUndefined({ name: args.name, parent_folder_id: args.parent_folder_id, ...visibilityChanges(args) });
        if (!Object.keys(changes).length) throw new Error("Nothing to change.");
        return { file: summarizeFile(await client.put(`/files/${fileId}`, changes)) };
      },
    },

    {
      name: "download_file",
      description:
        "Copy a course file, or a file the learner submitted, into your workspace (default inbox/) so you can run, compile, unzip or diff it with your own tools. Use inspect_document instead to just read a PDF or document.",
      inputSchema: {
        type: "object",
        required: ["course_id"],
        properties: {
          course_id: { type: "integer" },
          file_id: { type: "integer", description: "A course file. Or pass assignment_id for the learner's submission." },
          assignment_id: { type: "integer" },
          attachment_index: { type: "integer", description: "Which uploaded file on the submission (0-based, default 0)." },
          dest_dir: { type: "string", description: "Workspace folder to save into (default inbox)." },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        let meta;
        if (args.file_id != null) {
          meta = await client.get(`/courses/${courseId}/files/${integerId(args.file_id, "file_id")}`);
        } else if (args.assignment_id != null) {
          const learner = await client.getLearner();
          const sub = await client.get(`/courses/${courseId}/assignments/${integerId(args.assignment_id, "assignment_id")}/submissions/${learner.id}`);
          const files = Array.isArray(sub?.attachments) ? sub.attachments : [];
          meta = files[args.attachment_index || 0];
          if (!meta) throw new Error(`The submission has no uploaded file${files.length ? ` at index ${args.attachment_index}` : ""}.`);
        } else {
          throw new Error("Pass file_id, or assignment_id for the learner's submission.");
        }
        if (!meta?.url) throw new Error("OpenLMS did not return a download URL for this file.");
        const buffer = await client.download(meta.url, { maxBytes: MAX_DOWNLOAD_BYTES });
        const saved = writeNewFile(requireParam(args, "dest_dir"), safeFilename(meta.display_name || meta.filename), buffer);
        return { path: saved, size: buffer.length, content_type: meta["content-type"] || meta.content_type, file_id: meta.id };
      },
    },

    {
      name: "delete_file",
      description: "Delete a file from a course.",
      annotations: { destructiveHint: true },
      inputSchema: {
        type: "object",
        required: ["course_id", "file_id"],
        properties: {
          course_id: { type: "integer" },
          file_id: { type: "integer" },
        },
      },
      handler: async (args) => {
        const courseId = requireParam(args, "course_id");
        // Must belong to this course. An overwritten id resolves to its replacement; act on that one.
        const { id: fileId } = await client.get(`/courses/${courseId}/files/${integerId(requireParam(args, "file_id"), "file_id")}`);
        await client.delete(`/files/${fileId}`);
        return { deleted: true, file_id: Number(fileId) };
      },
    },
  ];
}
