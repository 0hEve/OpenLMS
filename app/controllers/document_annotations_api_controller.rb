# frozen_string_literal: true

class DocumentAnnotationsApiController < ApplicationController
  include AttachmentHelper

  before_action :require_user
  before_action :load_attachment
  before_action :load_and_authorize_scope, only: %i[index create]
  before_action :load_and_authorize_annotation, only: %i[update destroy]

  def index
    annotations = scoped_annotations.preload(:user).order(:page, :created_at, :id)
    render json: annotations.map { |ann| ann.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?) }
  end

  def create
    parent = nil
    if params[:annotation_type].to_s == "comment_reply"
      parent = scoped_annotations.find_by(id: params[:parent_id])
      return render json: { error: "Parent annotation not found" }, status: :not_found unless parent
    end

    annotation = DocumentAnnotation.new(
      attachment: @attachment,
      submission_id: @submission&.id,
      annotation_context: @annotation_context_launch_id,
      user: @current_user,
      parent:,
      annotation_type: params[:annotation_type].to_s,
      page: params[:page].to_i,
      color: params[:color].presence,
      contents: params[:contents].to_s,
      geometry: normalized_geometry(params[:geometry])
    )

    if annotation.save
      render json: annotation.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?), status: :created
    else
      render json: { errors: annotation.errors.full_messages }, status: :unprocessable_entity
    end
  end

  def update
    update_attrs = {}
    update_attrs[:contents] = params[:contents] if params.key?(:contents)
    update_attrs[:color] = params[:color] if params.key?(:color)
    update_attrs[:geometry] = normalized_geometry(params[:geometry]) if params.key?(:geometry)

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

  def load_attachment
    @attachment = Attachment.not_deleted.find_by(id: params[:file_id])
    return render json: { error: "File not found" }, status: :not_found unless @attachment

    unless access_allowed(attachment: @attachment, user: @current_user, access_type: :read, no_error_on_failure: true)
      render json: { error: "Unauthorized" }, status: :unauthorized
    end
  end

  def load_and_authorize_scope
    action_right = action_name == "index" ? :read : :annotate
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
      raw
    else
      {}
    end
  end
end
