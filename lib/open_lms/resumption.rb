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
  # The learner's chats (office hours with the Dean, each course's Professor tab) keep their
  # turns here, so when a usage limit cuts one off, OpenLMS carries it on once the agent
  # runtime says usage is back. Only chats a limit interrupted start a turn.
  module Resumption
    INTERRUPTED_NOTE = "Your last turn was cut off when the model ran out of usage. Continue where you left off: " \
                       "first check what you already did this turn (plan changes, forms, instructions to professors, " \
                       "course changes), do none of it twice, then finish answering the learner."

    PROVIDERS = { "anthropic" => "Anthropic", "openai" => "OpenAI" }.freeze

    def self.paused_message(limit, who)
      provider = PROVIDERS[limit.to_h["provider"]] || "The model's"
      "Paused: #{provider} usage limit reached. #{who} carries on when usage is back."
    end

    # Resumes every interrupted chat thread; returns their lanes.
    def self.resume_all(runtime: AgentRuntime.new)
      resumed = []
      hours = OfficeHours.new
      (["main"] + Array(hours.read["threads"]).pluck("id")).each do |thread|
        dean = Dean.new(store: hours, runtime:, thread:)
        resumed << dean.lane if attempt(dean.lane) { dean.resume }
      end
      Dir.glob(File.join(ProfessorChat.faculty_dir, "state", "professor-chat", "course-*")).each do |dir|
        course_id = dir[/course-(\d+)\z/, 1]
        next unless course_id && ProfessorChat.available?(course_id)

        main = OfficeHours.new(dir:, migrate_legacy: false)
        (["main"] + Array(main.read["threads"]).pluck("id")).each do |thread|
          chat = ProfessorChat.new(course_id:, thread:, runtime:, store: main)
          resumed << chat.lane if attempt(chat.lane) { chat.resume }
        end
      end
      resumed
    end

    # One thread failing to resume must not stop the others.
    def self.attempt(lane)
      yield
    rescue OfficeHours::Invalid, Dean::Busy, ProfessorChat::Busy, AgentRuntime::Unavailable, AgentRuntime::Error => e
      Rails.logger.warn("[resume] #{lane}: #{e.message}")
      false
    end
  end
end
