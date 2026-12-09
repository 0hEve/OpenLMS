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

# The Dean's side of office hours, called by the `openlms` MCP server
# (office_hours_* tools) with the AI professor's token. Only the AI faculty
# (site admins) on this Mac may call it.
class OfficeHoursApiController < ApplicationController
  before_action :require_user
  before_action :require_faculty

  def create_widget
    widget = OpenLms::OfficeHours.build_widget(params.require(:widget))
    lane_store.update do |state|
      state["pending_widgets"] = (state["pending_widgets"] << widget).last(3)
      state
    end
    render json: { widget:, note: "Shown under your reply when this turn ends." }
  rescue OpenLms::OfficeHours::Invalid => e
    render json: { errors: [{ message: e.message }] }, status: :unprocessable_content
  end

  def update_plan
    raw = params.require(:plan)
    plan = threads = nil
    store.update do |state|
      plan = state["plan"] = OpenLms::OfficeHours.merge_plan(state["plan"], raw)
      OpenLms::OfficeHours.close_settled_widgets!(state, raw)
      threads = Array(state["threads"]).pluck("id")
      state
    end
    # Every thread shares this plan, so a form it settles is moot in all of them.
    threads.each do |id|
      store.thread(id).update { |state| OpenLms::OfficeHours.close_settled_widgets!(state, raw, plan:) }
    end
    render json: { plan: OpenLms::OfficeHours.present_plan(plan) }
  rescue OpenLms::OfficeHours::Invalid => e
    render json: { errors: [{ message: e.message }] }, status: :unprocessable_content
  end

  # The Dean folds forms the learner answered in chat or moved on from.
  def close_widgets
    ids = Array(params.require(:ids)).map(&:to_s)
    closed = lane_store.update { |state| OpenLms::OfficeHours.close_widgets!(state) { |w| ids.include?(w["id"]) } }
    return render json: { errors: [{ message: "No open form has those ids." }] }, status: :unprocessable_content if closed.empty?

    render json: { closed: }
  end

  private

  def store
    @store ||= OpenLms::OfficeHours.new
  end

  # The office-hours thread the Dean run answers in (OPENLMS_LANE); main when absent.
  def lane_store
    thread = params[:lane].to_s[/\Aoffice-hours:(th_[a-f0-9]{12})\z/, 1]
    thread ? store.thread(thread) : store
  end

  def require_faculty
    return if OpenLms.local_request?(request) && Account.site_admin.grants_right?(@current_user, :manage)

    render json: { errors: [{ message: "Only the AI faculty can use office hours tools." }] }, status: :forbidden
  end
end
