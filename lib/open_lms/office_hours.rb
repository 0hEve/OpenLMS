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

require "fileutils"
require "securerandom"

module OpenLms
  # Office hours: the learner's conversation with the Dean of Faculty, the agent
  # that turns a goal into a learning path. Nothing here decides what to teach.
  # The Dean runs in the agent runtime (Codex or Claude) and, through the
  # `openlms` MCP server, posts the structured questions the learner answers
  # (widgets) and writes the learning plan shown beside the chat.
  #
  # One conversation per learner, kept as JSON in
  # $OPENLMS_HOME/faculty/office-hours/session.json and guarded by a file lock,
  # because Rails (learner side) and the MCP server (agent side, through the
  # API) write it concurrently.
  class OfficeHours
    class Invalid < StandardError; end

    WIDGET_KINDS = %w[choice ratings quiz availability material proposal].freeze
    DAYS = %w[mon tue wed thu fri sat sun].freeze
    COURSE_STATUSES = %w[placed review full].freeze
    MAX_MESSAGES = 400
    MAX_TEXT = 20_000

    def self.home
      ENV["OPENLMS_HOME"].presence || File.join(Dir.home, "Library", "Application Support", "OpenLMS")
    end

    def self.workspace
      File.join(home, "faculty", "office-hours")
    end

    attr_reader :dir

    def initialize(dir: self.class.workspace)
      @dir = dir
    end

    def file
      File.join(dir, "session.json")
    end

    def read
      with_lock(File::LOCK_SH) { load }
    end

    # Read, change and write the state under one exclusive lock.
    def update
      with_lock(File::LOCK_EX) do
        state = load
        result = yield state
        write(state)
        result
      end
    end

    def reset!
      with_lock(File::LOCK_EX) do
        if File.exist?(file)
          archive = File.join(dir, "archive")
          FileUtils.mkdir_p(archive, mode: 0o700)
          FileUtils.mv(file, File.join(archive, "session-#{Time.now.utc.strftime("%Y%m%dT%H%M%S")}.json"))
        end
        blank
      end
    end

    def blank
      {
        "version" => 1,
        "session" => nil,
        "run" => nil,
        "messages" => [],
        "pending_widgets" => [],
        "plan" => blank_plan,
        "updated_at" => nil
      }
    end

    def blank_plan
      {
        "goal" => nil,
        "knowledge" => nil,
        "availability" => nil,
        "materials" => [],
        "path" => [],
        "projection" => nil,
        "stage" => "intake"
      }
    end

    # --- learner side -------------------------------------------------------

    def self.message(role, text, extra = {})
      {
        "id" => "msg_#{SecureRandom.hex(6)}",
        "role" => role,
        "text" => text.to_s[0, MAX_TEXT],
        "at" => Time.now.utc.iso8601
      }.merge(extra)
    end

    def self.find_widget(state, widget_id)
      state["messages"].each do |m|
        (m["widgets"] || []).each { |w| return w if w["id"] == widget_id }
      end
      nil
    end

    # Validates a learner's answer to a widget and returns [response, summary],
    # where summary is the learner-visible chat line and the agent prompt.
    def self.normalize_response(widget, raw)
      raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : (raw || {})
      raw = raw.deep_stringify_keys
      case widget["kind"]
      when "choice"
        ids = Array(raw["selected"]).map(&:to_s)
        options = widget["options"].index_by { |o| o["id"] }
        ids &= options.keys
        ids = ids.first(1) unless widget["multiple"]
        other = raw["other"].to_s.strip[0, 2000]
        raise Invalid, "Pick an option." if ids.empty? && other.empty?

        labels = ids.map { |id| options[id]["label"] }
        labels << other if other.present?
        [{ "selected" => ids, "other" => other.presence }.compact, labels.join(", ")]
      when "ratings"
        topics = widget["topics"].pluck("id")
        scale = widget["scale"]
        ratings = (raw["ratings"] || {}).to_h.select { |k, v| topics.include?(k) && v.to_s.match?(/\A\d+\z/) && v.to_i < scale.length }
        ratings = ratings.transform_values(&:to_i)
        summary = widget["topics"].filter_map { |t| "#{t["label"]}: #{scale[ratings[t["id"]]]}" if ratings.key?(t["id"]) }
        [{ "ratings" => ratings }, summary.any? ? summary.join("; ") : "Not sure, quiz me"]
      when "quiz"
        answers = {}
        widget["questions"].each do |q|
          value = (raw["answers"] || {})[q["id"]]
          next if value.nil?

          answers[q["id"]] = if value.to_s == "unsure"
                               "unsure"
                             elsif q["options"].present?
                               idx = value.to_s.to_i
                               raise Invalid, "Unknown answer." unless value.to_s.match?(/\A\d+\z/) && idx < q["options"].length

                               idx
                             else
                               value.to_s[0, 4000]
                             end
        end
        raise Invalid, "Answer at least one question." if answers.empty?

        [{ "answers" => answers }, "Answered #{answers.size} of #{widget["questions"].size} questions"]
      when "availability"
        days = (raw["days"] || {}).to_h.slice(*DAYS).transform_values { |v| v.to_f.clamp(0, 24).round(2) }.select { |_, v| v.positive? }
        raise Invalid, "Pick at least one day." if days.empty?

        weekly = days.values.sum.round(2)
        summary = "#{format_hours(weekly)} a week: " + DAYS.filter_map { |d| "#{d.capitalize} #{format_hours(days[d])}" if days[d] }.join(", ")
        [{ "days" => days, "weekly_hours" => weekly }, summary]
      when "material"
        if raw["skip"].to_s == "true"
          [{ "skip" => true }, "Nothing for now, use the library"]
        else
          ref = raw["ref"].to_s.strip[0, 2000]
          kind = material_kind(ref)
          raise Invalid, "Paste a link (https://…) or a folder path (/… or ~/…)." unless kind

          ref = File.expand_path(ref) if kind == "folder"
          raise Invalid, "That folder does not exist on this Mac." if kind == "folder" && !File.directory?(ref)

          [{ "kind" => kind, "ref" => ref }, ref]
        end
      when "proposal"
        decision = raw["decision"].to_s
        raise Invalid, "Unknown decision." unless %w[approve change].include?(decision)

        note = raw["note"].to_s.strip[0, 4000]
        summary = (decision == "approve") ? "Approve and start" : "Change something: #{note.presence || "(no details)"}"
        [{ "decision" => decision, "note" => note.presence }.compact, summary]
      else
        raise Invalid, "Unknown widget."
      end
    end

    def self.material_kind(ref)
      return "url" if ref.match?(%r{\Ahttps?://[^\s]+\z}i)
      return "folder" if ref.start_with?("/", "~/")

      nil
    end

    def self.format_hours(value)
      value = value.to_f
      value = value.to_i if (value % 1).zero?
      "#{value} h"
    end

    # --- agent side (MCP) ---------------------------------------------------

    # A structured question from the Dean. It is queued and attached to the
    # Dean's reply when the run that asked it finishes.
    def self.build_widget(raw)
      raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
      raw = raw.deep_stringify_keys
      kind = raw["kind"].to_s
      raise Invalid, "kind must be one of #{WIDGET_KINDS.join(", ")}" unless WIDGET_KINDS.include?(kind)

      widget = { "id" => "w_#{SecureRandom.hex(6)}", "kind" => kind, "title" => short(raw["title"], 300) }
      case kind
      when "choice"
        widget["options"] = list(raw["options"], "options", min: 2, max: 12) { |o, i| { "id" => short(o["id"].presence || "o#{i + 1}", 60), "label" => short!(o["label"], 200, "option label"), "hint" => short(o["hint"], 300) }.compact }
        widget["multiple"] = raw["multiple"] == true
        widget["allow_other"] = raw["allow_other"] == true
      when "ratings"
        widget["topics"] = list(raw["topics"], "topics", min: 1, max: 20) { |t, i| { "id" => short(t["id"].presence || "t#{i + 1}", 60), "label" => short!(t["label"], 200, "topic label"), "hint" => short(t["hint"], 300) }.compact }
        scale = Array(raw["scale"]).map { |s| short(s, 40) }.compact_blank
        widget["scale"] = scale.length.between?(2, 6) ? scale : ["Never seen it", "Heard of it", "Can use it", "Could teach it"]
      when "quiz"
        widget["questions"] = list(raw["questions"], "questions", min: 1, max: 20) do |q, i|
          options = Array(q["options"]).map { |o| short(o, 500) }.compact_blank.first(8)
          { "id" => short(q["id"].presence || "q#{i + 1}", 60), "prompt" => short!(q["prompt"], 4000, "question prompt"), "topic" => short(q["topic"], 200), "options" => options.presence }.compact
        end
      when "availability", "material"
        widget["note"] = short(raw["note"], 1000)
      when "proposal"
        widget["courses"] = list(raw["courses"], "courses", min: 1, max: 30) { |c, _| course(c) }
        widget["note"] = short(raw["note"], 2000)
      end
      widget.compact.merge("response" => nil)
    end

    # Merge the Dean's update into the plan. A finish date is only accepted
    # once every course the learner still has to take carries hours from a
    # drafted syllabus: before that there is nothing to estimate from.
    def self.merge_plan(plan, raw)
      raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
      raw = raw.deep_stringify_keys
      if raw.key?("goal")
        g = raw["goal"] || {}
        plan["goal"] = g.blank? ? nil : { "text" => short!(g["text"], 1000, "goal text"), "breadth" => enum(g["breadth"], %w[broad focused specific]), "summary" => short(g["summary"], 1000) }.compact
      end
      if raw.key?("knowledge")
        k = raw["knowledge"] || {}
        plan["knowledge"] = k.blank? ? nil : { "summary" => short(k["summary"], 1000), "strengths" => strings(k["strengths"]), "gaps" => strings(k["gaps"]), "evidence" => short(k["evidence"], 500) }.compact
      end
      plan["path"] = Array(raw["path"]).first(30).map { |c| course(c) } if raw.key?("path")
      if raw.key?("materials")
        plan["materials"] = Array(raw["materials"]).first(20).map do |m|
          ref = short!(m["ref"], 2000, "material ref")
          { "kind" => enum(m["kind"], %w[folder url library]) || material_kind(ref) || "library", "ref" => ref, "label" => short(m["label"], 200), "status" => enum(m["status"], %w[linked reading read refused]) || "linked", "note" => short(m["note"], 500) }.compact
        end
      end
      plan["stage"] = enum(raw["stage"], %w[intake placement planning proposed approved building teaching]) || plan["stage"] if raw.key?("stage")
      if raw.key?("projection")
        projection = raw["projection"]
        if projection.blank?
          plan["projection"] = nil
        else
          open = plan["path"].reject { |c| c["status"] == "placed" }
          missing = open.reject { |c| c["syllabus_hours"].to_f.positive? }
          raise Invalid, "Set the path and draft its syllabi first: a finish date needs syllabus hours for every course still to take." if open.empty?
          raise Invalid, "Draft the syllabus for #{missing.pluck("code").join(", ")} first: a finish date needs syllabus hours for every course still to take." if missing.any?
          raise Invalid, "Ask for the learner's weekly availability before projecting a finish date." if plan.dig("availability", "weekly_hours").to_f <= 0

          finish = Date.iso8601(projection["finish_on"].to_s)
          plan["projection"] = {
            "finish_on" => finish.iso8601,
            "total_hours" => open.sum { |c| c["syllabus_hours"].to_f }.round(1),
            "basis" => short(projection["basis"], 1000)
          }.compact
        end
      end
      plan
    rescue Date::Error
      raise Invalid, "projection.finish_on must be an ISO date (YYYY-MM-DD)."
    end

    def self.course(raw)
      raw = raw.to_h.deep_stringify_keys
      {
        "code" => short!(raw["code"], 40, "course code"),
        "title" => short!(raw["title"], 200, "course title"),
        "status" => enum(raw["status"], COURSE_STATUSES) || "full",
        "why" => short(raw["why"], 500),
        "syllabus_hours" => raw["syllabus_hours"].presence && raw["syllabus_hours"].to_f.clamp(0, 2000).round(1),
        "course_id" => raw["course_id"].presence && raw["course_id"].to_i
      }.compact
    end

    def self.list(value, name, min:, max:)
      items = Array(value).first(max)
      raise Invalid, "#{name} needs at least #{min} item(s)" if items.length < min

      items.each_with_index.map { |item, i| yield(item.to_h.deep_stringify_keys, i) }
    end

    def self.strings(value)
      Array(value).map { |s| short(s, 200) }.compact_blank.first(20)
    end

    def self.enum(value, allowed)
      allowed.include?(value.to_s) ? value.to_s : nil
    end

    def self.short(value, max)
      value.nil? ? nil : value.to_s.strip[0, max].presence
    end

    def self.short!(value, max, name)
      short(value, max) || raise(Invalid, "#{name} is required")
    end

    private

    def load
      return blank unless File.exist?(file)

      state = JSON.parse(File.read(file))
      blank.merge(state).tap { |s| s["plan"] = blank_plan.merge(s["plan"] || {}) }
    rescue JSON::ParserError
      blank
    end

    def write(state)
      state["messages"] = state["messages"].last(MAX_MESSAGES)
      state["updated_at"] = Time.now.utc.iso8601
      tmp = "#{file}.#{Process.pid}.tmp"
      File.write(tmp, JSON.generate(state), perm: 0o600)
      File.rename(tmp, file)
    end

    def with_lock(mode)
      FileUtils.mkdir_p(dir, mode: 0o700)
      File.open(File.join(dir, ".lock"), File::RDWR | File::CREAT, 0o600) do |lock|
        lock.flock(mode)
        yield
      end
    end
  end
end
