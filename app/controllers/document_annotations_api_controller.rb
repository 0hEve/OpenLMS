# frozen_string_literal: true

# Agent-facing annotation API (used by the Faculty MCP server).
#
#   GET    /api/v1/files/:file_id/annotations      numbered text (include_text) + annotations + viewer_url
#   POST   /api/v1/files/:file_id/annotations      { annotations: [...], replace_mine: } — all or nothing
#   PUT    /api/v1/files/:file_id/annotations/:id  edit comment/badges or re-anchor
#   DELETE /api/v1/files/:file_id/annotations/:id
#
# Scope with submission_id (and annotation_context for student-annotation
# assignments). Pages and lines are 1-indexed. Anchor with `quote` (exact
# text), `line` + `page`, or explicit 0..1 `geometry` for images.
class DocumentAnnotationsApiController < ApplicationController
  include AttachmentHelper

  ANCHORED_TYPES = (DocumentAnnotation::ANNOTATION_TYPES - ["comment_reply"]).freeze

  class SpecError < StandardError
    attr_reader :suggestions

    def initialize(message, suggestions = [])
      super(message)
      @suggestions = suggestions
    end
  end

  before_action :require_user
  before_action :load_attachment
  before_action :load_scope, only: %i[index create]
  before_action :load_annotation, only: %i[update destroy]
  # Markup is the AI faculty's job; learners only reply, through the viewer session.
  before_action :require_faculty, except: :index

  def index
    json = {
      file: { id: @attachment.id, name: @attachment.display_name, content_type: @attachment.content_type },
      submission_id: @submission&.id,
      viewer_url:,
      annotations: scoped_annotations.top_level.preload(:user, replies: :user).order(:page, :created_at, :id).map(&:as_agent_json)
    }
    if value_to_boolean(params[:include_text])
      json[:pages] = Openlms::DocumentTextExtractor.numbered_pages(document)
      json[:anchoring] = document[:positioned] ? "quote or page+line" : "quote (no page layout; text renders as one page)"
      json[:anchoring] = "geometry only (no text layer)" if json[:pages].empty?
    end
    render json:
  end

  def create
    specs = Array(params[:annotations])
    return render json: { error: "annotations must be a non-empty array" }, status: :bad_request if specs.empty?

    errors = []
    built = specs.each_with_index.filter_map do |spec, index|
      build_annotation(spec)
    rescue SpecError => e
      errors << { index:, error: e.message, suggestions: e.suggestions.presence }.compact
      nil
    end
    return render_spec_errors(errors) if errors.any?

    DocumentAnnotation.transaction do
      if value_to_boolean(params[:replace_mine])
        scoped_annotations.top_level.where(user: @current_user).find_each(&:soft_delete!)
      end
      built.each(&:save!)
    end
    render json: { created: built.map(&:as_agent_json), viewer_url: }, status: :created
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: "Nothing was saved: #{e.record.errors.full_messages.to_sentence}" }, status: :unprocessable_content
  end

  def update
    attrs = params.slice(:comment, :color).permit(:comment, :color).to_h.transform_keys { |k| (k == "comment") ? "contents" : k }
    geometry = @annotation.geometry.deep_dup
    if anchor_given?(params)
      hit = locate!(params)
      attrs[:page] = hit[:page]
      geometry = Openlms::DocumentTextExtractor.geometry_for(@annotation.annotation_type, hit)
                                               .merge(geometry.slice("category", "rubric_criterion"))
    end
    %w[category rubric_criterion].each { |key| geometry[key] = params[key].presence if params.key?(key) }
    if params[:category].present? && params[:color].blank?
      attrs[:color] = Openlms::DocumentTextExtractor.default_color(@annotation.annotation_type, params[:category])
    end
    attrs[:geometry] = geometry.compact

    if @annotation.update(attrs)
      render json: @annotation.as_agent_json
    else
      render json: { error: @annotation.errors.full_messages.to_sentence }, status: :unprocessable_content
    end
  rescue SpecError => e
    render_spec_errors([{ error: e.message, suggestions: e.suggestions.presence }.compact])
  end

  def destroy
    @annotation.soft_delete!
    render json: { deleted: true, id: @annotation.id }
  end

  private

  def build_annotation(spec)
    spec = ActionController::Parameters.new(spec.to_h) unless spec.respond_to?(:permit)
    type = spec[:reply_to].present? ? "comment_reply" : (spec[:type].presence || "highlight").to_s
    raise SpecError, "type must be one of #{ANCHORED_TYPES.join(", ")} (or pass reply_to)" unless DocumentAnnotation::ANNOTATION_TYPES.include?(type)

    attrs = { attachment: @attachment,
              submission: @submission,
              annotation_context: @annotation_context_id,
              user: @current_user,
              annotation_type: type,
              contents: spec[:comment].to_s }

    if type == "comment_reply"
      attrs[:parent] = scoped_annotations.top_level.find_by(id: spec[:reply_to]) || raise(SpecError, "reply_to #{spec[:reply_to]} is not an annotation on this document")
      return DocumentAnnotation.new(attrs)
    end

    if anchor_given?(spec)
      hit = locate!(spec)
      attrs[:page] = hit[:page]
      geometry = Openlms::DocumentTextExtractor.geometry_for(type, hit)
    elsif spec[:geometry].present?
      attrs[:page] = [spec[:page].to_i - 1, 0].max
      geometry = spec[:geometry].respond_to?(:to_unsafe_h) ? spec[:geometry].to_unsafe_h : spec[:geometry].to_h
    else
      raise SpecError, "anchor it with quote, page + line, or geometry"
    end

    category = spec[:category].presence
    geometry.merge!("category" => category, "rubric_criterion" => spec[:rubric_criterion].presence).compact!
    attrs[:geometry] = geometry
    attrs[:color] = spec[:color].presence || Openlms::DocumentTextExtractor.default_color(type, category)
    DocumentAnnotation.new(attrs)
  end

  def anchor_given?(spec)
    spec[:quote].present? || spec[:line].present?
  end

  def locate!(spec)
    page = spec[:page].present? ? spec[:page].to_i - 1 : nil
    line = spec[:line].presence&.to_i
    raise SpecError, "line needs a page" if line && page.nil?

    hit = Openlms::DocumentTextExtractor.locate(document, quote: spec[:quote], page:, line:, occurrence: spec[:occurrence] || 1)
    return hit if hit

    if line
      raise SpecError, "page #{page + 1} has no line #{line}"
    elsif document[:pages].empty?
      raise SpecError, "this file has no extractable text; anchor with geometry instead"
    else
      raise SpecError.new("quote not found: #{spec[:quote].to_s.truncate(80).inspect}",
                          Openlms::DocumentTextExtractor.suggestions(document, spec[:quote]))
    end
  end

  def render_spec_errors(errors)
    summary = errors.map do |e|
      hint = e[:suggestions]&.map { |s| "p#{s[:page]} L#{s[:line]}: #{s[:text].truncate(70)}" }&.join(" | ")
      [e[:index] && "annotations[#{e[:index]}]", e[:error], hint && "closest lines: #{hint}"].compact.join(": ")
    end
    render json: { error: "Nothing was saved. #{summary.join("; ")}", details: errors }, status: :unprocessable_content
  end

  def document
    @document ||= Openlms::DocumentTextExtractor.extract(@attachment)
  end

  # A read-only preview link an agent can hand to a person: not tied to the
  # agent's user (OpenLMS runs the browser as the learner), so no replies.
  def viewer_url
    token = Openlms::Docviewer.sign_session(
      "attachment_id" => @attachment.id,
      "submission_id" => @submission&.id,
      "annotation_context" => @annotation_context_id,
      "enable_annotations" => true,
      "read_only" => true
    )
    "#{request.base_url}#{openlms_docviewer_session_path(token:)}"
  end

  def load_attachment
    @attachment = Attachment.not_deleted.find_by(id: params[:file_id])
    return render json: { error: "File not found" }, status: :not_found unless @attachment

    unless access_allowed(attachment: @attachment, user: @current_user, access_type: :read, no_error_on_failure: true)
      render json: { error: "Unauthorized" }, status: :unauthorized
    end
  end

  def load_scope
    authorize_scope(params[:submission_id].presence, params[:annotation_context].presence, (action_name == "index") ? :read : :annotate)
  end

  def load_annotation
    @annotation = @attachment.document_annotations.active.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless @annotation
    return unless authorize_scope(@annotation.submission_id, @annotation.annotation_context, :annotate)

    render json: { error: "Forbidden" }, status: :forbidden unless @annotation.editable_by?(@current_user, can_moderate: can_moderate?)
  end

  def authorize_scope(submission_id, annotation_context_id, right)
    @annotation_context_id = annotation_context_id
    if submission_id
      @submission = Submission.active.preload(:assignment).find_by(id: submission_id)
      return deny(:not_found, "Submission not found") unless @submission && submission_file?(@submission)
      return deny(:forbidden, "Forbidden") unless @submission.grants_right?(@current_user, :read)
    end

    if @annotation_context_id
      context = CanvadocsAnnotationContext.where(attachment: @attachment, launch_id: @annotation_context_id)
      context = context.where(submission: @submission) if @submission
      context = context.first
      return deny(:not_found, "Annotation context not found") unless context
      return deny(:forbidden, "Forbidden") unless context.grants_right?(@current_user, right)

      @submission ||= context.submission
    elsif @submission&.assignment&.annotatable_attachment_id == @attachment.id
      return deny(:bad_request, "annotation_context is required for student-annotation documents")
    end
    true
  end

  def require_faculty
    deny(:forbidden, "Only course faculty can write document annotations") unless can_moderate?
  end

  def deny(status, message)
    render(json: { error: message }, status:)
    nil
  end

  def submission_file?(submission)
    return true if submission.assignment&.annotatable_attachment_id == @attachment.id
    return true if submission.attachment_ids_for_version.include?(@attachment.id)

    submission.submission_history.any? { |version| version.attachment_ids_for_version.include?(@attachment.id) }
  end

  def scoped_annotations
    DocumentAnnotation.for_document_scope(attachment_id: @attachment.id, submission_id: @submission&.id, annotation_context: @annotation_context_id)
  end

  def can_moderate?
    return @can_moderate if defined?(@can_moderate)

    context = @submission&.assignment&.course || @attachment.context
    @can_moderate = !!(@current_user.roles(@domain_root_account).include?("admin") ||
                       (context.respond_to?(:grants_right?) && context.grants_right?(@current_user, :manage_grades)))
  end
end
