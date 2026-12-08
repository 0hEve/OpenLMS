# frozen_string_literal: true

#
# Copyright (C) 2014 - present Instructure, Inc.
#
# This file is part of Canvas.
#
# Canvas is free software: you can redistribute it and/or modify it under
# the terms of the GNU Affero General Public License as published by the Free
# Software Foundation, version 3 of the License.
#
# Canvas is distributed in the hope that it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
# A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
# details.
#
# You should have received a copy of the GNU Affero General Public License along
# with this program. If not, see <http://www.gnu.org/licenses/>.
#

class CanvadocSessionsController < ApplicationController
  include CanvadocsHelper
  include CoursesHelper
  include HmacHelper

  skip_before_action :require_user, only: :show

  def token_auth_allowed?
    params[:action] == "show"
  end

  def create
    submission_attempt, submission_id = params.require([:submission_attempt, :submission_id])

    begin
      submission = Submission.active.find(submission_id)
    rescue ActiveRecord::RecordNotFound
      return render_unauthorized_action
    end

    return unless authorized_action(submission, @current_user, :read)
    return render_unauthorized_action if submission.assignment.annotatable_attachment_id.blank?

    is_draft = submission_attempt == "draft"

    if is_draft && submission.attempts_left == 0
      error_message = "There are no more attempts available for this submission"
      return render json: { error: error_message }, status: :bad_request
    end

    annotation_context = if is_draft
                           submission.annotation_context(draft: true)
                         else
                           submission.annotation_context(attempt: submission_attempt.to_i)
                         end

    if annotation_context.nil?
      return render json: { error: "No annotations associated with that submission_attempt" }, status: :bad_request
    end

    # Check whether the user can view annotations
    enable_annotations = annotation_context.grants_right?(@current_user, :read)
    # Allow observers to continue with annotations disabled (viewing draft) while others are unauthorized
    return render_unauthorized_action unless enable_annotations || submission.observer?(@current_user)

    render json: {
      annotation_context_launch_id: annotation_context.launch_id,
      canvadocs_session_url: canvadocs_session_url(
        @current_user,
        annotation_context,
        submission,
        disable_annotation_notifications: true,
        enable_annotations:
      )
    }
  end

  # @API Document Previews
  # This API can only be accessed when another endpoint provides a signed URL.
  # It will simply redirect you to the 3rd party document preview.
  def show
    unless params[:hmac] && params[:blob]
      return render plain: "Missing HMAC and blob", status: :bad_request
    end

    blob = extract_blob(params[:hmac],
                        params[:blob],
                        "user_id" => @current_user.try(:global_id),
                        "type" => "canvadoc")
    attachment = Attachment.find(blob["attachment_id"])

    if attachment.canvadocable?
      opts = {
        enable_annotations: blob["enable_annotations"]
      }

      submission_id = blob["submission_id"]
      if submission_id
        submission = Submission.preload(:assignment).find(submission_id)
      end

      if opts[:enable_annotations] && submission
        assignment = submission.assignment
        opts[:enrollment_type] = blob["enrollment_type"] || user_type(assignment.context, @current_user)
        return render(plain: "unauthorized", status: :unauthorized) if opts[:enrollment_type].blank?

        opts[:anonymous_instructor_annotations] = !!blob["anonymous_instructor_annotations"] if blob["anonymous_instructor_annotations"]

        # "annotation_context" is present when the assignment is a student annotation.
        if blob["annotation_context"].present?
          opts[:annotation_context] = blob["annotation_context"]
          annotation_context = submission.canvadocs_annotation_contexts.find_by(launch_id: opts[:annotation_context])
          opts[:read_only] = !annotation_context.grants_right?(@current_user, :annotate) if annotation_context
        end
      end

      if blob["annotation_context"].present?
        opts[:annotation_context] = blob["annotation_context"]
      end

      if (attachment.context == @current_user) || (attachment.user == @current_user)
        attachment.touch(:viewed_at)
        @current_user&.mark_submission_annotations_read!(submission) if submission && opts[:enable_annotations]
      end

      can_moderate = if submission
                       submission.assignment.course.grants_right?(@current_user, :manage_grades)
                     elsif attachment.context.respond_to?(:grants_right?)
                       attachment.context.grants_right?(@current_user, :manage_files)
                     else
                       false
                     end

      # Allow interactive annotations on submissions and standalone course/module
      # documents for signed-in users unless explicitly disabled or read-only.
      enable_annotations = if !blob["enable_annotations"].nil?
                             ActiveModel::Type::Boolean.new.cast(blob["enable_annotations"])
                           else
                             @current_user.present?
                           end

      token = Openlms::Docviewer.sign_session(
        "attachment_id" => attachment.id,
        "user_id" => @current_user&.id,
        "submission_id" => submission&.id,
        "annotation_context" => opts[:annotation_context],
        "enable_annotations" => enable_annotations,
        "read_only" => !!opts[:read_only],
        "can_moderate" => can_moderate,
        "enrollment_type" => opts[:enrollment_type],
        "anonymous_instructor_annotations" => !!opts[:anonymous_instructor_annotations]
      )

      redirect_to openlms_docviewer_session_path(token:)
    else
      render plain: "Not found", status: :not_found
    end
  rescue HmacHelper::Error => e
    Canvas::Errors.capture_exception(:canvadocs, e, :info)
    render plain: "unauthorized", status: :unauthorized
  end
end
