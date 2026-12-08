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
end
