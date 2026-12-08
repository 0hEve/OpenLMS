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

describe OpenLms::Dean do
  subject(:dean) { described_class.new(store:, runtime:) }

  let(:store) { OpenLms::OfficeHours.new(dir:) }
  let(:runtime) { instance_double(OpenLms::AgentRuntime) }

  attr_reader :dir

  around do |example|
    Dir.mktmpdir("office-hours") do |tmp|
      @dir = tmp
      example.run
    end
  end

  before do
    allow(runtime).to receive(:get).with("/settings", timeout: 10).and_return({ "selection" => { "provider" => "anthropic" } })
  end

  it "starts a run of the Dean in the office-hours lane with the learner's words" do
    expect(runtime).to receive(:post) do |path, body, **|
      expect(path).to eql("/runs")
      expect(body[:prompt]).to include("The learner says:\nTeach me maths")
      expect(body[:systemPrompt]).to include("Never ask for a deadline")
      expect(body[:lane]).to eql("office-hours")
      expect(body[:workspace]).to eql(dir)
      expect(body[:sessionId]).to be_nil
      { "id" => "run_1", "status" => "queued", "provider" => "anthropic" }
    end
    state = dean.submit(text: "Teach me maths")
    expect(state["run"]).to include("id" => "run_1", "status" => "queued")
    expect(state["messages"].last).to include("role" => "learner", "text" => "Teach me maths")
  end

  it "refuses a second turn while the Dean is answering" do
    allow(runtime).to receive(:post).and_return({ "id" => "run_1", "status" => "running" })
    dean.submit(text: "hi")
    expect { dean.submit(text: "again") }.to raise_error(described_class::Busy)
  end

  it "attaches the widgets the Dean asked for to its reply when the run ends" do
    allow(runtime).to receive(:post).and_return({ "id" => "run_1", "status" => "running", "provider" => "anthropic" })
    dean.submit(text: "Teach me maths")
    widget = OpenLms::OfficeHours.build_widget({ kind: "availability" })
    store.update { |s| s["pending_widgets"] << widget }
    allow(runtime).to receive(:get).with("/runs/run_1?events=1", timeout: 10).and_return(
      "status" => "completed",
      "sessionId" => "sess_1",
      "provider" => "anthropic",
      "events" => [{ "type" => "message", "text" => "Which days can you study?" }]
    )

    state = dean.sync
    reply = state["messages"].last
    expect(reply).to include("role" => "dean", "text" => "Which days can you study?")
    expect(reply["widgets"].pluck("id")).to eql([widget["id"]])
    expect(state["session"]).to eql({ "id" => "sess_1", "provider" => "anthropic" })
    expect(state["pending_widgets"]).to eql([])
  end

  it "applies a finished run only once" do
    allow(runtime).to receive(:post).and_return({ "id" => "run_1", "status" => "running" })
    dean.submit(text: "hi")
    allow(runtime).to receive(:get).with("/runs/run_1?events=1", timeout: 10)
                                   .and_return("status" => "completed", "events" => [{ "type" => "message", "text" => "Hello" }])
    stale = store.read
    dean.sync
    allow(store).to receive(:read).and_return(stale) # a second tab that read the state before the first sync wrote it
    expect(dean.sync["messages"].count { |m| m["role"] == "dean" }).to be(1)
  end

  it "records an answered widget, puts availability in the plan and resumes the session" do
    widget = OpenLms::OfficeHours.build_widget({ kind: "availability" })
    store.update do |s|
      s["messages"] << OpenLms::OfficeHours.message("dean", "When can you study?", "widgets" => [widget])
      s["session"] = { "id" => "sess_1", "provider" => "anthropic" }
      s
    end
    expect(runtime).to receive(:post) do |_path, body, **|
      expect(body[:sessionId]).to eql("sess_1")
      expect(body[:prompt]).to include("answered your availability question")
      { "id" => "run_2", "status" => "queued" }
    end
    state = dean.submit(widget_id: widget["id"], response: { days: { tue: 3, sun: 6 } })
    expect(state["plan"]["availability"]).to eql({ "days" => { "tue" => 3.0, "sun" => 6.0 }, "weekly_hours" => 9.0 })
    expect(OpenLms::OfficeHours.find_widget(state, widget["id"])["response"]).to be_present
  end

  it "replays the conversation when the provider changed" do
    store.update do |s|
      s["messages"] << OpenLms::OfficeHours.message("learner", "Teach me maths")
      s["messages"] << OpenLms::OfficeHours.message("dean", "What is your goal?")
      s["session"] = { "id" => "codex_thread", "provider" => "openai" }
      s
    end
    expect(runtime).to receive(:post) do |_path, body, **|
      expect(body[:sessionId]).to be_nil
      expect(body[:prompt]).to start_with("Conversation so far")
      expect(body[:prompt]).to include("Dean: What is your goal?")
      { "id" => "run_3", "status" => "queued" }
    end
    dean.submit(text: "Deep understanding")
  end

  it "notes a runtime that is down in the conversation" do
    allow(runtime).to receive(:get).with("/settings", timeout: 10).and_raise(OpenLms::AgentRuntime::Unavailable, "not running")
    expect { dean.submit(text: "hi") }.to raise_error(OpenLms::AgentRuntime::Unavailable)
    expect(store.read["messages"].last).to include("role" => "system", "error" => true, "text" => "not running")
  end
end
