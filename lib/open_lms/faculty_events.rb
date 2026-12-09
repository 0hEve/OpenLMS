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
  # when the learner acts in the course. The professor grades and comments through
  # the API, which saves the same rows, so only a student's own actions count. The
  # job is queued inside the save's transaction: no commit, no event.
  module FacultyEvents
    MAX_ATTEMPTS = 5 # the runtime may be restarting; jobs default to one attempt
    # Progress saves on every page the learner opens: wake once it has been quiet this long.
    PROGRESS_QUIET = 15.minutes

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

      # Runs as a job. No professor for the course (404) drops the event; a stopped
      # or failing runtime raises so the job retries.
      def deliver(course_id, event)
        AgentRuntime.new.post("/faculty/courses/#{course_id}/events", event, timeout: 10)
      rescue AgentRuntime::Error => e
        raise if e.status >= 500

        Rails.logger.info("[openlms] #{event[:type]} for course #{course_id} not sent: #{e.message}")
        nil
      end

      private

      def submission_saved(submission)
        # A quiz also hands in its assignment's submission; quiz.completed covers it.
        return unless submission.just_submitted? && submission.submission_type != "online_quiz"

        assignment = submission.assignment
        return unless learner_in?(assignment&.context, submission.user)

        enqueue(assignment.context_id,
                type: "submission.submitted",
                title: assignment.title,
                summary: "Handed in \"#{assignment.title}\" (attempt #{submission.attempt}, #{submission.submission_type}).",
                payload: { assignment_id: assignment.id })
      end

      def quiz_submission_saved(quiz_submission)
        # Turning in an attempt; regrading starts from an already finished state.
        return unless quiz_submission.saved_change_to_workflow_state? &&
                      quiz_submission.workflow_state_before_last_save == "untaken" &&
                      quiz_submission.completed?

        quiz = quiz_submission.quiz
        return unless learner_in?(quiz&.context, quiz_submission.user)

        enqueue(quiz.context_id,
                type: "quiz.completed",
                title: quiz.title,
                summary: "Finished \"#{quiz.title}\": #{quiz_submission.score.to_f.round(2)}/#{quiz.points_possible.to_f.round(2)} " \
                         "(attempt #{quiz_submission.attempt}#{", essays need grading" if quiz_submission.pending_review?}).",
                payload: { quiz_id: quiz.id, assignment_id: quiz.assignment_id }.compact)
      end

      def progression_saved(progression)
        completed = progression.saved_change_to_workflow_state? && progression.completed?
        return unless completed || Array(progression.requirements_met).size > Array(progression.requirements_met_before_last_save).size

        context_module = progression.context_module
        course = context_module&.context
        return unless learner_in?(course, progression.user)

        singleton = "openlms_faculty_progress:course_#{course.id}"
        if completed
          # This event reports the progress already.
          Delayed::Job.where(singleton:, locked_at: nil).delete_all
          enqueue(course.id,
                  type: "module.completed",
                  title: context_module.name,
                  summary: "Completed the module \"#{context_module.name}\".",
                  payload: { module_id: context_module.id })
        else
          enqueue(course.id,
                  { singleton:, on_conflict: :overwrite, run_at: PROGRESS_QUIET.from_now },
                  type: "module.progress_updated",
                  title: context_module.name,
                  summary: "Made progress in the module \"#{context_module.name}\".",
                  payload: { module_id: context_module.id })
        end
      end

      def comment_saved(comment)
        published = comment.previously_new_record? || comment.saved_change_to_draft?(from: true, to: false)
        submission = comment.submission
        return unless published && !comment.draft? && submission && comment.author_id == submission.user_id

        assignment = submission.assignment
        return unless learner_in?(assignment&.context, comment.author)

        enqueue(assignment.context_id,
                type: "student.message",
                title: "Comment on #{assignment.title}",
                summary: "Commented on \"#{assignment.title}\": #{comment.comment.to_s.squish.truncate(1000)}",
                payload: { assignment_id: assignment.id })
      end

      def annotation_saved(annotation)
        return unless annotation.previously_new_record? && annotation.workflow_state == "active"

        assignment = annotation.submission&.assignment
        course = assignment ? assignment.context : annotation.attachment&.context
        return unless learner_in?(course, annotation.user)

        name = annotation.attachment&.display_name
        # The professor's document tools reach a submission's file through its assignment.
        target = assignment ? { assignment_id: assignment.id } : { file_id: annotation.attachment_id }
        enqueue(course.id,
                type: "annotation.created",
                title: "Note on #{name}",
                summary: "Left a note on \"#{name}\" page #{annotation.page + 1}: #{annotation.contents.to_s.squish.truncate(1000)}",
                payload: target.merge(annotation_id: annotation.id, parent_id: annotation.parent_id).compact)
      end

      # The professor is never a student in the course.
      def learner_in?(course, user)
        course.is_a?(Course) && user.present? && course.user_is_student?(user, include_all: true)
      end

      def enqueue(course_id, job = {}, **event)
        OpenLms::FacultyEvents.delay(max_attempts: MAX_ATTEMPTS, **job).deliver(course_id, event)
      end
    end
  end
end
