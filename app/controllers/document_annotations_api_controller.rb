# frozen_string_literal: true

class DocumentAnnotationsApiController < ApplicationController
  include AttachmentHelper

  before_action :require_user
  before_action :load_attachment
  before_action :load_and_authorize_scope, only: %i[document_map preview_session index create batch_create]
  before_action :load_and_authorize_annotation, only: %i[update destroy]

  def document_map
    include_words = ActiveModel::Type::Boolean.new.cast(params[:include_words])
    doc_map = Openlms::DocumentTextExtractor.extract(@attachment)
    compact = Openlms::DocumentTextExtractor.compact_map(doc_map, include_words:)
    compact[:annotation_count] = scoped_annotations.where(parent_id: nil).count
    compact[:viewer_url] = build_preview_session_url
    render json: compact
  end

  def preview_session
    render json: {
      attachment_id: @attachment.id,
      display_name: @attachment.display_name,
      submission_id: @submission&.id,
      viewer_url: build_preview_session_url
    }
  end

  def index
    annotations = scoped_annotations.preload(:user).order(:page, :created_at, :id)
    render json: annotations.map { |ann| ann.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?) }
  end

  def create
    doc_map = nil
    annotation, error_status, error_message = build_annotation_from_spec(params, doc_map_loader: -> { doc_map ||= Openlms::DocumentTextExtractor.extract(@attachment) })
    return render json: { error: error_message }, status: error_status if error_message

    if annotation.save
      render json: annotation.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?), status: :created
    else
      render json: { errors: annotation.errors.full_messages }, status: :unprocessable_entity
    end
  end

  def batch_create
    raw_items = params[:annotations]
    unless raw_items.is_a?(Array) && raw_items.any?
      return render json: { error: "annotations must be a non-empty array" }, status: :bad_request
    end

    replace_mine = ActiveModel::Type::Boolean.new.cast(params[:replace_mine])
    doc_map = nil
    doc_map_loader = -> { doc_map ||= Openlms::DocumentTextExtractor.extract(@attachment) }

    created = []
    warnings = []

    DocumentAnnotation.transaction do
      if replace_mine
        scoped_annotations.where(user_id: @current_user.id, parent_id: nil).find_each(&:soft_delete!)
      end

      raw_items.each_with_index do |item, idx|
        spec = item.is_a?(ActionController::Parameters) ? item : ActionController::Parameters.new(item.is_a?(Hash) ? item : {})
        annotation, _status, error_message = build_annotation_from_spec(spec, doc_map_loader:)
        if error_message
          warnings << { index: idx, error: error_message }
          next
        end

        if annotation.save
          created << annotation.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?)
        else
          warnings << { index: idx, error: annotation.errors.full_messages.to_sentence }
        end
      end
    end

    render json: {
      created_count: created.length,
      annotations: created,
      warnings:,
      viewer_url: build_preview_session_url
    }, status: :created
  end

  def update
    update_attrs = {}
    update_attrs[:contents] = params[:contents] if params.key?(:contents)
    update_attrs[:color] = params[:color] if params.key?(:color)

    geometry = @annotation.geometry.is_a?(Hash) ? @annotation.geometry.deep_dup : {}
    geometry_changed = false

    if params[:quote].present? || params[:target_text].present?
      quote = params[:quote].presence || params[:target_text].presence
      doc_map = Openlms::DocumentTextExtractor.extract(@attachment)
      resolved = Openlms::DocumentTextExtractor.resolve_anchor(
        doc_map,
        quote:,
        annotation_type: @annotation.annotation_type,
        page: params.key?(:page) ? params[:page] : @annotation.page,
        occurrence: params[:occurrence] || 1
      )
      return render json: { error: "Quote not found in document: #{quote}" }, status: :unprocessable_entity unless resolved

      update_attrs[:page] = resolved[:page]
      geometry = resolved[:geometry].merge(geometry.slice("category", "rubric_criterion"))
      geometry_changed = true
    elsif params.key?(:geometry)
      geometry = normalized_geometry(params[:geometry])
      geometry_changed = true
    end

    if params.key?(:category)
      geometry["category"] = params[:category].presence
      geometry_changed = true
    end
    if params.key?(:rubric_criterion)
      geometry["rubric_criterion"] = params[:rubric_criterion].presence
      geometry_changed = true
    end
    update_attrs[:geometry] = geometry.compact if geometry_changed

    if @annotation.update(update_attrs)
      render json: @annotation.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?)
    else
      render json: { errors: @annotation.errors.full_messages }, status: :unprocessable_entity
    end
  end

  def destroy
    @annotation.soft_delete!
    render json: { deleted: true, id: @annotation.id }
  end

  private

  def build_annotation_from_spec(spec, doc_map_loader:)
    annotation_type = spec[:annotation_type].to_s
    parent = nil

    if annotation_type == "comment_reply"
      parent = scoped_annotations.find_by(id: spec[:parent_id])
      return [nil, :not_found, "Parent annotation not found"] unless parent
    end

    page = spec.key?(:page) && spec[:page].present? ? spec[:page].to_i : nil
    geometry = normalized_geometry(spec[:geometry])
    quote = spec[:quote].presence || spec[:target_text].presence

    if quote.present? && annotation_type != "comment_reply" && geometry.empty?
      resolved = Openlms::DocumentTextExtractor.resolve_anchor(
        doc_map_loader.call,
        quote:,
        annotation_type:,
        page:,
        occurrence: spec[:occurrence] || 1
      )
      unless resolved
        return [nil, :unprocessable_entity, "Could not locate quote in document: #{quote.to_s.truncate(120)}"]
      end

      page = resolved[:page]
      geometry = resolved[:geometry]
    end

    category = spec[:category].presence
    rubric_criterion = spec[:rubric_criterion].presence
    geometry["category"] = category if category
    geometry["rubric_criterion"] = rubric_criterion if rubric_criterion

    color = spec[:color].presence ||
            (annotation_type == "comment_reply" ? nil : Openlms::DocumentTextExtractor.default_color_for(annotation_type:, category:))

    annotation = DocumentAnnotation.new(
      attachment: @attachment,
      submission_id: @submission&.id,
      annotation_context: @annotation_context_launch_id,
      user: @current_user,
      parent:,
      annotation_type:,
      page: page || 0,
      color:,
      contents: spec[:contents].to_s,
      geometry:
    )

    [annotation, nil, nil]
  end

  def build_preview_session_url
    token = Openlms::Docviewer.sign_session(
      "attachment_id" => @attachment.id,
      "user_id" => @current_user&.id,
      "submission_id" => @submission&.id,
      "annotation_context" => @annotation_context_launch_id,
      "enable_annotations" => true,
      "read_only" => false,
      "can_moderate" => can_moderate?,
      "enrollment_type" => can_moderate? ? "teacher" : "student",
      "anonymous_instructor_annotations" => false
    )
    openlms_docviewer_session_path(token:)
  end

  def load_attachment
    @attachment = Attachment.not_deleted.find_by(id: params[:file_id])
    return render json: { error: "File not found" }, status: :not_found unless @attachment

    unless access_allowed(attachment: @attachment, user: @current_user, access_type: :read, no_error_on_failure: true)
      render json: { error: "Unauthorized" }, status: :unauthorized
    end
  end

  def load_and_authorize_scope
    action_right = %w[index document_map preview_session].include?(action_name) ? :read : :annotate
    authorize_context_scope(
      submission_id: params[:submission_id].presence,
      annotation_context_id: params[:annotation_context].presence,
      right: action_right
    )
  end

  def load_and_authorize_annotation
    @annotation = @attachment.document_annotations.active.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless @annotation

    return unless authorize_context_scope(
      submission_id: @annotation.submission_id,
      annotation_context_id: @annotation.annotation_context,
      right: :annotate
    )

    unless @annotation.editable_by?(@current_user, can_moderate: can_moderate?)
      render json: { error: "Forbidden" }, status: :forbidden
    end
  end

  def authorize_context_scope(submission_id:, annotation_context_id:, right:)
    @submission = nil
    @annotation_context = nil
    @annotation_context_launch_id = annotation_context_id.presence

    if submission_id.present?
      @submission = Submission.active.preload(:assignment).find_by(id: submission_id)
      unless @submission && attachment_belongs_to_submission?(@attachment, @submission)
        render json: { error: "Submission not found" }, status: :not_found
        return false
      end

      unless @submission.grants_right?(@current_user, :read)
        render json: { error: "Forbidden" }, status: :forbidden
        return false
      end
    end

    if @annotation_context_launch_id.present?
      scope = CanvadocsAnnotationContext.where(attachment_id: @attachment.id, launch_id: @annotation_context_launch_id)
      scope = scope.where(submission_id: @submission.id) if @submission
      @annotation_context = scope.first

      unless @annotation_context
        render json: { error: "Annotation context not found" }, status: :not_found
        return false
      end

      @submission ||= @annotation_context.submission

      unless @annotation_context.grants_right?(@current_user, right)
        render json: { error: "Forbidden" }, status: :forbidden
        return false
      end
    elsif @submission&.assignment&.annotatable_attachment_id == @attachment.id
      # Student-annotation assignment documents must specify a valid annotation_context
      # when scoped to a submission so draft vs. submitted-attempt permissions apply.
      render json: { error: "Annotation context is required for this submission" }, status: :bad_request
      return false
    end

    true
  end

  def attachment_belongs_to_submission?(attachment, submission)
    return true if submission.assignment&.annotatable_attachment_id == attachment.id
    return true if submission.attachment_ids_for_version.include?(attachment.id)

    submission.submission_history.any? { |version| version.attachment_ids_for_version.include?(attachment.id) }
  end

  def scoped_annotations
    DocumentAnnotation.for_document_scope(
      attachment_id: @attachment.id,
      submission_id: @submission&.id,
      annotation_context: @annotation_context_launch_id
    )
  end

  def can_moderate?
    return true if @current_user&.roles(@domain_root_account)&.include?("admin")
    return true if @submission&.assignment&.course&.grants_right?(@current_user, :manage_grades)

    @attachment.context.respond_to?(:grants_right?) &&
      @attachment.context.grants_right?(@current_user, :manage_grades)
  end

  def normalized_geometry(raw)
    case raw
    when ActionController::Parameters
      raw.to_unsafe_h
    when Hash
      raw.deep_stringify_keys
    else
      {}
    end
  end
end
