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
  # Host-owned state for the learner's single persistent Office Hours chat.
  # Stored outside faculty/dean/ in faculty/state/office-hours/session.json
  # (flock + atomic rename, 0600) so the Dean cannot edit its own state directly.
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
    MAX_ATTACHMENTS = 20

    def self.home = ENV["OPENLMS_HOME"].presence || File.join(Dir.home, "Library", "Application Support", "OpenLMS")
    def self.state_dir = File.join(home, "faculty", "state", "office-hours")
    def self.legacy_file = File.join(home, "faculty", "office-hours", "session.json")
    def self.today = (defined?(Time.zone) && Time.zone) ? Time.zone.today : Time.now.utc.to_date

    attr_reader :dir

    def initialize(dir: self.class.state_dir, migrate_legacy: dir == self.class.state_dir)
      @dir = dir
      @migrate_legacy = migrate_legacy
    end

    def file = File.join(dir, "session.json")

    # A side thread's own chat. Main lists the threads in state["threads"] and keeps the plan.
    def thread(id)
      raise Invalid, "Unknown thread." unless id.to_s.match?(/\Ath_[a-f0-9]{12}\z/)

      self.class.new(dir: File.join(dir, "threads", id), migrate_legacy: false)
    end

    def read = with_lock(File::LOCK_SH) { load }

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
        "threads" => [],
        "updated_at" => nil
      }
    end

    def blank_compaction
      { "summary" => nil, "through" => nil, "at" => nil, "count" => 0, "last_attempt_at" => nil, "attempts" => 0, "last_outcome" => nil }
    end

    def blank_plan
      { "goals" => [], "knowledge" => nil, "availability" => nil, "materials" => [], "pace" => 1.0 }
    end

    # --- learner side -------------------------------------------------------

    def self.message(role, text, extra = {})
      { "id" => "msg_#{SecureRandom.hex(6)}", "role" => role, "text" => text.to_s[0, MAX_TEXT], "at" => Time.now.utc.iso8601 }.merge(extra)
    end

    # Files or folders the learner dropped into office hours, kept as paths on
    # this Mac. The Dean reads them where they are; nothing is copied.
    def self.normalize_attachments(raw)
      Array(raw).first(MAX_ATTACHMENTS).map do |item|
        path = (item.is_a?(String) ? item : stringify(item)["path"]).to_s.strip
        raise Invalid, "Attach files from this Mac by dragging them in." unless path.start_with?("/")

        path = File.expand_path(path)
        raise Invalid, "#{File.basename(path)} is no longer on this Mac." unless File.exist?(path)

        { "path" => path, "name" => File.basename(path), "kind" => File.directory?(path) ? "folder" : "file" }
      end.uniq { |a| a["path"] }
    end

    # Every path the learner attached in this chat, for the Dean's read-only access.
    def self.attachment_paths(state)
      Array(state["messages"]).flat_map { |m| Array(m["attachments"]) }.reject { |a| a["refused"] }.pluck("path").uniq.last(50)
    end

    def self.find_widget(state, widget_id)
      state["messages"].each { |m| (m["widgets"] || []).each { |w| return w if w["id"] == widget_id } }
      nil
    end

    def self.normalize_response(widget, raw)
      raw = stringify(raw)
      case widget["kind"]
      when "choice"
        options = widget["options"].index_by { |o| o["id"] }
        ids = (Array(raw["selected"]).map(&:to_s) & options.keys)
        ids = ids.first(1) unless widget["multiple"]
        other = raw["other"].to_s.strip[0, 2000]
        raise Invalid, "Pick an option." if ids.empty? && other.empty?

        labels = ids.map { |id| options[id]["label"] } + [other].compact_blank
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
        availability = normalize_availability(raw)
        [availability, availability_summary(availability)]
      when "material"
        return [{ "skip" => true }, "Nothing for now, use the library"] if raw["skip"].to_s == "true"

        ref = raw["ref"].to_s.strip[0, 2000]
        kind = material_kind(ref)
        raise Invalid, "Paste a link (https://…) or a folder path (/… or ~/…)." unless kind

        ref = File.expand_path(ref) if kind == "folder"
        raise Invalid, "That folder does not exist on this Mac." if kind == "folder" && !File.directory?(ref)

        [{ "kind" => kind, "ref" => ref }, ref]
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

    # Per-day study hours, from the learner's widget or set by the Dean on their behalf.
    def self.normalize_availability(raw)
      days = (stringify(raw)["days"] || {}).to_h.transform_keys { |k| k.to_s.downcase[0, 3] }.slice(*DAYS)
      days = days.transform_values { |v| v.to_f.clamp(0, 24).round(2) }.select { |_, v| v.positive? }
      raise Invalid, "Pick at least one day." if days.empty?

      { "days" => DAYS.filter_map { |d| [d, days[d]] if days[d] }.to_h, "weekly_hours" => days.values.sum.round(2) }
    end

    def self.availability_summary(availability)
      days = availability["days"]
      "#{format_hours(availability["weekly_hours"])} a week: " + DAYS.filter_map { |d| "#{d.capitalize} #{format_hours(days[d])}" if days[d] }.join(", ")
    end

    # Closes the forms a plan update settled on the learner's behalf, so they cannot be
    # answered again: hours the Dean set, material it recorded, a placement quiz or a
    # proposal whose stage the goal has moved past. Forms sent this turn stay, except
    # availability, which the new schedule always replaces. Side threads have no plan of
    # their own, so they pass main's.
    def self.close_settled_widgets!(state, raw, plan: state["plan"])
      raw = stringify(raw)
      stage = GOAL_STAGES.index(active_goal(plan)&.dig("stage")) if raw.key?("stage")
      kinds = []
      kinds << "availability" if raw["availability"].present?
      kinds << "material" if raw.key?("materials")
      kinds << "quiz" if stage && stage > GOAL_STAGES.index("placement")
      kinds << "proposal" if stage && stage > GOAL_STAGES.index("proposed")
      return [] if kinds.empty?

      state["pending_widgets"] = Array(state["pending_widgets"]).reject { |w| w["kind"] == "availability" } if kinds.include?("availability")
      close_widgets!(state, plan:) { |w| kinds.include?(w["kind"]) }
    end

    # Marks open forms from earlier turns as settled by the Dean; returns their ids.
    def self.close_widgets!(state, plan: state["plan"])
      now = Time.now.utc.iso8601
      Array(state["messages"]).flat_map { |m| Array(m["widgets"]) }.filter_map do |w|
        next unless w["response"].nil? && yield(w)

        availability = plan&.dig("availability") if w["kind"] == "availability"
        w["response"] = (availability || {}).merge("set_by" => "dean")
        w["answered_at"] = now
        w["id"]
      end
    end

    def self.open_widgets(state)
      Array(state["messages"]).flat_map { |m| Array(m["widgets"]) }.select { |w| w["response"].nil? }.map { |w| w.slice("id", "kind", "title") }
    end

    def self.material_kind(ref)
      return "url" if ref.match?(%r{\Ahttps?://[^\s]+\z}i)
      return "folder" if ref.start_with?("/", "~/")

      nil
    end

    def self.format_hours(value)
      v = value.to_f
      "#{(v % 1).zero? ? v.to_i : v} h"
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
      when "material"
        widget["note"] = short(raw["note"], 1000)
      when "proposal"
        widget["courses"] = list(raw["courses"], "courses", min: 1, max: 30) { |c, _| course(c) }
        widget["note"] = short(raw["note"], 2000)
      end
      widget.compact.merge("response" => nil)
    end

    def self.merge_plan(plan, raw)
      raw = stringify(raw)
      plan = normalize_plan(plan)

      plan["goals"] = Array(raw["goals"]).first(MAX_GOALS).map.with_index { |g, i| normalize_goal(g, i) } if raw.key?("goals")
      apply_goal_shorthand!(plan, raw) if raw.key?("goal") || raw.key?("path") || raw.key?("stage")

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
      plan["availability"] = normalize_availability(raw["availability"]) if raw["availability"].present?
      if raw.key?("pace")
        pace = raw["pace"].to_f
        raise Invalid, "pace must be between 0.5 and 2.0" unless pace.between?(0.5, 2.0)

        plan["pace"] = pace.round(2)
      end
      plan.delete("projection")
      plan
    end

    def self.apply_goal_shorthand!(plan, raw)
      target = active_goal(plan)
      if raw.key?("goal")
        g = raw["goal"] || {}
        if g.blank?
          plan["goals"].delete(target) if target
          target = nil
        else
          target ||= { "id" => short(g["id"], 60) || "goal_#{plan["goals"].length + 1}", "stage" => "intake", "path" => [] }.tap { |n| plan["goals"] << n }
          target.merge!(
            "id" => short(g["id"], 60) || target["id"],
            "text" => short!(g["text"], 1000, "goal text"),
            "breadth" => g.key?("breadth") ? enum(g["breadth"], %w[broad focused specific]) : target["breadth"],
            "summary" => g.key?("summary") ? short(g["summary"], 1000) : target["summary"]
          ).compact!
        end
      end
      if raw.key?("path")
        target ||= { "id" => "goal_#{plan["goals"].length + 1}", "text" => "Learning plan", "stage" => "planning", "path" => [] }.tap { |n| plan["goals"] << n }
        target["path"] = Array(raw["path"]).first(30).map { |c| course(c) }
      end
      target["stage"] = enum(raw["stage"], GOAL_STAGES) || target["stage"] if raw.key?("stage") && target
    end

    def self.normalize_plan(raw)
      plan = (raw || {}).deep_dup
      goals = Array(plan["goals"])
      if goals.empty? && (plan["goal"].present? || Array(plan["path"]).any?)
        g = plan["goal"] || {}
        goals = [{ "id" => short(g["id"], 60) || "goal_1", "text" => short(g["text"], 1000) || "Learning plan", "breadth" => enum(g["breadth"], %w[broad focused specific]), "summary" => short(g["summary"], 1000), "stage" => enum(plan["stage"], GOAL_STAGES) || "intake", "path" => Array(plan["path"]).map { |c| course(c) } }.compact]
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

    # Derived on read from syllabus_hours (preferring live roster hours), availability, and pace.
    def self.compute_projection(plan, roster: nil, today: self.today)
      plan = normalize_plan(plan)
      roster_hours = Array(roster && roster["courses"]).each_with_object({}) do |c, h|
        h[c["course_id"].to_i] = c["syllabus_hours"].to_f if c["course_id"].to_i.positive? && c["syllabus_hours"].to_f.positive?
      end
      open = plan["goals"].reject { |g| g["stage"] == "completed" }.flat_map { |g| Array(g["path"]) }.reject { |c| c["status"] == "placed" }
      hours = open.map { |c| roster_hours[c["course_id"].to_i] || c["syllabus_hours"].to_f }
      open_count = open.length
      drafted = hours.count(&:positive?)
      total = hours.sum.round(1)
      pace = (plan["pace"] || 1.0).to_f.clamp(0.5, 2.0)
      base = { "finish_on" => nil, "total_hours" => total, "pace" => pace, "drafted" => drafted, "open_count" => open_count }

      return base.merge("pending_reason" => "Appears once the faculty has drafted your syllabi.") if open_count.zero?
      return base.merge("pending_reason" => "Appears once the faculty has drafted every syllabus (#{drafted} of #{open_count} so far).") if drafted < open_count

      days_map = plan.dig("availability", "days").is_a?(Hash) ? plan["availability"]["days"] : {}
      weekly = days_map.values.sum(&:to_f).round(2)
      return base.merge("pending_reason" => "Share your weekly study hours to project a finish date.") if weekly <= 0

      remaining = (total * pace).round(2)
      skip_weeks = [(remaining / weekly).floor - 1, 0].max
      remaining -= skip_weeks * weekly
      cursor = today + (skip_weeks * 7)
      366.times do
        cursor += 1
        h = days_map[WDAY_KEYS[cursor.wday]].to_f
        next unless h.positive?

        remaining -= h
        break if remaining <= 1e-6
      end
      base.merge("finish_on" => cursor.iso8601, "effective_hours" => (total * pace).round(1), "pending_reason" => nil)
    end

    def self.present_plan(plan, roster: nil, today: self.today)
      normalized = normalize_plan(plan)
      by_id = Array(roster && roster["courses"]).index_by { |c| c["course_id"].to_i }
      goals = normalized["goals"].map do |g|
        path = Array(g["path"]).map do |c|
          live = c["course_id"].to_i.positive? ? by_id[c["course_id"].to_i] : nil
          live ? c.merge("syllabus_hours" => live["syllabus_hours"] || c["syllabus_hours"], "department" => live["department_name"] || c["department"], "runtime_state" => live["state"], "status_note" => live["status_note"]).compact : c
        end
        g.merge("path" => path)
      end
      normalized.merge("goals" => goals, "projection" => compute_projection(normalized, roster:, today:))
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

    def self.stringify(raw) = (raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw.to_h).deep_stringify_keys
    def self.strings(value) = Array(value).map { |s| short(s, 200) }.compact_blank.first(20)
    def self.enum(value, allowed) = allowed.include?(value.to_s) ? value.to_s : nil
    def self.short(value, max) = value.nil? ? nil : value.to_s.strip[0, max].presence
    def self.short!(value, max, name) = short(value, max) || raise(Invalid, "#{name} is required")

    private

    def load
      maybe_migrate_legacy!
      return blank unless File.exist?(file)

      state = blank.merge(JSON.parse(File.read(file)))
      state["plan"] = self.class.normalize_plan(state["plan"])
      state["compaction"] = blank_compaction.merge(state["compaction"] || {})
      state
    rescue JSON::ParserError
      blank
    end

    def maybe_migrate_legacy!
      return unless @migrate_legacy && !File.exist?(file) && File.exist?(self.class.legacy_file)

      FileUtils.mkdir_p(dir, mode: 0o700)
      raw = JSON.parse(File.read(self.class.legacy_file))
      raw["session"] = nil
      raw["run"] = nil if raw["run"].is_a?(Hash) && %w[starting queued running].include?(raw["run"]["status"])
      File.write(file, JSON.generate(raw), perm: 0o600)

      legacy_dir = File.dirname(self.class.legacy_file)
      dean_dir = File.join(self.class.home, "faculty", "dean")
      FileUtils.mkdir_p(dean_dir, mode: 0o700)
      Dir.children(legacy_dir).each do |entry|
        next if %w[session.json .lock archive].include?(entry)

        dst = File.join(dean_dir, entry)
        FileUtils.cp_r(File.join(legacy_dir, entry), dst) unless File.exist?(dst)
      end
    rescue JSON::ParserError, SystemCallError
      nil
    end

    def write(state)
      if state["messages"].length > MAX_MESSAGES
        overflow = state["messages"].shift(state["messages"].length - MAX_MESSAGES)
        archive_dir = File.join(dir, "archive")
        FileUtils.mkdir_p(archive_dir, mode: 0o700)
        File.open(File.join(archive_dir, "messages-#{Time.now.utc.strftime("%Y%m%dT%H%M%S")}.jsonl"), "a", 0o600) do |f|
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
