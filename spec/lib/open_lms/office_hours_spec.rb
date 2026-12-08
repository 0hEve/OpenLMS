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

describe OpenLms::OfficeHours do
  subject(:store) { described_class.new(dir:) }

  attr_reader :dir

  around do |example|
    Dir.mktmpdir("office-hours") do |tmp|
      @dir = tmp
      example.run
    end
  end

  it "starts blank and persists updates privately" do
    expect(store.read["messages"]).to eql([])
    store.update do |s|
      s["messages"] << described_class.message("learner", "Teach me maths")
      s
    end
    expect(store.read["messages"].pluck("text")).to eql(["Teach me maths"])
    expect(File.stat(store.file).mode & 0o777).to be(0o600)
  end

  it "archives the conversation on reset" do
    store.update { |s| s["messages"] << described_class.message("learner", "hi") }
    expect(store.reset!["messages"]).to eql([])
    expect(Dir.children(File.join(dir, "archive")).length).to be(1)
  end

  describe ".build_widget" do
    it "builds a choice widget with ids" do
      w = described_class.build_widget({ kind: "choice", options: [{ label: "A" }, { label: "B" }] })
      expect(w).to include("kind" => "choice", "multiple" => false, "response" => nil)
      expect(w["options"].pluck("id")).to eql(%w[o1 o2])
    end

    it "keeps quiz questions without an answer key" do
      w = described_class.build_widget({ kind: "quiz", questions: [{ prompt: "2+2?", options: %w[3 4], answer: 1 }] })
      expect(w["questions"].first.keys).to match_array(%w[id prompt options])
    end

    it "rejects unknown kinds and missing options" do
      expect { described_class.build_widget({ kind: "deadline" }) }.to raise_error(described_class::Invalid)
      expect { described_class.build_widget({ kind: "choice", options: [{ label: "A" }] }) }.to raise_error(described_class::Invalid)
    end
  end

  describe ".normalize_response" do
    it "sums availability into weekly hours and never asks for a deadline" do
      widget = described_class.build_widget({ kind: "availability" })
      response, summary = described_class.normalize_response(widget, { days: { mon: 2, sat: 20, xyz: 3 } })
      expect(response).to eql({ "days" => { "mon" => 2.0, "sat" => 20.0 }, "weekly_hours" => 22.0 })
      expect(summary).to eql("22 h a week: Mon 2 h, Sat 20 h")
    end

    it "accepts quiz answers by option index or unsure" do
      widget = described_class.build_widget({ kind: "quiz", questions: [{ id: "q1", prompt: "?", options: %w[a b] }, { id: "q2", prompt: "?" }] })
      response, = described_class.normalize_response(widget, { answers: { q1: "1", q2: "unsure" } })
      expect(response).to eql({ "answers" => { "q1" => 1, "q2" => "unsure" } })
    end

    it "accepts a link or an existing folder as material" do
      widget = described_class.build_widget({ kind: "material" })
      expect(described_class.normalize_response(widget, { ref: "https://ocw.mit.edu/courses/18-06" }).first).to eql({ "kind" => "url", "ref" => "https://ocw.mit.edu/courses/18-06" })
      expect(described_class.normalize_response(widget, { ref: dir }).first).to eql({ "kind" => "folder", "ref" => dir })
      expect { described_class.normalize_response(widget, { ref: "/no/such/folder" }) }.to raise_error(described_class::Invalid)
    end
  end

  describe ".merge_plan" do
    let(:plan) { store.blank_plan }

    it "merges goal, knowledge and path" do
      described_class.merge_plan(plan, { goal: { text: "Teach me maths", breadth: "broad" }, path: [{ code: "MATH 101", title: "Calculus I", status: "placed" }] })
      expect(plan["goal"]).to eql({ "text" => "Teach me maths", "breadth" => "broad" })
      expect(plan["path"].first).to include("code" => "MATH 101", "status" => "placed")
    end

    it "refuses a finish date before every open course has a drafted syllabus" do
      described_class.merge_plan(plan, { path: [{ code: "MATH 201", title: "Linear Algebra", syllabus_hours: 60 }, { code: "MATH 221", title: "Analysis" }] })
      plan["availability"] = { "weekly_hours" => 10 }
      expect { described_class.merge_plan(plan, { projection: { finish_on: "2027-06-01" } }) }
        .to raise_error(described_class::Invalid, /MATH 221/)
    end

    it "accepts a finish date once syllabi and availability exist" do
      described_class.merge_plan(plan, { path: [{ code: "MATH 101", title: "Calculus", status: "placed" }, { code: "MATH 201", title: "Linear Algebra", syllabus_hours: 60 }] })
      plan["availability"] = { "weekly_hours" => 10 }
      described_class.merge_plan(plan, { projection: { finish_on: "2027-03-01", basis: "10 h a week" } })
      expect(plan["projection"]).to eql({ "finish_on" => "2027-03-01", "total_hours" => 60.0, "basis" => "10 h a week" })
    end

    it "keeps the finish date across path edits only while every course has syllabus hours" do
      described_class.merge_plan(plan, { path: [{ code: "MATH 201", title: "Linear Algebra", syllabus_hours: 60 }] })
      plan["availability"] = { "weekly_hours" => 10 }
      described_class.merge_plan(plan, { projection: { finish_on: "2027-03-01" } })
      described_class.merge_plan(plan, { path: [{ code: "MATH 201", title: "Linear Algebra", syllabus_hours: 60, course_id: 7 }] })
      expect(plan["projection"]).to include("finish_on" => "2027-03-01", "total_hours" => 60.0)
      described_class.merge_plan(plan, { path: [{ code: "MATH 221", title: "Analysis" }] })
      expect(plan["projection"]).to be_nil
    end
  end
end
