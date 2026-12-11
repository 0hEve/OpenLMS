# frozen_string_literal: true

require "spec_helper"
require "tmpdir"

RSpec.describe OpenLms::ProfessorChat do
  before do
    @home = Dir.mktmpdir("openlms-professor-")
    allow(OpenLms::OfficeHours).to receive(:home).and_return(@home)
    allow(described_class).to receive(:in_background) { |&work| work.call }
  end

  after { FileUtils.rm_rf(@home) }

  let(:now) { Time.utc(2026, 12, 9, 12) }
  let(:instruction) do
    {
      "id" => "as_0123456789ab",
      "bot" => "course-7",
      "mode" => "work",
      "status" => "completed",
      "run_id" => nil,
      "updated_at" => (now - 600).iso8601,
      "turns" => [
        { "from" => "requester", "text" => "Rename the course to MIT 1.050, the learner asked", "at" => (now - 900).iso8601 },
        { "from" => "bot", "text" => "MIT or CEE?", "at" => (now - 800).iso8601 },
        { "from" => "requester", "text" => "MIT.", "at" => (now - 700).iso8601 },
        { "from" => "system", "text" => "Cancelled by Dean.", "error" => true, "at" => (now - 600).iso8601 }
      ]
    }
  end

  def build_runtime(assignments: [], runs: {}, title: nil)
    calls = []
    rt = Object.new
    rt.define_singleton_method(:calls) { calls }
    rt.define_singleton_method(:get) do |path, timeout: 10| # rubocop:disable Lint/UnusedBlockArgument
      calls << [:get, path]
      return { "selection" => { "provider" => "anthropic" } } if path == "/settings"
      return { "assignments" => assignments } if path.start_with?("/faculty/assignments")

      runs[path[%r{/runs/([^?]+)}, 1]] || raise(OpenLms::AgentRuntime::Error.new("not found", 404))
    end
    rt.define_singleton_method(:post) do |path, body = {}, timeout: 30| # rubocop:disable Lint/UnusedBlockArgument
      calls << [:post, path, body]
      return { "title" => title } if path == "/titles"
      return { "ok" => true } unless path == "/runs"

      id = "run_#{calls.length}"
      runs[id] = { "id" => id, "status" => "running", "provider" => "anthropic", "events" => [] }
    end
    rt
  end

  def provision(course_id, closed: false)
    dir = File.join(@home, "faculty", "state")
    FileUtils.mkdir_p(dir)
    File.write(File.join(dir, "#{course_id}.json"), JSON.generate({ "courseId" => course_id.to_s, "courseCode" => "CEE 1.050", "closedAt" => (closed ? now.iso8601 : nil) }))
  end

  it "is available once the course has an open professor" do
    expect(described_class.available?(7)).to be false
    provision(7)
    expect(described_class.available?(7)).to be true
    provision(8, closed: true)
    expect(described_class.available?(8)).to be false
  end

  it "talks to the professor in its own chat session, per thread" do
    rt = build_runtime
    chat = described_class.new(course_id: 7, runtime: rt)

    state = chat.submit(text: "Why is stress a tensor?")
    expect(state["run"]["status"]).to eq("running")
    body = rt.calls.find { |c| c[1] == "/runs" }[2]
    expect(body).to include(agent: { kind: "course", courseId: "7", mode: "work", chat: true }, lane: "course-7:chat", sessionId: nil)
    expect(body[:prompt]).to include("The learner says:\nWhy is stress a tensor?")
    expect { chat.submit(text: "Hello?") }.to raise_error(described_class::Busy)

    rt_run = rt.get("/runs/#{state["run"]["id"]}")
    rt_run.merge!("status" => "completed", "sessionId" => "sess_1", "events" => [{ "type" => "message", "text" => "Because it maps a direction to a traction." }])
    state = described_class.new(course_id: 7, runtime: rt).sync
    expect(state["messages"].map { |m| [m["role"], m["text"]] }).to eq([["learner", "Why is stress a tensor?"], ["professor", "Because it maps a direction to a traction."]])
    expect(state["threads"]).to eq([{ "id" => "main", "title" => "Main" }])

    rt.calls.clear
    described_class.new(course_id: 7, runtime: rt).submit(text: "And strain?")
    expect(rt.calls.find { |c| c[1] == "/runs" }[2]).to include(sessionId: "sess_1")

    side = described_class.new(course_id: 7, runtime: rt, thread: "th_0123456789ab")
    rt.calls.clear
    side.submit(text: "Help with problem set 2")
    expect(rt.calls.find { |c| c[1] == "/runs" }[2]).to include(lane: "course-7:chat:th_0123456789ab", sessionId: nil)
  end

  it "shows each Dean instruction as a read-only thread of the whole exchange" do
    working = instruction.merge("id" => "as_ba9876543210", "status" => "running", "run_id" => "run_x", "turns" => [{ "from" => "requester", "text" => "Build week 2" }])
    runs = { "run_x" => { "status" => "running", "events" => [{ "type" => "tool.started", "tool" => "mcp:openlms/create_page" }] } }
    rt = build_runtime(assignments: [instruction, working], runs:)

    main = described_class.new(course_id: 7, runtime: rt).sync
    expect(main["threads"].pluck("id", "kind")).to eq([["main", nil], ["as_ba9876543210", "dean"], ["as_0123456789ab", "dean"]])
    expect(main["threads"].last["title"]).to eq("Rename the course to MIT 1.050,…")
    expect(rt.calls).to include([:get, "/faculty/assignments?bot=course-7&requester=dean"])

    thread = described_class.new(course_id: 7, runtime: rt, thread: "as_0123456789ab").sync
    expect(thread["read_only"]).to be true
    expect(thread["run"]).to be_nil
    expect(thread["messages"].map { |m| [m["role"], m["text"]] }).to eq([
                                                                           ["dean", "Rename the course to MIT 1.050, the learner asked"],
                                                                           ["professor", "MIT or CEE?"],
                                                                           ["dean", "MIT."],
                                                                           ["system", "Cancelled by Dean."]
                                                                         ])
    expect(thread["messages"].last["error"]).to be true

    live = described_class.new(course_id: 7, runtime: rt, thread: "as_ba9876543210").sync
    expect(live["run"]).to eq("id" => "run_x", "status" => "running")
    expect(live["activity"]).to eq([{ "type" => "tool.started", "tool" => "mcp:openlms/create_page" }])

    expect { described_class.new(course_id: 7, runtime: rt, thread: "as_0123456789ab").submit(text: "Hi") }
      .to raise_error(OpenLms::OfficeHours::Invalid, /Only the Dean/)
    expect { described_class.new(course_id: 7, runtime: rt, thread: "../etc") }.to raise_error(OpenLms::OfficeHours::Invalid)
  end

  it "names each Dean thread after the learner's request that led to it, with Luna" do
    provision(7)
    hours = OpenLms::OfficeHours.new
    hours.update do |s|
      s["messages"] = [
        { "role" => "dean", "text" => "Hi.", "at" => (now - 2000).iso8601 },
        { "role" => "learner", "text" => "Slow 1.050 down on Mohr's circle and get 18.06 to add practice", "at" => (now - 1000).iso8601 },
        { "role" => "system", "text" => "Stopped.", "at" => (now - 990).iso8601 }
      ]
      s
    end
    hours.thread("th_0123456789ab").update do |s|
      s["messages"] = [{ "role" => "dean", "text" => "Your weekly report is ready.", "at" => (now - 1000).iso8601 }]
      s
    end
    asked = instruction.merge("root_lane" => "office-hours", "created_at" => (now - 950).iso8601)
    own = instruction.merge("id" => "as_ba9876543210", "root_lane" => "office-hours:th_0123456789ab", "created_at" => (now - 950).iso8601)
    rt = build_runtime(assignments: [asked, own], title: "Slower Mohr's circle")

    first = described_class.new(course_id: 7, runtime: rt).sync
    expect(first["threads"].find { |t| t["id"] == asked["id"] }).to include("naming" => true)
    titles = rt.calls.select { |c| c[1] == "/titles" }.map(&:last)
    expect(titles).to eq([
                           { text: "Slow 1.050 down on Mohr's circle and get 18.06 to add practice", professor: "CEE 1.050 Professor", relayed: "Rename the course to MIT 1.050, the learner asked" },
                           { text: "Rename the course to MIT 1.050, the learner asked" }
                         ])

    named = described_class.new(course_id: 7, runtime: rt).sync["threads"]
    expect(named.select { |t| t["kind"] == "dean" }.map { |t| t.slice("title", "naming") }).to all(eq("title" => "Slower Mohr's circle"))
    expect(rt.calls.count { |c| c[1] == "/titles" }).to eq(2)
  end

  it "keeps a Dean thread's stand-in title when Luna cannot name it, and retries later" do
    rt = build_runtime(assignments: [instruction])
    down = build_runtime(assignments: [instruction])
    down.define_singleton_method(:post) { |*| raise OpenLms::AgentRuntime::Unavailable, "down" }
    described_class::NAMING[:failed].clear

    thread = described_class.new(course_id: 7, runtime: down).sync["threads"].last
    expect(thread["title"]).to eq("Rename the course to MIT 1.050,…")
    expect(described_class.new(course_id: 7, runtime: rt).sync["threads"].last).not_to have_key("naming")
    expect(rt.calls.count { |c| c[1] == "/titles" }).to eq(0)
  ensure
    described_class::NAMING[:failed].clear
  end

  it "opens the Dean thread in flight or from the last five minutes, else none" do
    waiting = instruction.merge("id" => "as_111111111111", "status" => "waiting")
    recent = instruction.merge("id" => "as_222222222222", "updated_at" => (now - 120).iso8601)

    expect(described_class.dean_thread_for(7, runtime: build_runtime(assignments: [instruction]), now:)).to be_nil
    expect(described_class.dean_thread_for(7, runtime: build_runtime(assignments: [instruction, recent]), now:)).to eq("as_222222222222")
    expect(described_class.dean_thread_for(7, runtime: build_runtime(assignments: [waiting, instruction]), now:)).to eq("as_111111111111")

    down = Object.new
    down.define_singleton_method(:get) { |*| raise OpenLms::AgentRuntime::Unavailable, "down" }
    expect(described_class.dean_thread_for(7, runtime: down, now:)).to be_nil
  end
  it "pauses on a usage limit and carries on the learner's turn when usage is back" do
    rt = build_runtime
    chat = described_class.new(course_id: 7, runtime: rt)
    id = chat.submit(text: "Why is stress a tensor?")["run"]["id"]
    rt.get("/runs/#{id}").merge!("status" => "failed", "error" => "You've hit your limit", "usageLimit" => { "provider" => "openai" })
    chat.sync
    expect(chat.main.read["messages"].last["text"]).to eq("Paused: OpenAI usage limit reached. The professor carries on when usage is back.")

    expect(chat.resume).to be true
    resumed = rt.calls.select { |c| c[1] == "/runs" }.last[2]
    expect(resumed[:prompt]).to include("#{OpenLms::Resumption::INTERRUPTED_NOTE}\n\nThe learner says:\nWhy is stress a tensor?")
    expect(chat.resume).to be false
  end

  it "resumes every interrupted chat, and only those" do
    provision(7)
    provision(8)
    rt = build_runtime
    cut = described_class.new(course_id: 7, runtime: rt)
    id = cut.submit(text: "Explain Mohr's circle")["run"]["id"]
    rt.get("/runs/#{id}").merge!("status" => "failed", "usageLimit" => { "provider" => "anthropic" })
    calm = described_class.new(course_id: 8, runtime: rt)
    calm_id = calm.submit(text: "Thanks!")["run"]["id"]
    rt.get("/runs/#{calm_id}").merge!("status" => "completed", "events" => [{ "type" => "message", "text" => "Any time." }])

    allow(OpenLms::AgentRuntime).to receive(:new).and_return(rt)
    expect(OpenLms::Resumption.resume_all(runtime: rt)).to eq(["course-7:chat"])
  end
end
