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
  # Office hours state store: the learner's single persistent conversation with
  # the Dean of Faculty (Chief of Staff).
  #
  # State lives outside the Dean's writable workspace in host-owned
  # $OPENLMS_HOME/faculty/state/office-hours/session.json (guarded by flock,
  # 0600, atomic rename), so the Dean can never bypass validation by editing
  # session.json with its file tools.
  class OfficeHours
    class Invalid < StandardError; end

    WIDGET_KINDS = %w[choice quiz availability material proposal].freeze
    DAYS = %w[mon tue wed thu fri sat sun].freeze
    WDAY_KEYS = %w[sun mon tue wed thu fri sat].freeze
    COURSE_STATUSES = %w[placed review full].freeze
    GOAL_STAGES = %w[intake placement planning proposed approved building teaching completed].freeze
    MAX_MESSAGES = 1500
    MAX_TEXT = 20_000
    MAX_GOALS = 12

    def self.home
      ENV["OPENLMS_HOME"].presence || File.join(Dir.home, "Library", "Application Support", "OpenLMS")
    end

    def self.state_dir
      File.join(home, "faculty", "state", "office-hours")
    end

    def self.legacy_file
      File.join(home, "faculty", "office-hours", "session.json")
    end

    attr_reader :dir

    def initialize(dir: self.class.state_dir, migrate_legacy: dir == self.class.state_dir)
      @dir = dir
      @migrate_legacy = migrate_legacy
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

    def blank
      {
        "version" => 2,
        "session" => nil,
        "run" => nil,
        "compaction" => blank_compaction,
        "messages" => [],
        "pending_widgets" => [],
        "plan" => blank_plan,
        "updated_at" => nil
      }
    end

    def blank_compaction
      {
        "summary" => nil,
        "through" => nil,
        "at" => nil,
        "count" => 0,
        "last_attempt_at" => nil,
        "attempts" => 0,
        "last_outcome" => nil
      }
    end

    def blank_plan
      {
        "goals" => [],
        "knowledge" => nil,
        "availability" => nil,
        "materials" => [],
        "pace" => 1.0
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
      raw = stringify(raw)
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

    def self.build_widget(raw)
      raw = stringify(raw)
      kind = raw["kind"].to_s
      raise Invalid, "kind must be one of #{WIDGET_KINDS.join(", ")}" unless WIDGET_KINDS.include?(kind)

      widget = { "id" => "w_#{SecureRandom.hex(6)}", "kind" => kind, "title" => short(raw["title"], 300) }
      case kind
      when "choice"
        widget["options"] = list(raw["options"], "options", min: 2, max: 12) { |o, i| { "id" => short(o["id"].presence || "o#{i + 1}", 60), "label" => short!(o["label"], 200, "option label"), "hint" => short(o["hint"], 300) }.compact }
        widget["multiple"] = raw["multiple"] == true
        widget["allow_other"] = raw["allow_other"] == true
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

    # Merge the Dean's update into the plan. Supports both multi-goal `goals`
    # and shorthand `goal` / `path` / `stage`. Projection is never stored—it is
    # derived dynamically from availability, pace, and syllabus_hours.
    def self.merge_plan(plan, raw)
      raw = stringify(raw)
      plan = normalize_plan(plan)

      if raw.key?("goals")
        plan["goals"] = Array(raw["goals"]).first(MAX_GOALS).map.with_index { |g, i| normalize_goal(g, i) }
      end

      if raw.key?("goal") || raw.key?("path") || raw.key?("stage")
        target = active_goal(plan)
        if raw.key?("goal")
          g = raw["goal"] || {}
          if g.blank?
            plan["goals"].delete(target) if target
            target = nil
          else
            if target.nil?
              target = { "id" => short(g["id"], 60) || "goal_#{plan["goals"].length + 1}", "stage" => "intake", "path" => [] }
              plan["goals"] << target
            end
            target["id"] = short(g["id"], 60) || target["id"]
            target["text"] = short!(g["text"], 1000, "goal text")
            target["breadth"] = enum(g["breadth"], %w[broad focused specific]) if g.key?("breadth")
            target["summary"] = short(g["summary"], 1000) if g.key?("summary")
            target.compact!
          end
        end
        if raw.key?("path")
          target ||= begin
            g = { "id" => "goal_#{plan["goals"].length + 1}", "text" => "Learning plan", "stage" => "planning", "path" => [] }
            plan["goals"] << g
            g
          end
          target["path"] = Array(raw["path"]).first(30).map { |c| course(c) }
        end
        if raw.key?("stage") && target
          target["stage"] = enum(raw["stage"], GOAL_STAGES) || target["stage"]
        end
      end

      if raw.key?("knowledge")
        k = raw["knowledge"] || {}
        plan["knowledge"] = k.blank? ? nil : { "summary" => short(k["summary"], 1000), "strengths" => strings(k["strengths"]), "gaps" => strings(k["gaps"]), "evidence" => short(k["evidence"], 500) }.compact
      end

      if raw.key?("materials")
        plan["materials"] = Array(raw["materials"]).first(20).map do |m|
          ref = short!(m["ref"], 2000, "material ref")
          { "kind" => enum(m["kind"], %w[folder url library]) || material_kind(ref) || "library", "ref" => ref, "label" => short(m["label"], 200), "status" => enum(m["status"], %w[linked reading read refused]) || "linked", "note" => short(m["note"], 500) }.compact
        end
      end

      if raw.key?("pace")
        pace = raw["pace"].to_f
        raise Invalid, "pace must be between 0.5 and 2.0" unless pace.between?(0.5, 2.0)

        plan["pace"] = pace.round(2)
      end

      plan.delete("projection")
      plan
    end

    # Lift legacy v1 single-goal plans into the v2 multi-goal shape.
    def self.normalize_plan(raw)
      plan = (raw || {}).deep_dup
      goals = Array(plan["goals"])
      if goals.empty? && (plan["goal"].present? || Array(plan["path"]).any?)
        g = plan["goal"] || {}
        goals = [{
          "id" => short(g["id"], 60) || "goal_1",
          "text" => short(g["text"], 1000) || "Learning plan",
          "breadth" => enum(g["breadth"], %w[broad focused specific]),
          "summary" => short(g["summary"], 1000),
          "stage" => enum(plan["stage"], GOAL_STAGES) || "intake",
          "path" => Array(plan["path"]).map { |c| course(c) }
        }.compact]
      end
      {
        "goals" => goals,
        "knowledge" => plan["knowledge"],
        "availability" => plan["availability"],
        "materials" => Array(plan["materials"]),
        "pace" => (plan["pace"].to_f.positive? ? plan["pace"].to_f.clamp(0.5, 2.0).round(2) : 1.0)
      }
    end

    def self.active_goal(plan)
      goals = Array(plan["goals"])
      goals.reverse.find { |g| g["stage"] != "completed" } || goals.last
    end

    # Derived projection: computed on read from syllabus_hours (preferring live
    # course state from the faculty roster when course_id exists), weekly
    # availability, and pace. Never persisted, so availability/hours changes
    # never leave a stale finish date.
    def self.today
      (defined?(Time.zone) && Time.zone) ? Time.zone.today : Time.now.utc.to_date
    end

    def self.compute_projection(plan, roster: nil, today: self.today)
      plan = normalize_plan(plan)
      roster_hours = {}
      Array(roster && roster["courses"]).each do |c|
        cid = c["course_id"].to_i
        hrs = c["syllabus_hours"].to_f
        roster_hours[cid] = hrs if cid.positive? && hrs.positive?
      end

      open_courses = plan["goals"]
                     .reject { |g| g["stage"] == "completed" }
                     .flat_map { |g| Array(g["path"]) }
                     .reject { |c| c["status"] == "placed" }

      effective_hours = open_courses.map do |c|
        cid = c["course_id"].to_i
        (cid.positive? && roster_hours[cid]) || c["syllabus_hours"].to_f
      end

      open_count = open_courses.length
      drafted = effective_hours.count(&:positive?)
      total_hours = effective_hours.sum.round(1)
      pace = (plan["pace"] || 1.0).to_f.clamp(0.5, 2.0)

      if open_count.zero?
        return {
          "finish_on" => nil,
          "total_hours" => 0.0,
          "pace" => pace,
          "drafted" => 0,
          "open_count" => 0,
          "pending_reason" => "Appears once the faculty has drafted your syllabi."
        }
      end

      if drafted < open_count
        return {
          "finish_on" => nil,
          "total_hours" => total_hours,
          "pace" => pace,
          "drafted" => drafted,
          "open_count" => open_count,
          "pending_reason" => "Appears once the faculty has drafted every syllabus (#{drafted} of #{open_count} so far)."
        }
      end

      avail = plan["availability"]
      days_map = (avail && avail["days"]).is_a?(Hash) ? avail["days"] : {}
      weekly = days_map.values.sum(&:to_f).round(2)
      if weekly <= 0
        return {
          "finish_on" => nil,
          "total_hours" => total_hours,
          "pace" => pace,
          "drafted" => drafted,
          "open_count" => open_count,
          "pending_reason" => "Share your weekly study hours to project a finish date."
        }
      end

      remaining = (total_hours * pace).round(2)
      full_weeks = (remaining / weekly).floor
      # Keep at least one week to walk day-by-day so the final study day is exact.
      skip_weeks = [full_weeks - 1, 0].max
      remaining -= skip_weeks * weekly
      cursor = today + (skip_weeks * 7)

      # Walk forward from tomorrow (or end of skipped weeks) to find exact finish day.
      366.times do
        cursor += 1
        hours_today = days_map[WDAY_KEYS[cursor.wday]].to_f
        next unless hours_today.positive?

        remaining -= hours_today
        break if remaining <= 1e-6
      end

      {
        "finish_on" => cursor.iso8601,
        "total_hours" => total_hours,
        "effective_hours" => (total_hours * pace).round(1),
        "pace" => pace,
        "drafted" => drafted,
        "open_count" => open_count,
        "pending_reason" => nil
      }
    end

    # Decorate plan for API/UI/prompt with derived projection + live roster hours.
    def self.present_plan(plan, roster: nil, today: self.today)
      normalized = normalize_plan(plan)
      roster_by_id = Array(roster && roster["courses"]).index_by { |c| c["course_id"].to_i }
      enriched_goals = normalized["goals"].map do |g|
        path = Array(g["path"]).map do |c|
          cid = c["course_id"].to_i
          live = cid.positive? ? roster_by_id[cid] : nil
          next c unless live

          c.merge(
            "syllabus_hours" => live["syllabus_hours"] || c["syllabus_hours"],
            "department" => live["department_name"] || c["department"],
            "runtime_state" => live["state"],
            "status_note" => live["status_note"]
          ).compact
        end
        g.merge("path" => path)
      end
      normalized.merge(
        "goals" => enriched_goals,
        "projection" => compute_projection(normalized, roster:, today:)
      )
    end

    def self.normalize_goal(raw, index = 0)
      raw = stringify(raw)
      {
        "id" => short(raw["id"], 60) || "goal_#{index + 1}",
        "text" => short!(raw["text"], 1000, "goal text"),
        "breadth" => enum(raw["breadth"], %w[broad focused specific]),
        "summary" => short(raw["summary"], 1000),
        "stage" => enum(raw["stage"], GOAL_STAGES) || "intake",
        "path" => Array(raw["path"]).first(30).map { |c| course(c) }
      }.compact
    end

    def self.course(raw)
      raw = stringify(raw)
      {
        "code" => short!(raw["code"], 40, "course code"),
        "title" => short!(raw["title"], 200, "course title"),
        "department" => short(raw["department"], 100),
        "status" => enum(raw["status"], COURSE_STATUSES) || "full",
        "why" => short(raw["why"], 500),
        "syllabus_hours" => raw["syllabus_hours"].presence && raw["syllabus_hours"].to_f.clamp(0, 2000).round(1),
        "course_id" => raw["course_id"].presence && raw["course_id"].to_i
      }.compact
    end

    def self.list(value, name, min:, max:)
      items = Array(value).first(max)
      raise Invalid, "#{name} needs at least #{min} item(s)" if items.length < min

      items.each_with_index.map { |item, i| yield(stringify(item), i) }
    end

    # Params, hashes and nil alike, with string keys.
    def self.stringify(raw)
      (raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw.to_h).deep_stringify_keys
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
      maybe_migrate_legacy!
      return blank unless File.exist?(file)

      state = JSON.parse(File.read(file))
      merged = blank.merge(state)
      merged["plan"] = self.class.normalize_plan(merged["plan"])
      merged["compaction"] = blank_compaction.merge(merged["compaction"] || {})
      merged
    rescue JSON::ParserError
      blank
    end

    def maybe_migrate_legacy!
      return unless @migrate_legacy && !File.exist?(file)

      legacy = self.class.legacy_file
      return unless File.exist?(legacy)

      FileUtils.mkdir_p(dir, mode: 0o700)
      raw = JSON.parse(File.read(legacy))
      # Old provider sessions belong to faculty/office-hours/ cwd; clear so the
      # Dean starts cleanly in faculty/dean/ with transcript context.
      raw["session"] = nil
      raw["run"] = nil if raw["run"].is_a?(Hash) && %w[starting queued running].include?(raw["run"]["status"])
      File.write(file, JSON.generate(raw), perm: 0o600)

      # Copy legacy workspace files (placement/answers*.md, syllabi/, etc.) into
      # faculty/dean/ without overwriting existing files.
      legacy_dir = File.dirname(legacy)
      dean_dir = File.join(self.class.home, "faculty", "dean")
      FileUtils.mkdir_p(dean_dir, mode: 0o700)
      Dir.children(legacy_dir).each do |entry|
        next if %w[session.json .lock archive].include?(entry)

        src = File.join(legacy_dir, entry)
        dst = File.join(dean_dir, entry)
        next if File.exist?(dst)

        FileUtils.cp_r(src, dst)
      end
    rescue JSON::ParserError, SystemCallError
      nil
    end

    def write(state)
      if state["messages"].length > MAX_MESSAGES
        overflow = state["messages"].shift(state["messages"].length - MAX_MESSAGES)
        archive_dir = File.join(dir, "archive")
        FileUtils.mkdir_p(archive_dir, mode: 0o700)
        archive_file = File.join(archive_dir, "messages-#{Time.now.utc.strftime("%Y%m%dT%H%M%S")}.jsonl")
        File.open(archive_file, "a", 0o600) do |f|
          overflow.each { |m| f.puts(JSON.generate(m)) }
        end
      end
      state["version"] = 2
      state["plan"] = self.class.normalize_plan(state["plan"])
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
