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

# Hands course and enrollment saves to OpenLms::CourseListEvents, which tells
# the learner's open pages to reload the sidebar's course list.
class CourseListObserver < ActiveRecord::Observer
  observe :course, :enrollment

  def after_save(record)
    OpenLms::CourseListEvents.record(record)
  rescue => e
    # Never fail a course save over a sidebar refresh.
    Rails.logger.error("[openlms] course list event for #{record.class.name} #{record.id} failed: #{e.message}")
  end
end
