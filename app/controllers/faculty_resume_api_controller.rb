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

# The agent runtime calls this, with the AI professor's token, once usage is back
# after a limit: it carries on the chat turns the limit cut off (OpenLms::Resumption).
class FacultyResumeApiController < ApplicationController
  before_action :require_user
  before_action :require_faculty

  def create
    render json: { resumed: OpenLms::Resumption.resume_all }
  end

  private

  def require_faculty
    return if OpenLms.local_request?(request) && Account.site_admin.grants_right?(@current_user, :manage)

    render json: { errors: [{ message: "Only the AI faculty can resume chats." }] }, status: :forbidden
  end
end
