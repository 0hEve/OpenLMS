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
  # Tells the learner's open pages that their course list changed, so the sidebar
  # reloads it then and only then. The agent runtime holds the pages' event
  # streams (GET /events/courses); this pings it when the change commits.
  module CourseListEvents
    class << self
      attr_writer :enabled

      # Off in specs unless a spec turns it on, so Canvas's own specs send nothing.
      def enabled?
        @enabled.nil? ? !Rails.env.test? : @enabled
      end

      def record(record)
        return unless enabled? && changes_list?(record)

        ActiveRecord::Base.connection.after_transaction_commit { notify }
      end

      def notify
        AgentRuntime.new.post("/events/courses", {}, timeout: 2)
      rescue AgentRuntime::Unavailable, AgentRuntime::Error => e
        # No runtime, no open stream: the next page load reads the list anyway.
        Rails.logger.info("[openlms] course list change not pushed: #{e.message}")
      end

      private

      # A course added, renamed, concluded or deleted, or the learner enrolled or dropped.
      def changes_list?(record)
        case record
        when Course
          record.previously_new_record? || record.saved_change_to_name? ||
            record.saved_change_to_course_code? || record.saved_change_to_workflow_state?
        when StudentEnrollment
          record.previously_new_record? || record.saved_change_to_workflow_state?
        end
      end
    end
  end
end
