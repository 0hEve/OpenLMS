# frozen_string_literal: true

# Local stand-in for Instructure's hosted DocViewer. Canvas preview surfaces
# reach it through /api/v1/canvadoc_session, which redirects to a signed
# session URL here. Learners read the document and the AI faculty's
# annotations, and can reply to them; markup itself comes from agents through
# DocumentAnnotationsApiController.
class OpenlmsDocviewerController < ApplicationController
  PDFJS_ASSETS = %w[pdf.min.mjs pdf.worker.min.mjs].freeze

  skip_before_action :require_user
  skip_after_action :verify_same_origin_request, only: %i[asset content]
  before_action :load_session, except: :asset

  def token_auth_allowed?
    true
  end

  def asset
    name = params[:asset].to_s
    path = Openlms::Docviewer.pdfjs_dir.join(name)
    return head :not_found unless PDFJS_ASSETS.include?(name) && File.file?(path)

    expires_in 1.day, public: true
    send_file path, type: "application/javascript; charset=utf-8", disposition: "inline"
  end

  def show
    # layout=panel renders only the feedback list, for Canvas's comment column.
    @panel = @enable_annotations && params[:layout] == "panel"
    @viewer_config = {
      layout: @panel ? "panel" : "document",
      name: @attachment.display_name,
      renderer: Openlms::Docviewer.renderer_for(@attachment.content_type),
      contentUrl: openlms_docviewer_content_path(token: params[:token]),
      downloadUrl: openlms_docviewer_download_path(token: params[:token]),
      annotationsUrl: (openlms_docviewer_annotations_path(token: params[:token]) if @enable_annotations),
      pdfjsUrl: openlms_docviewer_asset_path(asset: "pdf.min.mjs"),
      pdfjsWorkerUrl: openlms_docviewer_asset_path(asset: "pdf.worker.min.mjs"),
      canReply: can_reply?
    }
    render template: "openlms_docviewer/show", layout: false
  end

  def content
    response.headers["X-Content-Type-Options"] = "nosniff"
    if Openlms::Docviewer.renderer_for(@attachment.content_type) == :office_html &&
       (html = Openlms::Docviewer.convert_to_html(@attachment))
      return render html: html.html_safe, content_type: "text/html; charset=utf-8", layout: false # rubocop:disable Rails/OutputSafety
    end

    send_attachment("inline")
  end

  def download
    send_attachment("attachment")
  end

  def annotations_index
    annotations = scoped_annotations.preload(:user).order(:page, :created_at, :id)
    render json: { annotations: annotations.map { |a| viewer_json(a) } }
  end

  # Learners only add replies to existing threads.
  def annotations_create
    return render json: { error: "Replies are turned off for this document" }, status: :forbidden unless can_reply?

    parent = scoped_annotations.top_level.find_by(id: params[:parent_id])
    return render json: { error: "Comment not found" }, status: :not_found unless parent

    reply = DocumentAnnotation.create(annotation_type: "comment_reply", parent:, user: @viewer_user, contents: params[:contents].to_s)
    if reply.persisted?
      render json: { annotation: viewer_json(reply) }, status: :created
    else
      render json: { error: reply.errors.full_messages.to_sentence }, status: :unprocessable_content
    end
  end

  def annotations_destroy
    annotation = scoped_annotations.find_by(id: params[:id])
    return render json: { error: "Comment not found" }, status: :not_found unless annotation
    return render json: { error: "Forbidden" }, status: :forbidden unless can_reply? && annotation.editable_by?(@viewer_user, can_moderate: @can_moderate)

    annotation.soft_delete!
    render json: { deleted: true, id: annotation.id }
  end

  private

  def load_session
    payload = Openlms::Docviewer.verify_session(params[:token])
    return render plain: "Invalid or expired document viewer session", status: :unauthorized unless payload

    @attachment = Attachment.not_deleted.find_by(id: payload["attachment_id"])
    return render plain: "Document not found", status: :not_found unless @attachment

    if payload["user_id"].present?
      return render plain: "Unauthorized", status: :unauthorized if @current_user && @current_user.id != payload["user_id"]

      @viewer_user = @current_user || User.find_by(id: payload["user_id"])
    else
      @viewer_user = @current_user
    end

    @submission_id = payload["submission_id"]
    @annotation_context = payload["annotation_context"].presence
    @enable_annotations = !!payload["enable_annotations"]
    @read_only = !!payload["read_only"]
    @can_moderate = !!payload["can_moderate"]
    @anonymous_instructor_annotations = !!payload["anonymous_instructor_annotations"]
  end

  def can_reply?
    @enable_annotations && !@read_only && @viewer_user.present?
  end

  def scoped_annotations
    DocumentAnnotation.for_document_scope(attachment_id: @attachment.id, submission_id: @submission_id, annotation_context: @annotation_context)
  end

  def viewer_json(annotation)
    anonymize = @anonymous_instructor_annotations && annotation.user_id != @viewer_user&.id
    annotation.as_viewer_json(current_user: @viewer_user, can_moderate: @can_moderate, anonymize_author: anonymize)
  end

  def send_attachment(disposition)
    data = +""
    @attachment.open { |chunk| data << chunk }
    send_data data,
              filename: @attachment.filename.presence || @attachment.display_name,
              type: @attachment.content_type.presence || "application/octet-stream",
              disposition:
  rescue => e
    Rails.logger.warn("[openlms_docviewer] failed reading attachment #{@attachment.id}: #{e.message}")
    render plain: "File content not found", status: :not_found
  end
end
