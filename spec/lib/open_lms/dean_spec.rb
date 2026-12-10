# frozen_string_literal: true

require "spec_helper"
require "tmpdir"

RSpec.describe OpenLms::Dean do
  let(:store) { OpenLms::OfficeHours.new(dir: @dir, migrate_legacy: false) }

  around do |example|
    Dir.mktmpdir("openlms-dean-") do |dir|
      @dir = dir
      example.run
    end
  end

  def build_runtime(runs: {}, assignments: [], roster: { "departments" => [], "courses" => [], "assignments" => [], "digest" => "" })
    calls = []
    reported = []
    rt = Object.new
    rt.define_singleton_method(:calls) { calls }
    rt.define_singleton_method(:reported) { reported }
    rt.define_singleton_method(:get) do |path, timeout: 10| # rubocop:disable Lint/UnusedBlockArgument
      calls << [:get, path]
      return { "selection" => { "provider" => "anthropic", "model" => "claude-opus-5-5" } } if path == "/settings"
      return roster if path == "/faculty/roster"
      return { "assignments" => assignments.reject { |a| reported.include?(a["id"]) } } if path.start_with?("/faculty/assignments")

      run_id = path[%r{/runs/([^?]+)}, 1]
      runs[run_id] || raise(OpenLms::AgentRuntime::Error.new("not found", 404))
    end
    rt.define_singleton_method(:post) do |path, body = {}, timeout: 30| # rubocop:disable Lint/UnusedBlockArgument
      calls << [:post, path, body]
      if path =~ %r{/faculty/assignments/([^/]+)/reported}
        reported << Regexp.last_match(1)
        return { "ok" => true }
      end
      if path == "/runs"
        id = "run_#{calls.length}"
        runs[id] ||= { "id" => id, "status" => "running", "provider" => "anthropic", "model" => "claude-opus-5-5", "events" => [] }
        return runs[id]
      end
      { "ok" => true }
    end
    rt
  end

  it "sends agent:{kind:'dean'} instead of raw workspace and blocks concurrent submits" do
    rt = build_runtime
    dean = described_class.new(store:, runtime: rt)

    state = dean.submit(text: "How am I doing in my classes?")
    expect(state["run"]["status"]).to eq("running")
    post_call = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }
    expect(post_call[2][:agent]).to eq({ kind: "dean" })
    expect(post_call[2]).not_to have_key(:workspace)

    expect { dean.submit(text: "Second tab") }.to raise_error(OpenLms::Dean::Busy)
  end

  it "tells the Dean which forms are still open so it can fold the ones the learner moved past" do
    rt = build_runtime
    dean = described_class.new(store:, runtime: rt)
    form = OpenLms::OfficeHours.build_widget("kind" => "material", "title" => "Any notes?")
    store.update { |s| s.merge!("messages" => [OpenLms::OfficeHours.message("dean", "Notes?", "widgets" => [form])]) }

    dean.submit(text: "What counts as notes?")
    prompt = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }[2][:prompt]
    expect(prompt).to include(%(Forms still open in the chat: [{"id":"#{form["id"]}","kind":"material","title":"Any notes?"}]))
    expect(described_class::SYSTEM_PROMPT).to include("office_hours_close")

    rt.calls.clear
    store.update { |s| s["threads"] << { "id" => "th_0123456789ab", "title" => "Python" } }
    described_class.new(store:, runtime: rt, thread: "th_0123456789ab").submit(text: "Should I learn Python too?")
    side_prompt = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }[2][:prompt]
    expect(side_prompt).not_to include("Forms still open")
  end

  it "clears reserved starting state if runtime fails during POST /runs" do
    rt = Object.new
    rt.define_singleton_method(:get) do |path, timeout: 10| # rubocop:disable Lint/UnusedBlockArgument
      return { "selection" => { "provider" => "anthropic" } } if path == "/settings"

      raise OpenLms::AgentRuntime::Unavailable, "down"
    end
    rt.define_singleton_method(:post) { |_p, _b = {}, timeout: 30| raise OpenLms::AgentRuntime::Unavailable, "down" } # rubocop:disable Lint/UnusedBlockArgument

    dean = described_class.new(store:, runtime: rt)
    expect { dean.submit(text: "Hello") }.to raise_error(OpenLms::AgentRuntime::Unavailable)
    expect(dean.active?(store.read)).to be(false)
  end

  it "starts a batched report-resume turn when course professors finish work" do
    runs = {}
    assignments = [
      {
        "id" => "as_1",
        "bot" => "course-10",
        "mode" => "work",
        "status" => "completed",
        "envelope" => "[From MATH 101 Professor (bot) · report on work as_1: done · information only]\nWeek 1 built."
      }
    ]
    rt = build_runtime(runs:, assignments:)
    dean = described_class.new(store:, runtime: rt)

    state = dean.sync
    expect(state["run"]["kind"]).to eq("report")
    # Not marked reported until the Dean's report turn actually completes.
    expect(rt.reported).to eq([])
    post_call = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }
    expect(post_call[2][:prompt]).to include("Week 1 built.")

    runs[state["run"]["id"]] = {
      "id" => state["run"]["id"],
      "status" => "completed",
      "provider" => "anthropic",
      "events" => [{ "type" => "message", "text" => "MATH 101 is ready." }]
    }
    dean.sync
    expect(rt.reported).to eq(["as_1"])
  end

  it "runs automatic compaction when conversation exceeds threshold and resets provider session" do
    store.update do |s|
      s["session"] = { "id" => "old_sess", "provider" => "anthropic" }
      40.times { |i| s["messages"] << OpenLms::OfficeHours.message(i.even? ? "learner" : "dean", "Turn #{i}") }
      s
    end
    runs = {}
    rt = build_runtime(runs:)
    dean = described_class.new(store:, runtime: rt)

    state = dean.sync
    expect(state["run"]["kind"]).to eq("compaction")
    run_id = state["run"]["id"]
    runs[run_id] = {
      "id" => run_id,
      "status" => "completed",
      "provider" => "anthropic",
      "events" => [{ "type" => "message", "text" => "## Goals and decisions\nStudying maths." }]
    }

    done = dean.sync
    expect(done["compaction"]["count"]).to eq(1)
    expect(done["messages"].last["kind"]).to eq("compaction")
    expect(done["messages"].last["text"]).to eq("Earlier conversation summarized")
    expect(store.read["session"]).to be_nil
  end

  it "runs a side thread in its own lane and file, on main's plan" do
    store.update { |s| s["threads"] << { "id" => "th_0123456789ab", "title" => "Python" } }
    rt = build_runtime
    side = described_class.new(store:, runtime: rt, thread: "th_0123456789ab")

    state = side.submit(text: "Should I learn Python too?")
    post_call = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }
    expect(post_call[2][:lane]).to eq("office-hours:th_0123456789ab")
    expect(state["threads"].pluck("title")).to eq(%w[Main Python])
    expect(store.read["messages"]).to be_empty
    expect(store.thread("th_0123456789ab").read["messages"].first["text"]).to eq("Should I learn Python too?")
  end

  it "gives the Dean read access to dropped files where they are, without copying them" do
    notes = File.join(@dir, "Studies", "notes.pdf")
    FileUtils.mkdir_p(File.dirname(notes))
    File.write(notes, "%PDF-1.4")
    rt = build_runtime
    dean = described_class.new(store:, runtime: rt)

    state = dean.submit(text: "", attachments: [{ "path" => notes }])
    learner = state["messages"].last
    expect(learner["attachments"]).to eq([{ "path" => notes, "name" => "notes.pdf", "kind" => "file" }])
    body = rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }[2]
    expect(body[:materials]).to eq([notes])
    expect(body[:prompt]).to include("- #{notes} (file)")
    expect(Dir.children(File.dirname(notes))).to eq(["notes.pdf"])

    # Later turns in the same chat keep that access.
    store.update { |s| s.merge!("run" => nil) }
    rt.calls.clear
    dean.submit(text: "Use it for week one")
    expect(rt.calls.find { |c| c[0] == :post && c[1] == "/runs" }[2][:materials]).to eq([notes])

    expect { dean.submit(text: "", attachments: [{ "path" => File.join(@dir, "gone.pdf") }]) }
      .to raise_error(OpenLms::OfficeHours::Invalid, /no longer on this Mac/)
  end

  it "drops only the attachment the runtime refuses and still answers" do
    ok = File.join(@dir, "ok.md")
    secret = File.join(@dir, "secret.txt")
    [ok, secret].each { |f| File.write(f, "x") }
    rt = build_runtime
    posts = []
    rt.define_singleton_method(:post) do |path, body = {}, timeout: 30| # rubocop:disable Lint/UnusedBlockArgument
      posts << body if path == "/runs"
      raise OpenLms::AgentRuntime::Error.new("material path is too broad or private to share with an agent: #{secret}", 422) if Array(body[:materials]).include?(secret)

      { "id" => "run_1", "status" => "running" }
    end
    dean = described_class.new(store:, runtime: rt)

    dean.submit(text: "Read these", attachments: [ok, secret])
    expect(posts.last[:materials]).to eq([ok])
    expect(posts.last[:prompt]).to include("refused an attachment")
    refused = store.read["messages"].last["attachments"].find { |a| a["path"] == secret }
    expect(refused["refused"]).to include("too broad")
  end
  describe "when a usage limit cuts the Dean off" do
    let(:limit) { { "provider" => "anthropic", "resetsAt" => "2026-12-11T01:00:00.000Z" } }

    def cut_off(rt, dean, text)
      state = dean.submit(text:)
      id = state["run"]["id"]
      rt.get("/runs/#{id}").merge!("status" => "failed", "error" => "You've hit your limit", "usageLimit" => limit, "sessionId" => "sess_1")
      dean.sync
    end

    it "says it paused, not that it failed, and carries on the learner's turn when usage is back" do
      rt = build_runtime
      dean = described_class.new(store:, runtime: rt)
      cut_off(rt, dean, "Plan my week")

      paused = store.read["messages"].last
      expect(paused["text"]).to eq("Paused: Anthropic usage limit reached. The Dean carries on when usage is back.")
      expect(paused["error"]).to be_nil
      expect(store.read["interrupted"]).to include("provider" => "anthropic")

      expect(dean.resume).to be true
      resumed = rt.calls.select { |c| c[1] == "/runs" }.last[2]
      expect(resumed[:prompt]).to start_with(OpenLms::Resumption::INTERRUPTED_NOTE)
      expect(resumed[:prompt]).to include("The learner says:\nPlan my week")
      expect(resumed[:sessionId]).to eq("sess_1")
      expect(store.read["interrupted"]).to be_nil
      expect(dean.resume).to be false
    end

    it "does not carry on a turn the learner already retried" do
      rt = build_runtime
      dean = described_class.new(store:, runtime: rt)
      cut_off(rt, dean, "Plan my week")
      dean.retry
      expect(store.read["interrupted"]).to be_nil
    end

    it "leaves threads nothing cut off alone" do
      rt = build_runtime
      expect(described_class.new(store:, runtime: rt).resume).to be false
      expect(rt.calls.none? { |c| c[1] == "/runs" }).to be true
    end
  end
end
