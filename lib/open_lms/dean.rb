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
  # Drives office hours: every learner turn becomes one agent run of the Dean
  # of Faculty in the agent runtime (the provider and model picked in the
  # Faculty tab). The Dean answers in text and acts through the `openlms` MCP
  # tools: office_hours_* for questions and the plan, the course tools once the
  # learner approves. Rails only relays turns and collects results.
  class Dean
    LANE = "office-hours"
    TRANSCRIPT_TURNS = 30
    ACTIVITY_EVENTS = %w[tool.started tool.completed message].freeze

    SYSTEM_PROMPT = <<~TEXT
      You are the Dean of Faculty at OpenLMS, holding office hours with the one learner who uses this
      Mac. Your job: turn what they want to learn into a full learning path (every course from where
      they are now to their goal), then hand each course to a course agent. All learning happens
      inside OpenLMS; the learner never has to go elsewhere.

      How intake works
      - Goals can be very broad ("teach me maths") or specific ("MIT 18.06, from my notes"). The
        broader the goal, the more you interview: outcome, background, then a short placement quiz
        you write yourself. A specific goal with material needs only a quick background check.
      - Scope is undergraduate. If they ask for graduate work, build the undergraduate core first and
        say so.
      - Ask one thing per turn. Keep messages short and warm: two to five sentences, plain text,
        light Markdown at most.
      - Never ask for a deadline. Ask for weekly time instead: which days, and how many hours each
        day (weekends count, a 20-hour day is allowed). Pace adapts to how fast they learn.
      - Ask once whether there is material to build from: one folder or one link (for example an MIT
        OpenCourseWare course). Otherwise you build from the knowledge library and open courseware.
      - Do not assume lectures plus quizzes. Each course agent picks the methods that teach this
        learner best (worked examples, Socratic tutoring, problem sets, spaced retrieval, labs...).

      Tools (MCP server `openlms`)
      - office_hours_ask puts a structured question under your reply: choice, quiz, availability,
        material or proposal. Use it whenever the answer is structured. At most one
        per turn. Write the question itself in your reply text; the widget only collects the answer.
      - For a quiz, keep the answer key in your workspace (placement/answers.md), never in the
        widget. When answers come back, mark them yourself.
      - office_hours_update_plan keeps the learning plan beside the chat current. Update it every
        turn you learn something: goal, established knowledge, path (courses with status placed,
        review or full), materials, stage.
      - You cannot know when the learner will finish until each course has a drafted syllabus.
        Do not mention a finish date or total hours before that. Once you have drafted a syllabus
        for every course still to take (save them in your workspace under syllabi/), set
        syllabus_hours on each course and then set projection.finish_on from the learner's weekly
        availability. The tool refuses a projection before that.
      - When you have a path, send it as a proposal widget. Only after the learner approves,
        create the courses with the course tools (create_course and the rest): build the first
        course now, and keep later courses about four weeks ahead of the learner.

      Each learner message arrives with the current plan as JSON. Treat it as the source of truth.
    TEXT

    def initialize(store: OfficeHours.new, runtime: AgentRuntime.new)
      @store = store
      @runtime = runtime
    end

    attr_reader :store

    # The learner said something (text) or answered a widget. Records it and
    # starts the Dean's run. Returns the new state.
    def submit(text: nil, widget_id: nil, response: nil)
      learner_message = nil
      prompt = nil
      state = store.update do |s|
        raise Busy if active?(s)

        if widget_id
          widget = OfficeHours.find_widget(s, widget_id)
          raise OfficeHours::Invalid, "That question is no longer open." if widget.nil? || widget["response"]

          normalized, summary = OfficeHours.normalize_response(widget, response)
          widget["response"] = normalized
          widget["answered_at"] = Time.now.utc.iso8601
          apply_learner_facts(s, widget, normalized)
          learner_message = OfficeHours.message("learner", summary, "answers" => widget_id)
          prompt = turn_prompt(s, answer: [widget, normalized, summary])
        else
          text = text.to_s.strip
          raise OfficeHours::Invalid, "Say something first." if text.empty?

          learner_message = OfficeHours.message("learner", text)
          prompt = turn_prompt(s, text:)
        end
        s["messages"] << learner_message
        s
      end
      start_run(prompt, state)
    end

    # Runs the learner's last turn again, after the runtime was down or the
    # run failed.
    def retry
      prompt = nil
      state = store.update do |s|
        raise Busy if active?(s)

        last = s["messages"].reverse.find { |m| m["role"] == "learner" }
        raise OfficeHours::Invalid, "There is nothing to retry." unless last

        widget = last["answers"] && OfficeHours.find_widget(s, last["answers"])
        prompt = if widget
                   turn_prompt(s, answer: [widget, widget["response"], last["text"]])
                 else
                   turn_prompt(s, text: last["text"])
                 end
        s
      end
      start_run(prompt, state)
    end

    def sync
      state = store.read
      return state unless active?(state)

      id = state["run"]["id"]
      run = begin
        @runtime.get("/runs/#{id}?events=1", timeout: 10)
      rescue AgentRuntime::Error => e
        raise unless e.status == 404

        { "status" => "failed", "error" => "The agent runtime restarted and lost this turn. Send your message again." }
      end
      return state.merge("activity" => activity(run)) unless %w[completed failed cancelled].include?(run["status"])

      store.update do |s|
        # Another request (Stop, a second tab) may have finished or replaced this run meanwhile.
        (active?(s) && s["run"]["id"] == id) ? finish(s, run) : s
      end
    end

    def cancel
      state = store.read
      @runtime.post("/runs/#{state["run"]["id"]}/cancel", {}, timeout: 10) if active?(state)
      sync
    end

    def reset
      state = store.read
      @runtime.post("/runs/#{state["run"]["id"]}/cancel", {}, timeout: 10) if active?(state)
      store.reset!
    rescue AgentRuntime::Unavailable, AgentRuntime::Error
      store.reset!
    end

    class Busy < StandardError; end

    private

    def active?(state)
      state["run"].present? && %w[queued running].include?(state["run"]["status"])
    end

    def start_run(prompt, state)
      selection = @runtime.get("/settings", timeout: 10)["selection"] || {}
      session = state["session"]
      session_id = (session && session["provider"] == selection["provider"]) ? session["id"] : nil
      prompt = "#{transcript(state)}\n\n#{prompt}" if session_id.nil? && state["messages"].length > 1
      body = {
        prompt:,
        systemPrompt: SYSTEM_PROMPT,
        workspace: store.dir,
        materials: folders(state),
        lane: LANE,
        label: "office hours",
        sessionId: session_id
      }
      run = begin
        @runtime.post("/runs", body, timeout: 30)
      rescue AgentRuntime::Error => e
        raise unless e.status == 422 && body[:materials].any?

        # The runtime refuses material folders that are too broad (your home
        # folder, ~/Library...). Mark them and let the Dean ask again.
        refuse_folders(e.message)
        @runtime.post("/runs", body.merge(materials: [], prompt: "#{prompt}\n\nNote: the runtime refused the learner's folder: #{e.message}"), timeout: 30)
      end
      store.update do |s|
        s["run"] = { "id" => run["id"], "status" => run["status"], "provider" => run["provider"], "model" => run["model"], "started_at" => Time.now.utc.iso8601 }
        s
      end
    rescue AgentRuntime::Unavailable, AgentRuntime::Error => e
      store.update do |s|
        s["messages"] << OfficeHours.message("system", e.message, "error" => true)
        s
      end
      raise
    end

    def finish(state, run)
      events = Array(run["events"])
      text = events.select { |e| e["type"] == "message" }.filter_map { |e| e["text"].to_s.strip.presence }.join("\n\n")
      text = run["result"].to_s.strip if text.empty?
      widgets = state["pending_widgets"]
      if run["status"] == "completed" || text.present? || widgets.any?
        state["messages"] << OfficeHours.message("dean", text, "widgets" => widgets, "run_id" => run["id"])
      end
      if run["status"] == "failed"
        state["messages"] << OfficeHours.message("system", run["error"].presence || "The Dean could not answer.", "error" => true)
      elsif run["status"] == "cancelled"
        state["messages"] << OfficeHours.message("system", "Stopped.")
      end
      state["pending_widgets"] = []
      state["session"] = { "id" => run["sessionId"], "provider" => run["provider"] || state.dig("run", "provider") } if run["sessionId"].present?
      state["run"] = state["run"].merge("status" => run["status"], "finished_at" => Time.now.utc.iso8601)
      state
    end

    # Learner-entered facts go straight into the plan; everything else is the Dean's call.
    def apply_learner_facts(state, widget, response)
      case widget["kind"]
      when "availability"
        state["plan"]["availability"] = response
      when "material"
        return if response["skip"]

        materials = state["plan"]["materials"].reject { |m| m["ref"] == response["ref"] }
        state["plan"]["materials"] = materials << { "kind" => response["kind"], "ref" => response["ref"], "status" => "linked" }
      end
    end

    def folders(state)
      state["plan"]["materials"].select { |m| m["kind"] == "folder" && m["status"] != "refused" }.pluck("ref").uniq
    end

    def refuse_folders(reason)
      store.update do |s|
        s["plan"]["materials"].each do |m|
          next unless m["kind"] == "folder"

          m["status"] = "refused"
          m["note"] = reason[0, 300]
        end
        s
      end
    end

    def turn_prompt(state, text: nil, answer: nil)
      parts = []
      if answer
        widget, normalized, summary = answer
        parts << "The learner answered your #{widget["kind"]} question (widget #{widget["id"]}#{", \"#{widget["title"]}\"" if widget["title"]})."
        parts << "Their answer: #{summary}"
        parts << "Structured answer: #{JSON.generate(normalized)}"
        parts << "Questions: #{JSON.generate(widget["questions"])}" if widget["kind"] == "quiz"
      else
        parts << "The learner says:\n#{text}"
      end
      parts << "Current learning plan: #{JSON.generate(state["plan"])}"
      parts << "Today is #{Time.zone.today.iso8601}."
      parts.join("\n\n")
    end

    # Used when there is no provider session to resume (first turn after a
    # provider switch): the Dean re-reads the conversation so far.
    def transcript(state)
      lines = state["messages"][0...-1].last(TRANSCRIPT_TURNS).filter_map do |m|
        next if m["role"] == "system"

        "#{(m["role"] == "dean") ? "Dean" : "Learner"}: #{m["text"]}"
      end
      "Conversation so far (you are picking it up again):\n#{lines.join("\n")}"
    end

    def activity(run)
      Array(run["events"]).select { |e| ACTIVITY_EVENTS.include?(e["type"]) }.last(8).map do |e|
        { "type" => e["type"], "tool" => e["tool"], "text" => (e["type"] == "message") ? e["text"].to_s[0, 4000] : nil }.compact
      end
    end
  end
end
