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

describe OpenLms::LivePage do
  let_once(:course) { course_factory(active_all: true) }
  let_once(:student) { student_in_course(course:, active_all: true).user }
  let_once(:unit) { course.context_modules.create!(name: "Unit 1") }
  let_once(:lesson) { course.wiki_pages.create!(title: "Session 1", body: "notes") }
  let_once(:problem_set) { course.assignments.create!(title: "Problem Set 1", submission_types: "online_text_entry") }
  let_once(:lesson_tag) { unit.add_item(type: "wiki_page", id: lesson.id) }
  let_once(:problem_set_tag) { unit.add_item(type: "assignment", id: problem_set.id) }
  let(:today) { Date.new(2026, 12, 11) }

  def render(body)
    Nokogiri::HTML5.fragment(described_class.render(%(<div id="course-home" data-openlms-live>#{body}</div>), course:, user: student, today:))
  end

  describe ".render" do
    it "leaves pages without the live marker untouched" do
      html = %(<div data-date="2026-12-11">11</div>)
      expect(described_class.render(html, course:, user: student, today:)).to be(html)
    end

    it "uses the app's time zone for a reader without one, such as the professor's API user" do
      professor = teacher_in_course(course:, active_all: true).user
      professor.update!(time_zone: nil)
      html = described_class.render(%(<div data-openlms-live><div data-date="#{Time.zone.today.iso8601}">x</div></div>), course:, user: professor)
      expect(html).to include(%(class="is-today"))
    end

    it "marks days and weeks as past, today or future" do
      doc = render(%(<div data-date="2026-12-10">10</div><div class="cell is-past" data-date="2026-12-11">11</div><div data-date="2026-12-12">12</div>) +
                   %(<div data-week="2026-12-07">this week</div><div data-week="2026-12-14">next week</div>))
      expect(doc.css("[data-date]").map { |el| el["class"] }).to eql(["is-past", "cell is-today", "is-future"])
      expect(doc.css("[data-week]").map { |el| el["class"] }).to eql(%w[is-today is-future])
    end

    it "marks links to the items the learner finished" do
      problem_set.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      doc = render(%(<a href="/courses/#{course.id}/assignments/#{problem_set.id}">PS 1</a>) +
                   %(<a href="http://127.0.0.1:3939/courses/#{course.id}/modules/items/#{problem_set_tag.id}">PS 1</a>) +
                   %(<a class="is-done" href="/courses/#{course.id}/pages/#{lesson.url}">Session 1</a>))
      expect(doc.css("a").map { |a| a["class"] }).to eql(["is-done", "is-done", nil])
    end

    it "fills up next and progress from the module items the learner has not finished" do
      AssetUserAccess.create!(user: student, context: course, asset_code: lesson.asset_string)
      lesson_tag
      problem_set_tag
      doc = render(%(<div data-openlms="up-next"></div><div data-openlms="progress"></div>))
      expect(doc.css(".up-next a").map { |a| [a.text, a["href"]] }).to eql([["Problem Set 1", "/courses/#{course.id}/modules/items/#{problem_set_tag.id}"]])
      expect(doc.at_css(".progress-text").text).to eql("1 of 2 done")
      expect(doc.at_css(".progress-fill")["style"]).to eql("width:50%")
    end

    it "lists up next in module order, not by each item's position within its module" do
      later = course.context_modules.create!(name: "Unit 2")
      later.add_item(type: "wiki_page", id: course.wiki_pages.create!(title: "Session 5", body: "x").id)
      lesson_tag
      problem_set_tag
      doc = render(%(<div data-openlms="up-next" data-count="3"></div>))
      expect(doc.css(".up-next a").map(&:text)).to eql(["Session 1", "Problem Set 1", "Session 5"])
    end

    it "says the learner is caught up when nothing is left" do
      problem_set.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      AssetUserAccess.create!(user: student, context: course, asset_code: lesson.asset_string)
      lesson_tag
      problem_set_tag
      doc = render(%(<div data-openlms="up-next" data-empty="Nothing left. Rest."></div>))
      expect(doc.at_css(".up-next-empty").text).to eql("Nothing left. Rest.")
    end
  end
end
