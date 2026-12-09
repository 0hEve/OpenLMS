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
  # the API, which saves the same rows, so only a student's own actions count. Jobs
  # are queued when the learner's save commits: no commit, no event.
  module FacultyEvents
    MAX_ATTEMPTS = 5 # the runtime may be restarting; jobs default to one attempt
    # Progress saves on every page the learner opens: wake once it has been quiet this long.
    PROGRESS_QUIET = 15.minutes
    # Requirements the learner meets by reading or posting. Submissions and scores send
    # their own events, and a score can come from the professor's grading.
    PROGRESS_REQUIREMENTS = %w[must_view must_mark_done must_contribute].freeze
    # The longest stretch of the plan one unfinished item stands for. A far-off item
    # (a final exam) must not count as weeks of work and stop the professor authoring.
    MAX_ITEM_DAYS = 7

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

      # Runs as a job. No professor for the course (404) or a rejected event (422) drops
      # it; anything else (runtime stopped, restarted with a new token, failing) retries.
      # The event carries the learner's unfinished work as of now, so the professor tops
      # up material as it is finished, not as the calendar runs on.
      def deliver(course_id, event, user_id = nil)
        ahead = user_id && work_ahead(Course.find_by(id: course_id), user_id)
        event = event.merge(work_ahead: ahead) if ahead
        AgentRuntime.new.post("/faculty/courses/#{course_id}/events", event, timeout: 10)
      rescue AgentRuntime::Error => e
        raise unless [404, 422].include?(e.status)

        Rails.logger.info("[openlms] #{event[:type]} for course #{course_id} not sent: #{e.message}")
        nil
      end

      # How much of the professor's plan the learner has left to do: { days:, items: }.
      # Each published, dated assignment (quizzes included) stands for the days between
      # its due date and the one before it, split among items due together and capped at
      # MAX_ITEM_DAYS. Work handed in, excused or graded is done; overdue work still counts.
      def work_ahead(course, user_id)
        return unless course

        assignments = course.assignments.published.where.not(due_at: nil).order(:due_at, :id).to_a
        done = Submission.active
                         .where(user_id:, assignment_id: assignments.map(&:id))
                         .where("submitted_at IS NOT NULL OR excused OR score IS NOT NULL")
                         .pluck(:assignment_id).to_set
        days = 0.0
        items = 0
        previous = course.start_at || course.created_at
        assignments.chunk_while { |a, b| a.due_at == b.due_at }.each do |due_together|
          due_at = due_together.first.due_at
          share = ((due_at - previous) / 1.day.to_f).clamp(0, MAX_ITEM_DAYS) / due_together.size
          previous = [previous, due_at].max
          left = due_together.count { |a| done.exclude?(a.id) }
          days += share * left
          items += left
        end
        { days: days.round(1), items: }
      end

      private

      def submission_saved(submission)
        # A quiz also hands in its assignment's submission; quiz.completed covers it.
        return unless submission.just_submitted? && submission.submission_type != "online_quiz"

        assignment = submission.assignment
        return unless learner_in?(assignment&.context, submission.user)

        enqueue(assignment.context_id,
                { user: submission.user },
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

        score = ": #{quiz_submission.score.to_f.round(2)}/#{quiz.points_possible.round(2)}" if quiz.points_possible.to_f.positive?
        enqueue(quiz.context_id,
                { user: quiz_submission.user },
                type: "quiz.completed",
                title: quiz.title,
                summary: "Finished \"#{quiz.title}\"#{score} " \
                         "(attempt #{quiz_submission.attempt}#{", essays need grading" if quiz_submission.pending_review?}).",
                payload: { quiz_id: quiz.id, assignment_id: quiz.assignment_id }.compact)
      end

      def progression_saved(progression)
        completed = progression.saved_change_to_workflow_state? && progression.completed?
        met = Array(progression.requirements_met) - Array(progression.requirements_met_before_last_save)
        return unless completed || met.any? { |r| PROGRESS_REQUIREMENTS.include?(r[:type]) }

        context_module = progression.context_module
        course = context_module&.context
        return unless learner_in?(course, progression.user)

        singleton = "openlms_faculty_progress:course_#{course.id}"
        if completed
          # This event reports the progress already. Jobs are inserted on commit, so drop
          # the pending report then, after any queued earlier in this transaction.
          ActiveRecord::Base.connection.after_transaction_commit { Delayed::Job.where(singleton:, locked_by: nil).delete_all }
          enqueue(course.id,
                  { user: progression.user },
                  type: "module.completed",
                  title: context_module.name,
                  summary: "Completed the module \"#{context_module.name}\".",
                  payload: { module_id: context_module.id })
        else
          enqueue(course.id,
                  { user: progression.user, singleton:, on_conflict: :overwrite, run_at: PROGRESS_QUIET.from_now },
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
                { user: comment.author },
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
        target = if assignment
                   index = annotation.submission.versioned_attachments.map(&:id).index(annotation.attachment_id)
                   { assignment_id: assignment.id, attachment_index: index&.nonzero? }
                 else
                   { file_id: annotation.attachment_id }
                 end
        enqueue(course.id,
                { user: annotation.user },
                type: "annotation.created",
                title: "Note on #{name}",
                summary: "Left a note on \"#{name}\" page #{annotation.page + 1}: #{annotation.contents.to_s.squish.truncate(1000)}",
                payload: target.merge(annotation_id: annotation.id, parent_id: annotation.parent_id).compact)
      end

      # The professor is never a student in the course.
      def learner_in?(course, user)
        course.is_a?(Course) && user.present? && course.user_is_student?(user, include_all: true)
      end

      # The id rides in the job, so a retried send repeats it and the runtime keeps one copy.
      def enqueue(course_id, job, **event)
        user = job.delete(:user)
        OpenLms::FacultyEvents.delay(max_attempts: MAX_ATTEMPTS, **job).deliver(course_id, { id: SecureRandom.uuid, **event }, user.id)
      end
    end
  end
end
