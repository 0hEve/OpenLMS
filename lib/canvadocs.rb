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

module Canvadocs
  extend CanvadocsHelper

  class Error < StandardError; end

  def self.enabled?
    Openlms::Docviewer.enabled?
  end

  def self.annotations_supported?
    Openlms::Docviewer.enabled?
  end

  def self.user_session_params(current_user, attachment: nil, submission: nil, attempt: nil)
    if submission.nil?
      return {} if attachment.nil?

      submission = Submission.referencing_linked_attachment(attachment).first
      return {} if submission.nil?
    end
    assignment = submission.assignment
    enrollments = assignment.course.enrollments.index_by(&:user_id)
    session_params = current_user_session_params(submission, current_user, enrollments)

    # Graders may not have access to other graders' annotations if the
    # assignment is set that way.
    if assignment.moderated_grading?
      session_params[:user_filter] = moderated_grading_user_filter(submission, current_user, enrollments)
      session_params[:restrict_annotations_to_user_filter] = true
    elsif assignment.anonymize_students?
      session_params[:user_filter] = anonymous_unmoderated_user_filter(submission, current_user, enrollments)
      session_params[:restrict_annotations_to_user_filter] = current_user.id == submission.user_id
    end

    # Set visibility for students and peer reviewers.
    unless submission.user_can_read_grade?(current_user)
      session_params[:restrict_annotations_to_user_filter] = true
      session_params[:user_filter] ||= [
        user_filter_entry(
          current_user,
          submission,
          role: canvadocs_user_role(submission.assignment.course, current_user, enrollments),
          anonymize: false
        )
      ]

      if assignment.peer_reviews?
        session_params[:user_filter] = session_params[:user_filter] | peer_review_user_filter(submission, current_user, enrollments)
      end
    end

    # For Student Annotation assignments, the Canvadoc won't have a
    # relationship with the Submission through CanvadocsSubmission, so we set
    # a blank user_filter here to avoid the default of restricting to only the
    # viewing user's annotations (default is in Canvadocs::Session). If we the
    # user_filter is nil here, then we know we didn't have any other reason to
    # be restrictive.
    submission_type = attempt ? submission.type_for_attempt(attempt) : submission.submission_type
    if session_params[:user_filter].nil? && submission_type == "student_annotation"
      session_params[:restrict_annotations_to_user_filter] = false
      session_params[:user_filter] = []
    end

    session_params
  end

  class << self
    private

    def current_user_session_params(submission, current_user, enrollments)
      # Always include the current user's anonymous ID and real ID, regardless
      # of the settings for the current assignment
      current_user_params = {
        user: current_user,
        user_id: canvadocs_user_id(current_user),
        user_role: canvadocs_user_role(submission.assignment.course, current_user, enrollments),
        user_name: canvadocs_user_name(current_user)
      }

      # Not calling submission.anonymous_identities here because we want to include
      # anonymous_ids for moderation_graders that have not yet taken a slot
      anonymous_id = if submission.user_id == current_user.id
                       submission.anonymous_id
                     elsif submission.assignment.moderated_grading?
                       submission.assignment.moderation_graders.find_by(user: current_user)&.anonymous_id
                     end

      current_user_params[:user_anonymous_id] = anonymous_id if anonymous_id
      current_user_params
    end

    def peer_review_user_filter(submission, current_user, enrollments)
      # Submitter, instructors, and admins should always see assessors' annotations.
      is_instructor = submission.course.participating_instructors.include?(current_user)
      is_admin = submission.course.account_membership_allows(current_user)
      users_for_filter = if current_user == submission.user || is_instructor || is_admin
                           User.where(id: submission.assessment_requests.pluck(:assessor_id)).to_a
                         else
                           []
                         end

      # The current user's annotations should always be visible.
      users_for_filter.push(current_user)

      # When the submission is for a Student Annotation assignment, the
      # annotations are the submission, so add the submitter.
      if submission.submission_type == "student_annotation"
        users_for_filter.push(submission.user)
      end

      users_for_filter.map do |user|
        user_filter_entry(
          user,
          submission,
          role: canvadocs_user_role(submission.assignment.course, user, enrollments),
          anonymize: submission.assignment.anonymous_peer_reviews?
        )
      end
    end

    def moderated_grading_user_filter(submission, current_user, enrollments)
      submission.moderation_allow_list_for_user(current_user).map do |user|
        user_filter_entry(
          user,
          submission,
          role: canvadocs_user_role(submission.assignment.course, user, enrollments),
          anonymize: anonymize_user_for_moderated_assignment?(user, current_user, submission)
        )
      end
    end

    def anonymous_unmoderated_user_filter(submission, current_user, enrollments)
      [user_filter_entry(
        submission.user,
        submission,
        role: canvadocs_user_role(submission.assignment.course, submission.user, enrollments),
        anonymize: current_user.id != submission.user_id
      )]
    end

    def anonymize_user_for_moderated_assignment?(user, current_user, submission)
      # You never see your own annotations anonymized, and students never see anonymized annotations from anyone.
      return false if current_user == user || current_user == submission.user

      if user == submission.user
        submission.assignment.anonymize_students?
      else
        !submission.assignment.can_view_other_grader_identities?(current_user)
      end
    end

    def user_filter_entry(user, submission, role:, anonymize:)
      if anonymize
        id = submission.anonymous_identities.dig(user.id, :id).to_s
        type = "anonymous"
        name = submission.anonymous_identities.dig(user.id, :name)
      else
        filter_user = submission.observer?(user) ? submission.user : user
        id = filter_user.global_id.to_s
        type = "real"
        name = canvadocs_user_name(filter_user)
      end

      { id:, type:, role:, name: }
    end
  end
end
