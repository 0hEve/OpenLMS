# frozen_string_literal: true

#
# Copyright (C) 2026 - present Instructure, Inc.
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

module OpenLms
  # Wakes a course's AI professor (agent runtime, POST /faculty/courses/:id/events)
  # when the learner does something in that course: hands in work, finishes a
  # quiz, moves through modules, or comments on a submission or a document.
  #
  # FacultyEventsObserver passes every save here. Only the learner's own actions
  # count: the professor grades and comments through the API, which saves the same
  # rows, and must not wake itself. The event is queued as a job inside the save's
  # transaction, so it is sent only if the learner's action commits.
  module FacultyEvents
    MAX_ATTEMPTS = 5 # the runtime may be restarting; jobs default to one attempt
    # Module progress saves on every page the learner opens. Wake the professor once
    # the learner has made no progress in the course for this long.
    PROGRESS_QUIET = 15.minutes
    EXCERPT = 500

    class << self
      attr_writer :enabled

      # Off in specs unless a spec turns it on, so Canvas's own specs queue nothing.
      def enabled?
        @enabled.nil? ? !Rails.env.test? : @enabled
      end

      def record(record)
        return unless enabled?

        case record
        when Submission then submission_saved(record)
        when Quizzes::QuizSubmission then quiz_submission_saved(record)
        when ContextModuleProgression then progression_saved(record)
        when SubmissionComment then comment_saved(record)
        when DocumentAnnotation then annotation_saved(record)
        end
      end

      # Runs as a job. A course without a professor (404) is not an error; a stopped
      # or failing runtime raises so the job retries.
      def deliver(course_id, event)
        AgentRuntime.new.post("/faculty/courses/#{course_id}/events", event, timeout: 10)
      rescue AgentRuntime::Error => e
        raise if e.status >= 500

        Rails.logger.info("[openlms] #{event[:type]} for course #{course_id} not sent: #{e.message}")
        nil
      end

      # Runs as a job once the learner's progress has settled; reads progress now.
      def deliver_progress(course_id, user_id)
        course = Course.find_by(id: course_id)
        return unless course

        modules = course.context_modules.active.order(:position, :id).to_a
        return if modules.empty?

        done = ContextModuleProgression.where(user_id:, context_module_id: modules.map(&:id), workflow_state: "completed")
                                       .pluck(:context_module_id).to_set
        current = modules.find { |m| done.exclude?(m.id) }
        deliver(course_id, {
                  type: "module.progress_updated",
                  title: "Module progress",
                  summary: "Completed #{done.size} of #{modules.size} modules" + (current ? "; now in \"#{current.name}\"." : "."),
                  payload: {
                    user_id:,
                    modules_completed: done.size,
                    modules_total: modules.size,
                    current_module_id: current&.id,
                    current_module_name: current&.name
                  }.compact
                })
      end

      private

      def submission_saved(submission)
        return unless submission.just_submitted?
        # A quiz hands its result to the assignment's submission; quiz.completed covers it.
        return if submission.submission_type == "online_quiz"

        assignment = submission.assignment
        return unless learner_in?(assignment&.context, submission.user)

        enqueue(assignment.context_id, {
                  type: "submission.submitted",
                  title: assignment.title,
                  summary: "Handed in \"#{assignment.title}\" (attempt #{submission.attempt}, #{submission.submission_type}).",
                  payload: {
                    user_id: submission.user_id,
                    assignment_id: assignment.id,
                    submission_id: submission.id,
                    attempt: submission.attempt,
                    submission_type: submission.submission_type,
                    late: submission.late?,
                    attachment_ids: submission.attachment_ids.presence&.split(",")&.map(&:to_i),
                    excerpt: excerpt(submission.body)
                  }.compact
                })
      end

      def quiz_submission_saved(quiz_submission)
        # The learner turning in an attempt; regrading starts from a finished state.
        return unless quiz_submission.saved_change_to_workflow_state? &&
                      quiz_submission.workflow_state_before_last_save == "untaken" &&
                      quiz_submission.completed?

        quiz = quiz_submission.quiz
        return unless learner_in?(quiz&.context, quiz_submission.user)

        enqueue(quiz.context_id, {
                  type: "quiz.completed",
                  title: quiz.title,
                  summary: "Finished \"#{quiz.title}\": #{quiz_submission.score.to_f.round(2)}/#{quiz.points_possible.to_f.round(2)} " \
                           "(attempt #{quiz_submission.attempt}#{", essays need grading" if quiz_submission.pending_review?}).",
                  payload: {
                    user_id: quiz_submission.user_id,
                    quiz_id: quiz.id,
                    quiz_submission_id: quiz_submission.id,
                    assignment_id: quiz.assignment_id,
                    submission_id: quiz_submission.submission_id,
                    attempt: quiz_submission.attempt,
                    score: quiz_submission.score&.to_f,
                    points_possible: quiz.points_possible&.to_f,
                    needs_review: quiz_submission.pending_review?
                  }.compact
                })
      end

      def progression_saved(progression)
        met = Array(progression.requirements_met)
        before = Array(progression.requirements_met_before_last_save)
        completed_now = progression.saved_change_to_workflow_state? && progression.completed?
        return unless completed_now || met.size > before.size

        context_module = progression.context_module
        course = context_module&.context
        return unless learner_in?(course, progression.user)

        unless completed_now
          OpenLms::FacultyEvents.delay(singleton: progress_singleton(course.id),
                                       on_conflict: :overwrite,
                                       run_at: PROGRESS_QUIET.from_now,
                                       max_attempts: MAX_ATTEMPTS)
                                .deliver_progress(course.id, progression.user_id)
          return
        end

        # This event reports the progress already; do not also send it when the session goes quiet.
        Delayed::Job.where(singleton: progress_singleton(course.id), locked_at: nil).delete_all
        enqueue(course.id, {
                  type: "module.completed",
                  title: context_module.name,
                  summary: "Completed the module \"#{context_module.name}\".",
                  payload: { user_id: progression.user_id, module_id: context_module.id, module_name: context_module.name }
                })
      end

      def comment_saved(comment)
        published = comment.previously_new_record? || comment.saved_change_to_draft?(from: true, to: false)
        return unless published && !comment.draft?

        submission = comment.submission
        # The learner on their own submission; the professor's feedback comments are skipped.
        return unless submission && comment.author_id == submission.user_id

        assignment = submission.assignment
        return unless learner_in?(assignment&.context, comment.author)

        enqueue(assignment.context_id, {
                  type: "student.message",
                  title: "Comment on #{assignment.title}",
                  summary: "Commented on \"#{assignment.title}\": #{excerpt(comment.comment, 300)}",
                  payload: {
                    user_id: comment.author_id,
                    assignment_id: assignment.id,
                    submission_id: submission.id,
                    comment_id: comment.id,
                    attempt: comment.attempt,
                    excerpt: excerpt(comment.comment)
                  }.compact
                })
      end

      def annotation_saved(annotation)
        return unless annotation.previously_new_record? && annotation.workflow_state == "active"

        submission = annotation.submission
        assignment = submission&.assignment
        course = assignment ? assignment.context : annotation.attachment&.context
        return unless course.is_a?(Course) && learner_in?(course, annotation.user)

        attachment = annotation.attachment
        enqueue(course.id, {
                  type: "annotation.created",
                  title: "Note on #{attachment&.display_name}",
                  summary: "Left a note on \"#{attachment&.display_name}\" page #{annotation.page + 1}: #{excerpt(annotation.contents, 300)}",
                  payload: {
                    user_id: annotation.user_id,
                    file_id: annotation.attachment_id,
                    annotation_id: annotation.id,
                    parent_id: annotation.parent_id,
                    assignment_id: assignment&.id,
                    submission_id: submission&.id,
                    page: annotation.page + 1,
                    annotation_type: annotation.annotation_type,
                    excerpt: excerpt(annotation.contents)
                  }.compact
                })
      end

      # The learner is a student in the course; the professor never is.
      def learner_in?(course, user)
        course.is_a?(Course) && user.present? && course.user_is_student?(user, include_all: true)
      end

      def enqueue(course_id, event)
        OpenLms::FacultyEvents.delay(max_attempts: MAX_ATTEMPTS).deliver(course_id, event)
      end

      def progress_singleton(course_id)
        "openlms_faculty_progress:course_#{course_id}"
      end

      def excerpt(text, limit = EXCERPT)
        plain = text.to_s.gsub(/<[^>]*>/, " ").squish
        plain.truncate(limit).presence
      end
    end
  end
end
