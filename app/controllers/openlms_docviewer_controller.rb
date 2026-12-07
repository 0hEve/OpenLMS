# frozen_string_literal: true

require "open3"

class OpenlmsDocviewerController < ApplicationController
  skip_before_action :require_user
  skip_after_action :verify_same_origin_request, only: %i[asset content]
  before_action :load_docviewer_session, except: %i[asset simulator simulator_run_tool]

  ALLOWED_PDFJS_ASSETS = {
    "pdf.min.mjs" => "application/javascript; charset=utf-8",
    "pdf.worker.min.mjs" => "application/javascript; charset=utf-8"
  }.freeze

  SIMULATOR_ALLOWED_TOOLS = %w[
    inspect_document
    list_document_annotations
    annotate_document
    batch_annotate_document
    update_document_annotation
    delete_document_annotation
    list_courses
    list_assignments
    list_submissions
    get_submission
    grade_submission
    list_files
  ].freeze

  def token_auth_allowed?
    true
  end

  def simulator
    return head :not_found unless Rails.env.development? || Rails.env.test?

    @documents = load_simulator_documents
    selected_id = params[:file_id].presence&.to_i
    selected_sub_id = params[:submission_id].presence&.to_i
    @selected_doc = @documents.find do |d|
      if selected_id
        d[:file_id] == selected_id && (selected_sub_id.nil? || d[:submission_id] == selected_sub_id)
      else
        d[:submission_id].present?
      end
    end || @documents.first

    @simulator_config = {
      documents: @documents,
      selected: @selected_doc,
      runToolUrl: openlms_docviewer_simulator_run_tool_path,
      allowedTools: SIMULATOR_ALLOWED_TOOLS
    }

    render template: "openlms_docviewer/simulator", layout: false
  end

  def simulator_run_tool
    return head :not_found unless Rails.env.development? || Rails.env.test?

    tool_name = params[:tool_name].to_s
    unless SIMULATOR_ALLOWED_TOOLS.include?(tool_name)
      return render json: { error: "Unsupported tool: #{tool_name}" }, status: :bad_request
    end

    arguments = params[:arguments].is_a?(ActionController::Parameters) ? params[:arguments].to_unsafe_h : (params[:arguments] || {})
    mcp_bin = Rails.root.join("mcp/bin/openlms-mcp").to_s
    return render json: { error: "MCP server binary not found at #{mcp_bin}" }, status: :internal_server_error unless File.exist?(mcp_bin)

    rpc_requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "openlms-docviewer-simulator", version: "1.0.0" }
        }
      },
      {
        jsonrpc: "2.0",
        method: "notifications/initialized"
      },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: tool_name,
          arguments:
        }
      }
    ]

    stdin_data = "#{rpc_requests.map { |r| JSON.generate(r) }.join("\n")}\n"
    env = {
      "OPENLMS_URL" => request.base_url,
      "OPENLMS_HOME" => ENV.fetch("OPENLMS_HOME", File.expand_path("~/Library/Application Support/OpenLMS"))
    }

    stdout, stderr, status = Open3.capture3(env, "node", mcp_bin, stdin_data:)
    responses = stdout.lines.filter_map do |line|
      JSON.parse(line)
    rescue JSON::ParserError
      nil
    end
    tool_response = responses.find { |r| r["id"] == 2 }

    unless tool_response
      return render json: {
        error: "MCP process did not return a tool response",
        exit_status: status.exitstatus,
        stderr: stderr.to_s.truncate(1000)
      }, status: :bad_gateway
    end

    text_payload = tool_response.dig("result", "content", 0, "text")
    parsed_result = begin
      JSON.parse(text_payload)
    rescue StandardError
      text_payload
    end

    render json: {
      request: rpc_requests.last,
      mcp_response: tool_response,
      is_error: !!tool_response.dig("result", "isError"),
      result: parsed_result
    }
  end

  def asset
    name = params[:asset].to_s
    content_type = ALLOWED_PDFJS_ASSETS[name]
    return head :not_found unless content_type

    path = Openlms::Docviewer.pdfjs_dir.join(name)
    return head :not_found unless File.file?(path)

    expires_in 1.day, public: true
    send_file path, type: content_type, disposition: "inline"
  end

  def show
    @viewer_config = {
      sessionToken: params[:token],
      attachmentId: @attachment.id,
      displayName: @attachment.display_name,
      contentType: @attachment.content_type,
      fileSize: @attachment.readable_size,
      renderer: Openlms::Docviewer.renderer_for(@attachment.content_type).to_s,
      contentUrl: openlms_docviewer_content_path(token: params[:token]),
      downloadUrl: openlms_docviewer_download_path(token: params[:token]),
      annotationsUrl: openlms_docviewer_annotations_path(token: params[:token]),
      pdfjsUrl: openlms_docviewer_asset_path(asset: "pdf.min.mjs"),
      pdfjsWorkerUrl: openlms_docviewer_asset_path(asset: "pdf.worker.min.mjs"),
      enableAnnotations: @enable_annotations,
      readOnly: @read_only,
      canAnnotate: @enable_annotations && !@read_only && @viewer_user.present? && (@can_moderate || @annotation_context.present?),
      canReply: @enable_annotations && !@read_only && @viewer_user.present?,
      canModerate: @can_moderate,
      currentUser: if @viewer_user
                     {
                       id: @viewer_user.id,
                       name: @viewer_user.short_name.presence || @viewer_user.name
                     }
                   else
                     nil
                   end,
      colorPalette: DocumentAnnotation::COLOR_PALETTE,
      categoryColors: Openlms::DocumentTextExtractor::CATEGORY_COLORS
    }

    render template: "openlms_docviewer/show", layout: false
  end

  def content
    renderer = Openlms::Docviewer.renderer_for(@attachment.content_type)
    response.headers["X-Content-Type-Options"] = "nosniff"

    if renderer == :office_html
      html = Openlms::Docviewer.convert_to_html(@attachment)
      if html
        return render html: html.html_safe, content_type: "text/html; charset=utf-8", layout: false # rubocop:disable Rails/OutputSafety
      end
    end

    data = read_attachment_bytes(@attachment)
    return render plain: "File content not found", status: :not_found unless data

    mime = @attachment.content_type.presence || "application/octet-stream"
    send_data data,
              filename: @attachment.filename.presence || @attachment.display_name,
              type: mime,
              disposition: "inline"
  end

  def download
    data = read_attachment_bytes(@attachment)
    return render plain: "File content not found", status: :not_found unless data

    mime = @attachment.content_type.presence || "application/octet-stream"
    send_data data,
              filename: @attachment.filename.presence || @attachment.display_name,
              type: mime,
              disposition: "attachment"
  end

  def annotations_index
    annotations = scoped_annotations.preload(:user).order(:page, :created_at, :id)
    render json: {
      annotations: annotations.map { |ann| serialize_annotation(ann) }
    }
  end

  def annotations_create
    return render json: { error: "Annotations are disabled or read-only" }, status: :forbidden unless can_annotate?

    attrs = annotation_params
    parent = nil
    if attrs[:annotation_type] == "comment_reply"
      parent = scoped_annotations.find_by(id: attrs[:parent_id])
      return render json: { error: "Parent annotation not found" }, status: :not_found unless parent
    end

    annotation = DocumentAnnotation.new(
      attachment: @attachment,
      submission_id: @submission_id,
      annotation_context: @annotation_context,
      user: @viewer_user,
      parent:,
      annotation_type: attrs[:annotation_type],
      page: attrs[:page] || 0,
      color: attrs[:color],
      contents: attrs[:contents],
      geometry: attrs[:geometry] || {}
    )

    if annotation.save
      render json: { annotation: serialize_annotation(annotation) }, status: :created
    else
      render json: { error: annotation.errors.full_messages.to_sentence }, status: :unprocessable_content
    end
  end

  def annotations_update
    return render json: { error: "Annotations are disabled or read-only" }, status: :forbidden unless can_annotate?

    annotation = scoped_annotations.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless annotation
    return render json: { error: "Forbidden" }, status: :forbidden unless annotation.editable_by?(@viewer_user, can_moderate: @can_moderate)

    update_attrs = {}
    update_attrs[:contents] = params[:contents] if params.key?(:contents)
    update_attrs[:color] = params[:color] if params.key?(:color)
    update_attrs[:geometry] = normalized_geometry(params[:geometry]) if params.key?(:geometry)

    if annotation.update(update_attrs)
      render json: { annotation: serialize_annotation(annotation) }
    else
      render json: { error: annotation.errors.full_messages.to_sentence }, status: :unprocessable_content
    end
  end

  def annotations_destroy
    return render json: { error: "Annotations are disabled or read-only" }, status: :forbidden unless can_annotate?

    annotation = scoped_annotations.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless annotation
    return render json: { error: "Forbidden" }, status: :forbidden unless annotation.editable_by?(@viewer_user, can_moderate: @can_moderate)

    annotation.soft_delete!
    render json: { deleted: true, id: annotation.id }
  end

  private

  def load_docviewer_session
    payload = Openlms::Docviewer.verify_session(params[:token])
    unless payload
      return render plain: "Invalid or expired document viewer session", status: :unauthorized
    end

    @session_payload = payload
    @attachment = Attachment.not_deleted.find_by(id: payload["attachment_id"])
    unless @attachment
      return render plain: "Document not found", status: :not_found
    end

    session_user_id = payload["user_id"]
    if session_user_id.present?
      if @current_user && @current_user.id != session_user_id
        return render plain: "Unauthorized", status: :unauthorized
      end

      @viewer_user = @current_user || User.find_by(id: session_user_id)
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

  def can_annotate?
    @enable_annotations && !@read_only && @viewer_user.present?
  end

  def scoped_annotations
    DocumentAnnotation.for_document_scope(
      attachment_id: @attachment.id,
      submission_id: @submission_id,
      annotation_context: @annotation_context
    )
  end

  def serialize_annotation(annotation)
    anonymize = @anonymous_instructor_annotations && @viewer_user && annotation.user_id != @viewer_user.id
    annotation.as_viewer_json(
      current_user: @viewer_user,
      can_moderate: @can_moderate,
      anonymize_author: anonymize
    )
  end

  def annotation_params
    {
      annotation_type: params[:annotation_type].to_s,
      page: params[:page].to_i,
      color: params[:color].presence,
      contents: params[:contents].to_s,
      parent_id: params[:parent_id].presence,
      geometry: normalized_geometry(params[:geometry])
    }
  end

  def normalized_geometry(raw)
    case raw
    when ActionController::Parameters
      raw.to_unsafe_h
    when Hash
      raw
    else
      {}
    end
  end

  def read_attachment_bytes(attachment)
    buffer = +""
    attachment.open { |chunk| buffer << chunk }
    buffer
  rescue => e
    Rails.logger.warn("[openlms_docviewer] failed reading attachment #{attachment.id}: #{e.message}")
    nil
  end

  def load_simulator_documents
    viewer_user = @current_user || User.active.first
    docs = []

    Submission.active.where.not(attachment_ids: [nil, ""]).preload(:assignment, :user).order(updated_at: :desc).limit(20).each do |sub|
      course = sub.assignment&.course
      next if course.nil? || course.deleted?

      sub.attachments.not_deleted.each do |att|
        next unless att.canvadocable?

        token = Openlms::Docviewer.sign_session(
          "attachment_id" => att.id,
          "user_id" => viewer_user&.id,
          "submission_id" => sub.id,
          "annotation_context" => nil,
          "enable_annotations" => true,
          "read_only" => false,
          "can_moderate" => false,
          "enrollment_type" => "student",
          "anonymous_instructor_annotations" => false
        )
        docs << {
          label: "[Submission] #{course.name} — #{sub.assignment.title}: #{att.display_name}",
          kind: "submission",
          course_id: course.id,
          course_name: course.name,
          assignment_id: sub.assignment_id,
          assignment_title: sub.assignment.title,
          submission_id: sub.id,
          file_id: att.id,
          display_name: att.display_name,
          content_type: att.content_type,
          viewer_url: openlms_docviewer_session_path(token:),
          canvas_url: "/courses/#{course.id}/assignments/#{sub.assignment_id}/submissions/#{sub.user_id}"
        }
      end
    end

    Attachment.not_deleted.where(context_type: "Course").order(id: :desc).limit(25).each do |att|
      next unless att.canvadocable?

      course = Course.find_by(id: att.context_id)
      next if course.nil? || course.deleted?

      token = Openlms::Docviewer.sign_session(
        "attachment_id" => att.id,
        "user_id" => viewer_user&.id,
        "submission_id" => nil,
        "annotation_context" => nil,
        "enable_annotations" => true,
        "read_only" => false,
        "can_moderate" => false,
        "enrollment_type" => "student",
        "anonymous_instructor_annotations" => false
      )
      docs << {
        label: "[Course File] #{course.name}: #{att.display_name}",
        kind: "course_file",
        course_id: course.id,
        course_name: course.name,
        assignment_id: nil,
        assignment_title: nil,
        submission_id: nil,
        file_id: att.id,
        display_name: att.display_name,
        content_type: att.content_type,
        viewer_url: openlms_docviewer_session_path(token:),
        canvas_url: "/courses/#{course.id}/files/#{att.id}"
      }
    end

    docs
  end
end
