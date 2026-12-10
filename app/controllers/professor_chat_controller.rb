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

# A course's Professor tab: the learner's chat with the course's AI professor,
# and the threads in which the Dean instructed it (see OpenLms::ProfessorChat).
class ProfessorChatController < ApplicationController
  before_action :require_user
  before_action :require_local_request
  before_action :require_professor

  # The page. `?thread=dean` (the Faculty tab's link) opens the Dean's thread in
  # flight or from the last five minutes, else the main chat.
  def show
    thread = params[:thread].to_s
    thread = OpenLms::ProfessorChat.dean_thread_for(@context.id) || "main" if thread == "dean"
    thread = "main" unless OpenLms::ProfessorChat.thread_id?(thread)

    @page_title = professor_name
    set_active_tab "professor"
    add_crumb(@context.short_name, named_context_url(@context, :context_url))
    add_crumb(t("Professor"))
    js_env({ PROFESSOR_CHAT: { course_id: @context.id, name: professor_name, thread: } })
    js_bundle :faculty
    render html: helpers.tag.h1(@page_title, class: "screenreader-only") + helpers.tag.div(id: "professor-chat"), layout: true
  end

  def state
    relay { chat.sync }
  end

  def create
    relay { chat.submit(text: params[:text], attachments: params[:attachments]) }
  end

  def retry
    relay { chat.retry }
  end

  def cancel
    relay { chat.cancel }
  end

  # Like office hours: a side thread starts with its first message, then gets a short name.
  def create_thread
    id = "th_#{SecureRandom.hex(6)}"
    text = params[:text].to_s
    words = text.presence || Array(params[:attachments]).filter_map { |a| File.basename(a.is_a?(String) ? a : a[:path].to_s).presence }.join(", ")
    main = OpenLms::ProfessorChat.new(course_id: @context.id).main
    @chat = OpenLms::ProfessorChat.new(course_id: @context.id, thread: id, store: main)
    relay do
      main.update { |s| s["threads"].unshift("id" => id, "title" => words.squish.truncate_words(5, omission: "…"), "naming" => true) }
      state = chat.submit(text:, attachments: params[:attachments])
      Thread.new { Rails.application.executor.wrap { name_thread(main, id, words) } }
      state
    rescue
      main.update { |s| s["threads"].reject! { |t| t["id"] == id } }
      raise
    end
  end

  private

  def chat
    @chat ||= OpenLms::ProfessorChat.new(course_id: @context.id, thread: params[:thread_id].presence || "main")
  end

  def name_thread(main, id, text)
    title = OpenLms::AgentRuntime.new.post("/titles", { text: }, timeout: 45)["title"].presence
  rescue OpenLms::AgentRuntime::Unavailable, OpenLms::AgentRuntime::Error
    nil
  ensure
    main.update do |s|
      thread = s["threads"].find { |t| t["id"] == id }
      thread&.delete("naming")
      thread["title"] = title if thread && title
    end
  end

  def professor_name
    ws = OpenLms::ProfessorChat.workspace(@context.id) || {}
    t("%{course} Professor", course: ws["courseCode"].presence || @context.course_code.presence || @context.name)
  end

  def relay
    render json: yield
  rescue OpenLms::ProfessorChat::Busy
    render_error(t("The professor is still answering."), :conflict)
  rescue OpenLms::OfficeHours::Invalid => e
    render_error(e.message, :unprocessable_content)
  rescue OpenLms::AgentRuntime::Unavailable => e
    render_error(e.message, :service_unavailable, code: "runtime_unavailable", state: chat.fallback_state)
  rescue OpenLms::AgentRuntime::Error => e
    render_error(e.message, e.status.between?(400, 599) ? e.status : 502, state: chat.fallback_state)
  end

  def render_error(message, status, code: nil, state: nil)
    render json: { error: message, code:, state: }.compact, status:
  end

  def require_professor
    @context = api_find(Course, params[:course_id])
    return unless authorized_action(@context, @current_user, :read)
    return if OpenLms::ProfessorChat.available?(@context.id)

    request.format.json? ? render_error(t("This course has no professor."), :not_found) : render(status: :not_found, template: "shared/errors/404_message")
  end

  def require_local_request
    return if OpenLms.local_request?(request)

    render_error(t("The professor's chat is only open on this Mac."), :forbidden)
  end
end
