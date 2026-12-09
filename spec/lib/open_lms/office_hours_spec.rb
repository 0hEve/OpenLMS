# frozen_string_literal: true

require "spec_helper"
require "tmpdir"

RSpec.describe OpenLms::OfficeHours do
  let(:store) { described_class.new(dir: @dir, migrate_legacy: false) }

  around do |example|
    Dir.mktmpdir("openlms-office-hours-") do |dir|
      @dir = dir
      example.run
    end
  end

  it "stores state outside faculty/dean in host-owned state/office-hours" do
    expect(described_class.state_dir).to end_with("faculty/state/office-hours")
    expect(described_class.state_dir).not_to include("faculty/dean")
  end

  it "derives projection dynamically from syllabus hours, availability, and pace" do
    plan = store.blank_plan
    plan = described_class.merge_plan(
      plan,
      "goals" => [{
        "id" => "maths",
        "text" => "Learn calculus",
        "stage" => "planning",
        "path" => [
          { "code" => "MATH 101", "title" => "Calculus I", "status" => "full", "syllabus_hours" => 20, "course_id" => 10 }
        ]
      }]
    )
    plan["availability"] = { "days" => { "mon" => 5.0, "wed" => 5.0 }, "weekly_hours" => 10.0 }

    today = Date.new(2026, 12, 7) # Monday
    proj1 = described_class.compute_projection(plan, today:)
    expect(proj1["finish_on"]).to eq("2026-12-21")
    expect(proj1["total_hours"]).to eq(20.0)

    # Changing availability updates projection immediately with no stale date.
    plan["availability"] = { "days" => { "mon" => 10.0, "wed" => 10.0 }, "weekly_hours" => 20.0 }
    proj2 = described_class.compute_projection(plan, today:)
    expect(proj2["finish_on"]).to eq("2026-12-14")

    # Roster syllabus_hours overrides plan hours for opened courses.
    roster = { "courses" => [{ "course_id" => 10, "syllabus_hours" => 40.0 }] }
    proj3 = described_class.compute_projection(plan, roster:, today:)
    expect(proj3["total_hours"]).to eq(40.0)
    expect(proj3["finish_on"]).to eq("2026-12-21")
  end

  it "keeps projection nil with a clear reason while any open course lacks syllabus_hours" do
    plan = described_class.merge_plan(
      store.blank_plan,
      "goal" => { "text" => "Maths" },
      "path" => [
        { "code" => "MATH 100", "title" => "Precalc", "status" => "placed" },
        { "code" => "MATH 101", "title" => "Calc I", "status" => "full", "syllabus_hours" => 40 },
        { "code" => "MATH 102", "title" => "Calc II", "status" => "full" }
      ]
    )
    plan["availability"] = { "days" => { "mon" => 4.0 }, "weekly_hours" => 4.0 }
    proj = described_class.compute_projection(plan)
    expect(proj["finish_on"]).to be_nil
    expect(proj["drafted"]).to eq(1)
    expect(proj["open_count"]).to eq(2)
    expect(proj["pending_reason"]).to include("1 of 2")
  end

  it "validates and normalizes widget responses" do
    widget = described_class.build_widget(
      "kind" => "availability",
      "title" => "Weekly time"
    )
    normalized, summary = described_class.normalize_response(widget, { "days" => { "mon" => 2, "sat" => 4 } })
    expect(normalized["weekly_hours"]).to eq(6.0)
    expect(summary).to include("6 h a week")
  end

  it "lets the Dean set availability and closes open availability forms" do
    plan = described_class.merge_plan(nil, { "availability" => { "days" => { "Mon" => 2, "tue" => 2, "sat" => 5, "sun" => 0 } } })
    expect(plan["availability"]).to eq("days" => { "mon" => 2.0, "tue" => 2.0, "sat" => 5.0 }, "weekly_hours" => 9.0)
    expect { described_class.merge_plan(nil, { "availability" => { "days" => { "mon" => 0 } } }) }.to raise_error(described_class::Invalid)

    form = described_class.build_widget("kind" => "availability")
    state = { "plan" => plan, "messages" => [{ "widgets" => [form] }], "pending_widgets" => [described_class.build_widget("kind" => "availability")] }
    described_class.close_settled_widgets!(state, { "availability" => { "days" => { "mon" => 2 } } })
    expect(form["response"]).to include("weekly_hours" => 9.0, "set_by" => "dean")
    expect(state["pending_widgets"]).to be_empty
  end

  it "closes material, quiz and proposal forms the Dean settled in earlier turns" do
    material, quiz, proposal = [
      { "kind" => "material" },
      { "kind" => "quiz", "questions" => [{ "prompt" => "2 + 2?" }] },
      { "kind" => "proposal", "courses" => [{ "code" => "MATH 101", "title" => "Calc I" }] }
    ].map { |w| described_class.build_widget(w) }
    pending = described_class.build_widget("kind" => "material")
    state = { "plan" => described_class.merge_plan(nil, { "goal" => { "text" => "Calculus" }, "stage" => "placement" }), "messages" => [{ "widgets" => [material, quiz, proposal] }], "pending_widgets" => [pending] }

    described_class.close_settled_widgets!(state, { "stage" => "placement" })
    expect([material, quiz, proposal].pluck("response")).to all(be_nil)

    described_class.close_settled_widgets!(state, { "materials" => [{ "ref" => "https://ocw.mit.edu/18-01" }] })
    expect(material["response"]).to eq("set_by" => "dean")
    expect(state["pending_widgets"]).to eq([pending])

    state["plan"] = described_class.merge_plan(state["plan"], { "stage" => "planning" })
    described_class.close_settled_widgets!(state, { "stage" => "planning" })
    expect(quiz["response"]).to eq("set_by" => "dean")
    expect(proposal["response"]).to be_nil

    state["plan"] = described_class.merge_plan(state["plan"], { "stage" => "approved" })
    described_class.close_settled_widgets!(state, { "stage" => "approved" })
    expect(proposal["response"]).to eq("set_by" => "dean")
  end
  it "lets the Dean fold chosen open forms and lists the ones still open" do
    quiz = described_class.build_widget("kind" => "quiz", "title" => "Placement", "questions" => [{ "prompt" => "2 + 2?" }])
    choice = described_class.build_widget("kind" => "choice", "options" => [{ "label" => "A" }, { "label" => "B" }])
    state = { "plan" => described_class.merge_plan(nil, {}), "messages" => [{ "widgets" => [quiz] }, { "widgets" => [choice] }] }
    expect(described_class.open_widgets(state)).to eq([{ "id" => quiz["id"], "kind" => "quiz", "title" => "Placement" }, { "id" => choice["id"], "kind" => "choice" }])

    expect(described_class.close_widgets!(state) { |w| w["id"] == quiz["id"] }).to eq([quiz["id"]])
    expect(quiz["response"]).to eq("set_by" => "dean")
    expect(described_class.open_widgets(state).pluck("id")).to eq([choice["id"]])
    expect(described_class.close_widgets!(state) { |w| w["id"] == quiz["id"] }).to eq([])
  end
  it "closes settled forms in a side thread using main's plan" do
    hours = described_class.build_widget("kind" => "availability")
    quiz = described_class.build_widget("kind" => "quiz", "questions" => [{ "prompt" => "2 + 2?" }])
    side = store.thread("th_0123456789ab")
    side.update { |s| s["messages"] = [{ "widgets" => [hours, quiz] }] }
    plan = described_class.merge_plan(nil, { "goal" => { "text" => "Calculus" }, "stage" => "planning", "availability" => { "days" => { "sat" => 4 } } })

    side.update { |s| described_class.close_settled_widgets!(s, { "stage" => "planning", "availability" => { "days" => { "sat" => 4 } } }, plan:) }
    responses = side.read["messages"].first["widgets"].pluck("response")
    expect(responses).to eq([{ "days" => { "sat" => 4.0 }, "weekly_hours" => 4.0, "set_by" => "dean" }, { "set_by" => "dean" }])
  end
end
