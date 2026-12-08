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

class FacultyController < ApplicationController
  before_action :require_user

  def show
    @show_left_side = false
    @page_title = t("Faculty")
    heading = helpers.tag.h1(@page_title, class: "screenreader-only")
    js_bundle :faculty
    render html: heading + helpers.tag.div(id: "faculty"), layout: true
  end
end
