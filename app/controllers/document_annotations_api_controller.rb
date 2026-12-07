# frozen_string_literal: true

class DocumentAnnotationsApiController < ApplicationController
  include AttachmentHelper

  before_action :require_user
  before_action :load_attachment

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
      submission_id: params[:submission_id].presence,
      annotation_context: params[:annotation_context].presence,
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
      render json: { errors: annotation.errors.full_messages }, status: :unprocessable_content
    end
  end

  def update
    annotation = @attachment.document_annotations.active.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless annotation
    return render json: { error: "Forbidden" }, status: :forbidden unless annotation.editable_by?(@current_user, can_moderate: can_moderate?)

    update_attrs = {}
    update_attrs[:contents] = params[:contents] if params.key?(:contents)
    update_attrs[:color] = params[:color] if params.key?(:color)
    update_attrs[:geometry] = normalized_geometry(params[:geometry]) if params.key?(:geometry)

    if annotation.update(update_attrs)
      render json: annotation.as_viewer_json(current_user: @current_user, can_moderate: can_moderate?)
    else
      render json: { errors: annotation.errors.full_messages }, status: :unprocessable_content
    end
  end

  def destroy
    annotation = @attachment.document_annotations.active.find_by(id: params[:id])
    return render json: { error: "Annotation not found" }, status: :not_found unless annotation
    return render json: { error: "Forbidden" }, status: :forbidden unless annotation.editable_by?(@current_user, can_moderate: can_moderate?)

    annotation.soft_delete!
    render json: { deleted: true, id: annotation.id }
  end

  private

  def load_attachment
    @attachment = Attachment.not_deleted.find_by(id: params[:file_id])
    return render json: { error: "File not found" }, status: :not_found unless @attachment

    unless access_allowed(attachment: @attachment, user: @current_user, access_type: :read, no_error_on_failure: true)
      render json: { error: "Unauthorized" }, status: :unauthorized
    end
  end

  def scoped_annotations
    DocumentAnnotation.for_document_scope(
      attachment_id: @attachment.id,
      submission_id: params[:submission_id].presence,
      annotation_context: params[:annotation_context].presence
    )
  end

  def can_moderate?
    return true if @current_user&.roles(@domain_root_account)&.include?("admin")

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
