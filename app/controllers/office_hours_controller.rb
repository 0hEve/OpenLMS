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

# Office hours in the Faculty tab: the learner's side of the conversation with
# the Dean of Faculty (see OpenLms::Dean). JSON only; the learner on this Mac
# is the only one who can reach it, because every turn starts an agent run.
class OfficeHoursController < ApplicationController
  before_action :require_user
  before_action :require_local_request

  def show
    relay { dean.sync }
  end

  def create
    relay do
      if params[:widget_id].present?
        dean.submit(widget_id: params[:widget_id].to_s, response: params[:response])
      else
        dean.submit(text: params[:text])
      end
    end
  end

  def retry
    relay { dean.retry }
  end

  def cancel
    relay { dean.cancel }
  end

  def destroy
    relay { dean.reset }
  end

  private

  def dean
    @dean ||= OpenLms::Dean.new
  end

  def relay
    render json: present(yield)
  rescue OpenLms::Dean::Busy
    render_error(t("The Dean is still answering."), :conflict)
  rescue OpenLms::OfficeHours::Invalid => e
    render_error(e.message, :unprocessable_content)
  rescue OpenLms::AgentRuntime::Unavailable => e
    render_error(e.message, :service_unavailable, code: "runtime_unavailable", state: present(dean.store.read))
  rescue OpenLms::AgentRuntime::Error => e
    render_error(e.message, e.status.between?(400, 599) ? e.status : 502, state: present(dean.store.read))
  end

  # The learner never sees what is still queued for the Dean's next reply.
  def present(state)
    state.except("pending_widgets", "session")
  end

  def render_error(message, status, code: nil, state: nil)
    render json: { error: message, code:, state: }.compact, status:
  end

  def require_local_request
    return if OpenLms.local_request?(request)

    render_error(t("Office hours are only open on this Mac."), :forbidden)
  end
end
