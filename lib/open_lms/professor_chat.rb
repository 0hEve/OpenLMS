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
  # The learner's chat with one course's professor (the course's Professor tab),
  # with side threads like office hours. Each instruction or consultation the Dean
  # sends the professor is a further, read-only thread: the assignment's exchange
  # from the agent runtime's ledger. State lives in
  # faculty/state/professor-chat/course-<id>/ (see OfficeHours for the store).
  class ProfessorChat
    TAIL_MESSAGES = 12
    STARTING_STALE_SECONDS = 90
    # A Dean thread this recent is still the one the Faculty tab's link opens.
    RECENT_SECONDS = 300
    DEAN_THREAD = /\Aas_[a-f0-9]{12}\z/
    ACTIVE = %w[starting queued running].freeze
    ACTIVITY_EVENTS = %w[tool.started tool.completed message].freeze
    # After a failed naming call, a Dean thread keeps its stand-in title this long before a retry.
    NAMING_RETRY_SECONDS = 600
    NAMING = { lock: Mutex.new, busy: Set.new, failed: {} } # rubocop:disable Style/MutableConstant

    SYSTEM_PROMPT = <<~TEXT
      The learner is talking to you directly in your course's chat on OpenLMS (its Professor tab).
      Answer as their professor: explain, tutor, work through problems with them, give feedback, and
      say what to study next. Read MEMORY.md first, and check the course in the LMS when the question
      is about their work, grades or schedule. Keep replies short and conversational (light Markdown
      at most) and ask at most one thing per turn.
      When they ask you to change the course (content, practice, pace, dates or grades), you decide:
      do it with your tools if it serves their learning, or say why not and what you would do instead.
      Never claim a change you did not make. Keep durable facts about the learner in memory/ notes
      linked from MEMORY.md.
    TEXT

    class Busy < StandardError; end

    def self.faculty_dir = File.join(OfficeHours.home, "faculty")
    def self.state_dir(course_id) = File.join(faculty_dir, "state", "professor-chat", "course-#{course_id.to_i}")

    # The course's professor workspace record (faculty/state/<id>.json), or nil.
    def self.workspace(course_id)
      file = File.join(faculty_dir, "state", "#{course_id.to_i}.json")
      File.file?(file) ? JSON.parse(File.read(file)) : nil
    rescue JSON::ParserError, SystemCallError
      nil
    end

    # Whether the course has a professor to talk to: provisioned and not dropped or completed.
    def self.available?(course_id)
      ws = workspace(course_id)
      ws.present? && ws["closedAt"].blank?
    end

    def self.thread_id?(id) = id == "main" || id.to_s.match?(/\Ath_[a-f0-9]{12}\z/) || id.to_s.match?(DEAN_THREAD)

    # The Dean thread the Faculty tab's professor link opens: one still in flight, or one
    # touched in the last five minutes. Otherwise nil, and the link opens the main chat.
    def self.dean_thread_for(course_id, runtime: AgentRuntime.new, now: Time.now.utc)
      new(course_id:, runtime:).dean_assignments.reverse.find do |a|
        %w[queued running waiting].include?(a["status"]) || ((t = parse_time(a["updated_at"])) && now - t <= RECENT_SECONDS)
      end&.dig("id")
    end

    def self.in_background(&) = Thread.new { Rails.application.executor.wrap(&) }

    def self.parse_time(val)
      val.present? ? Time.iso8601(val.to_s) : nil
    rescue ArgumentError
      nil
    end

    attr_reader :course_id, :thread

    def initialize(course_id:, thread: "main", runtime: AgentRuntime.new, store: nil)
      @course_id = course_id.to_i
      @thread = thread.to_s
      @runtime = runtime
      @main = store || OfficeHours.new(dir: self.class.state_dir(@course_id), migrate_legacy: false)
      raise OfficeHours::Invalid, "Unknown thread." unless self.class.thread_id?(@thread)
    end

    def bot = "course-#{course_id}"
    def dean_thread? = thread.match?(DEAN_THREAD)
    def lane = (thread == "main") ? "#{bot}:chat" : "#{bot}:chat:#{thread}"
    def main = @main

    def store
      raise OfficeHours::Invalid, "Only the Dean writes in this thread." if dean_thread?

      @store ||= (thread == "main") ? @main : @main.thread(thread)
    end

    def submit(text: nil, attachments: nil)
      files = OfficeHours.normalize_attachments(attachments)
      clean = text.to_s.strip
      raise OfficeHours::Invalid, "Say something first." if clean.empty? && files.empty?

      state = store.update do |s|
        raise Busy if active?(s)

        s["messages"] << OfficeHours.message("learner", clean, { "attachments" => files }.compact_blank)
        s.delete("interrupted") # the learner moved on; nothing to carry on
        reserve_run!(s)
        s
      end
      decorate(start_run(turn_prompt(clean, files), state))
    end

    def retry
      last = nil
      state = store.update do |s|
        raise Busy if active?(s)

        last = s["messages"].reverse.find { |m| m["role"] == "learner" }
        raise OfficeHours::Invalid, "There is nothing to retry." unless last

        s.delete("interrupted")
        reserve_run!(s)
        s
      end
      decorate(start_run(turn_prompt(last["text"], last["attachments"]), state))
    end

    def cancel
      return sync if dean_thread?

      id = store.read.dig("run", "id")
      @runtime.post("/runs/#{id}/cancel", {}, timeout: 10) if active?(store.read) && id.present?
      sync
    end

    def sync
      return dean_state if dean_thread?

      state = store.read
      if active?(state)
        return sync_starting(state) if state.dig("run", "status") == "starting"

        id = state.dig("run", "id")
        run = fetch_run(id)
        return decorate(state, activity: activity(run)) unless %w[completed failed cancelled].include?(run["status"])

        state = store.update do |s|
          next s unless active?(s) && s.dig("run", "id") == id

          finish(s, run)
        end
        # A turn just completed, so there is usage again: carry on one a limit cut off.
        state = resume_interrupted(state) if run["status"] == "completed"
      end
      decorate(state)
    end

    # Carries on the learner's turn a usage limit cut off; the agent runtime asks once usage
    # is back. Returns whether a turn started.
    def resume
      return false if dean_thread?

      sync
      state = store.read
      return false if active?(state) || state["interrupted"].blank?

      active?(resume_interrupted(state))
    end

    # The Dean's instructions and consultations for this professor, oldest first, with their exchanges.
    def dean_assignments
      @dean_assignments ||= Array(@runtime.get("/faculty/assignments?bot=#{bot}&requester=dean", timeout: 5)["assignments"])
    rescue AgentRuntime::Unavailable, AgentRuntime::Error
      @dean_assignments = []
    end

    def decorate(state, activity: nil)
      out = state.slice("messages", "run", "interrupted", "updated_at").merge(
        "thread_id" => thread,
        "threads" => threads,
        "read_only" => dean_thread?
      )
      out["activity"] = activity if activity
      out
    end
    public :decorate # also the page's state when the runtime is down

    def fallback_state = dean_thread? ? decorate({ "messages" => [], "run" => nil }) : decorate(store.read)

    private

    def threads
      titles = dean_titles
      unnamed = dean_assignments.reject { |a| titles.key?(a["id"]) }
      name_dean_threads_later(unnamed)
      dean = dean_assignments.reverse.map do |a|
        naming = !titles.key?(a["id"]) && !naming_failed_recently?(a["id"])
        { "id" => a["id"], "title" => titles[a["id"]] || stand_in_title(a), "kind" => "dean", "status" => a["status"], "naming" => (naming || nil) }.compact
      end
      [{ "id" => "main", "title" => "Main" }] + Array(@main.read["threads"]) + dean
    end

    public

    # Names a Dean thread with GPT Luna (via the runtime's /titles) after the learner's office-hours
    # request that led the Dean to write to this professor, read in the light of what the Dean wrote.
    # A thread the Dean started on its own is named after the Dean's message. Returns the title.
    def name_dean_thread(assignment)
      dean_message = Array(assignment["turns"]).first&.dig("text").to_s
      request = learner_request(assignment)
      body = if request
               { text: request, professor: professor_label(assignment), relayed: dean_message }
             else
               { text: dean_message.presence || stand_in_title(assignment) }
             end
      title = @runtime.post("/titles", body, timeout: 45)["title"].presence || stand_in_title(assignment)
      save_dean_title(assignment["id"], title)
      title
    end

    # The learner's message in office hours that the Dean was answering when it wrote this
    # assignment: the last message in that Dean thread before it, when that one is the learner's.
    def learner_request(assignment)
      root = assignment["root_lane"].to_s
      prefix = "#{Dean::LANE}:"
      return nil unless root == Dean::LANE || root.start_with?(prefix)

      hours = OfficeHours.new
      store = (root == Dean::LANE) ? hours : hours.thread(root.delete_prefix(prefix))
      created = self.class.parse_time(assignment["created_at"])
      return nil unless created

      before = Array(store.read["messages"]).select do |m|
        m["role"] != "system" && (t = self.class.parse_time(m["at"])) && t <= created
      end
      last = before.last
      (last && last["role"] == "learner") ? last["text"].to_s.strip.presence : nil
    rescue OfficeHours::Invalid
      nil
    end

    private

    def dean_titles_file = File.join(self.class.state_dir(course_id), "dean-titles.json")

    def dean_titles
      File.file?(dean_titles_file) ? JSON.parse(File.read(dean_titles_file)).to_h : {}
    rescue JSON::ParserError, SystemCallError
      {}
    end

    def save_dean_title(id, title)
      dir = File.dirname(dean_titles_file)
      FileUtils.mkdir_p(dir, mode: 0o700)
      File.open(File.join(dir, ".titles.lock"), File::RDWR | File::CREAT, 0o600) do |lock|
        lock.flock(File::LOCK_EX)
        titles = dean_titles.merge(id => title)
        tmp = "#{dean_titles_file}.#{Process.pid}.tmp"
        File.write(tmp, JSON.generate(titles), perm: 0o600)
        File.rename(tmp, dean_titles_file)
      end
    end

    def naming_failed_recently?(id)
      at = NAMING[:lock].synchronize { NAMING[:failed][id] }
      at.present? && Time.now.utc - at < NAMING_RETRY_SECONDS
    end

    # Names untitled Dean threads off the request path; the page shows a stand-in until then.
    def name_dean_threads_later(assignments)
      todo = NAMING[:lock].synchronize do
        picked = assignments.reject { |a| NAMING[:busy].include?(a["id"]) || naming_failed_at?(a["id"]) }
        picked.each { |a| NAMING[:busy] << a["id"] }
      end
      return if todo.empty?

      self.class.in_background do
        todo.each do |a|
          name_dean_thread(a)
          NAMING[:lock].synchronize { NAMING[:failed].delete(a["id"]) }
        rescue AgentRuntime::Unavailable, AgentRuntime::Error, SystemCallError => e
          Rails.logger.warn("[professor-chat] naming #{a["id"]}: #{e.message}")
          NAMING[:lock].synchronize { NAMING[:failed][a["id"]] = Time.now.utc }
        ensure
          NAMING[:lock].synchronize { NAMING[:busy].delete(a["id"]) }
        end
      end
    end

    # Inside NAMING[:lock] already.
    def naming_failed_at?(id)
      (at = NAMING[:failed][id]) && Time.now.utc - at < NAMING_RETRY_SECONDS
    end

    def professor_label(assignment)
      code = self.class.workspace(course_id)&.dig("courseCode").presence
      code ? "#{code} Professor" : assignment["bot_label"].presence || "the course professor"
    end

    def stand_in_title(assignment)
      first = Array(assignment["turns"]).first&.dig("text").to_s
      first.squish.truncate_words(6, omission: "…").presence || ((assignment["mode"] == "consult") ? "Question from the Dean" : "Instruction from the Dean")
    end

    def dean_state
      a = dean_assignments.find { |x| x["id"] == thread }
      raise OfficeHours::Invalid, "That thread is gone." unless a

      messages = Array(a["turns"]).each_with_index.map do |t, i|
        role = { "requester" => "dean", "bot" => "professor" }[t["from"]] || "system"
        { "id" => "#{a["id"]}-#{i}", "role" => role, "text" => t["text"].to_s, "at" => t["at"], "error" => (t["error"] ? true : nil) }.compact
      end
      working = %w[queued running].include?(a["status"])
      run = working ? { "id" => a["run_id"], "status" => a["status"] } : nil
      activity = if a["status"] == "queued" || a["run_id"].blank?
                   [{ "type" => "status", "label" => "Waiting for its turn…" }] if working
                 elsif working
                   activity(fetch_run(a["run_id"]))
                 end
      decorate({ "messages" => messages, "run" => run, "updated_at" => a["updated_at"] }, activity:)
    end

    def active?(state) = state["run"].present? && ACTIVE.include?(state["run"]["status"])

    def reserve_run!(state)
      state["run"] = { "id" => nil, "status" => "starting", "kind" => "learner", "started_at" => Time.now.utc.iso8601 }
    end

    def sync_starting(state)
      started = self.class.parse_time(state.dig("run", "started_at")) || Time.now.utc
      return decorate(state) if (Time.now.utc - started) < STARTING_STALE_SECONDS

      decorate(store.update do |s|
        next s unless s.dig("run", "status") == "starting"

        s["run"] = s["run"].merge("status" => "failed", "finished_at" => Time.now.utc.iso8601)
        s["messages"] << OfficeHours.message("system", "Starting the professor timed out. Try again.", "error" => true)
        s
      end)
    end

    def fetch_run(id)
      @runtime.get("/runs/#{id}?events=1", timeout: 10)
    rescue AgentRuntime::Error => e
      raise unless e.status == 404

      { "status" => "failed", "error" => "The agent runtime restarted and lost this turn. Send your message again." }
    end

    def start_run(prompt, state)
      selection = @runtime.get("/settings", timeout: 10)["selection"] || {}
      session = state["session"]
      session_id = (session && session["provider"] == selection["provider"]) ? session["id"] : nil
      if session_id.nil?
        prior = Array(state["messages"])[0...-1].reject { |m| m["role"] == "system" }.last(TAIL_MESSAGES)
        prompt = "Recent conversation in this chat:\n#{prior.map { |m| "#{(m["role"] == "learner") ? "Learner" : "You"}: #{m["text"]}" }.join("\n")}\n\n#{prompt}" if prior.any?
      end
      run = @runtime.post("/runs", {
                            agent: { kind: "course", courseId: course_id.to_s, mode: "work", chat: true },
                            prompt:,
                            systemPrompt: SYSTEM_PROMPT,
                            materials: OfficeHours.attachment_paths(state),
                            lane:,
                            label: "chat with the learner",
                            sessionId: session_id
                          },
                          timeout: 30)
      store.update do |s|
        next s unless s.dig("run", "status") == "starting"

        s["run"] = s["run"].merge("id" => run["id"], "status" => run["status"], "provider" => run["provider"], "model" => run["model"])
        s
      end
    rescue AgentRuntime::Unavailable, AgentRuntime::Error => e
      store.update do |s|
        s["run"] = s["run"].merge("status" => "failed", "finished_at" => Time.now.utc.iso8601) if s.dig("run", "status") == "starting"
        s["messages"] << OfficeHours.message("system", e.message, "error" => true)
        s
      end
      raise
    end

    def finish(state, run)
      text = Array(run["events"]).select { |e| e["type"] == "message" }.filter_map { |e| e["text"].to_s.strip.presence }.join("\n\n")
      text = run["result"].to_s.strip if text.empty?
      state["messages"] << OfficeHours.message("professor", text, "run_id" => run["id"]) if text.present?
      paused = run["status"] == "failed" && run["usageLimit"].present?
      if paused
        state["messages"] << OfficeHours.message("system", Resumption.paused_message(run["usageLimit"], "The professor"), "paused" => true)
        state["interrupted"] = { "provider" => run.dig("usageLimit", "provider"), "at" => Time.now.utc.iso8601 }
      end
      state["messages"] << OfficeHours.message("system", run["error"].presence || "The professor could not answer.", "error" => true) if run["status"] == "failed" && !paused
      state["messages"] << OfficeHours.message("system", "Stopped.") if run["status"] == "cancelled"
      state["session"] = { "id" => run["sessionId"], "provider" => run["provider"] || state.dig("run", "provider") } if run["sessionId"].present?
      state["run"] = state["run"].merge("status" => run["status"], "finished_at" => Time.now.utc.iso8601)
      state
    end

    # Starts the learner's turn again, told it was cut off, if a usage limit cut one off.
    def resume_interrupted(state)
      last = nil
      updated = store.update do |s|
        next s if active?(s) || s["interrupted"].blank?

        s.delete("interrupted")
        last = s["messages"].reverse.find { |m| m["role"] == "learner" }
        reserve_run!(s) if last
        s
      end
      return updated unless last

      start_run("#{Resumption::INTERRUPTED_NOTE}\n\n#{turn_prompt(last["text"], last["attachments"])}", updated)
    rescue AgentRuntime::Unavailable, AgentRuntime::Error
      store.read
    end

    def turn_prompt(text, attachments)
      parts = [text.present? ? "The learner says:\n#{text}" : "The learner sent attachments without a message."]
      if attachments.present?
        parts << "The learner attached these from their Mac. Read each one where it is (read only); never edit or move them.\n" +
                 attachments.map { |a| "- #{a["path"]} (#{a["kind"]})" }.join("\n")
      end
      parts << "Today is #{OfficeHours.today.iso8601}."
      parts.join("\n\n")
    end

    def activity(run)
      Array(run["events"]).select { |e| ACTIVITY_EVENTS.include?(e["type"]) }.last(8).map do |e|
        { "type" => e["type"], "tool" => e["tool"], "text" => (e["type"] == "message") ? e["text"].to_s[0, 4000] : nil }.compact
      end
    end
  end
end
