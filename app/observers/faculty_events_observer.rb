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

# Hands the learner's saves to OpenLms::FacultyEvents, which wakes the course's
# AI professor. Runs inside the save's transaction (after_save, not after_commit)
# so the queued event commits or rolls back with the learner's action.
class FacultyEventsObserver < ActiveRecord::Observer
  observe :submission, "Quizzes::QuizSubmission", :context_module_progression, :submission_comment, :document_annotation

  def after_save(record)
    OpenLms::FacultyEvents.record(record)
  end
end
