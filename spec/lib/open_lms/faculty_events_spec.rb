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

describe OpenLms::FacultyEvents do
  include WebMock::API

  let_once(:course) { course_factory(active_all: true) }
  let_once(:student) { student_in_course(course:, active_all: true).user }
  # Stands in for the AI professor: it grades and comments, but is not a student.
  let_once(:professor) { teacher_in_course(course:, active_all: true).user }

  before { described_class.enabled = true }
  after { described_class.enabled = nil }

  # [course_id, event, learner_id] for each event queued to send now (not a pending progress report).
  def queued
    Delayed::Job.where(tag: "OpenLms::FacultyEvents.deliver", singleton: nil).order(:id).map { |job| job.payload_object.args }
  end

  describe "submissions" do
    let(:assignment) { course.assignments.create!(title: "Essay 1", submission_types: "online_text_entry", points_possible: 10) }

    it "wakes the professor when the learner hands in work" do
      assignment.submit_homework(student, submission_type: "online_text_entry", body: "answer")

      course_id, event, learner_id = queued.sole
      expect(course_id).to be(course.id)
      expect(learner_id).to be(student.id)
      expect(event[:type]).to eql("submission.submitted")
      expect(event[:payload]).to eql({ assignment_id: assignment.id })
      expect(event[:id]).to match(/\A\h{8}-/)
    end

    it "stays quiet when the professor grades or comments" do
      submission = assignment.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      Delayed::Job.delete_all

      assignment.grade_student(student, grade: 8, grader: professor)
      submission.reload.add_comment(author: professor, comment: "Good start")
      expect(queued).to be_empty
    end

    it "sends the learner's comments on their own submission" do
      submission = assignment.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      Delayed::Job.delete_all

      submission.add_comment(author: student, comment: "Why did I lose a point on part b?")
      _course_id, event = queued.sole
      expect(event[:type]).to eql("student.message")
      expect(event[:summary]).to include("Why did I lose a point on part b?")
      expect(event[:payload]).to eql({ assignment_id: assignment.id })
    end

    it "does not send unpublished draft comments" do
      submission = assignment.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      Delayed::Job.delete_all

      submission.add_comment(author: student, comment: "draft", draft_comment: true)
      expect(queued).to be_empty
    end
  end

  describe "quizzes" do
    let(:quiz) do
      quiz = course.quizzes.create!(title: "Integration by parts", quiz_type: "assignment")
      quiz.quiz_questions.create!(question_data: test_quiz_data.first)
      quiz.generate_quiz_data
      quiz.workflow_state = "available"
      quiz.save!
      quiz
    end

    def finish_quiz
      quiz_submission = quiz.generate_submission(student)
      quiz_submission.complete!({ "question_#{quiz.quiz_questions.first.id}" => "1490" })
    end

    it "sends one quiz.completed event, not a second one for the assignment submission" do
      finish_quiz

      course_id, event = queued.sole
      expect(course_id).to be(course.id)
      expect(event[:type]).to eql("quiz.completed")
      expect(event[:payload]).to eql({ quiz_id: quiz.id, assignment_id: quiz.assignment_id })
    end

    it "stays quiet when the professor regrades the attempt" do
      quiz_submission = finish_quiz
      Delayed::Job.delete_all

      quiz_submission.reload.update_scores(grader_id: professor.id, fudge_points: 1)
      expect(queued).to be_empty
    end
  end

  describe "modules" do
    let(:context_module) { course.context_modules.create!(name: "Unit 1") }
    let(:pages) { Array.new(2) { |i| course.wiki_pages.create!(title: "Notes #{i}", body: "notes") } }
    let(:tags) { pages.map { |page| context_module.add_item(type: "wiki_page", id: page.id) } }

    before do
      context_module.completion_requirements = tags.map { |tag| { id: tag.id, type: "must_view" } }
      context_module.save!
    end

    def progress_jobs
      Delayed::Job.where(singleton: "openlms_faculty_progress:course_#{course.id}")
    end

    it "waits for the learner's study session to go quiet before reporting progress" do
      tags.first.context_module_action(student, :read)

      expect(queued).to be_empty
      job = progress_jobs.sole
      expect(job.run_at).to be > 14.minutes.from_now
      expect(job.payload_object.args.second).to include(type: "module.progress_updated", payload: { module_id: context_module.id })
    end

    it "does not report progress the professor's grade made" do
      assignment = course.assignments.create!(title: "PS1", submission_types: "online_text_entry", points_possible: 10)
      tag = context_module.add_item(type: "assignment", id: assignment.id)
      context_module.completion_requirements = tags.map { |t| { id: t.id, type: "must_view" } } +
                                               [{ id: tag.id, type: "min_score", min_score: 5 }]
      context_module.save!
      assignment.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      Delayed::Job.delete_all

      assignment.grade_student(student, grade: 9, grader: professor)
      expect(context_module.context_module_progressions.find_by(user: student).requirements_met).to include(include(type: "min_score"))
      expect(progress_jobs).to be_empty
      expect(queued).to be_empty
    end

    it "sends module.completed at once and drops the pending progress report" do
      tags.each { |tag| tag.context_module_action(student, :read) }

      _course_id, event = queued.sole
      expect(event[:type]).to eql("module.completed")
      expect(event[:payload]).to eql({ module_id: context_module.id })
      expect(progress_jobs).to be_empty
    end
  end

  describe "document annotations" do
    let(:attachment) { attachment_model(context: course, filename: "notes.pdf", content_type: "application/pdf") }

    it "sends the learner's notes on a course file" do
      annotation = DocumentAnnotation.create!(attachment:,
                                              user: student,
                                              annotation_type: "point",
                                              page: 2,
                                              contents: "What does this step mean?",
                                              geometry: { "x" => 0.1, "y" => 0.2 })

      _course_id, event = queued.sole
      expect(event[:type]).to eql("annotation.created")
      expect(event[:summary]).to include("page 3")
      expect(event[:payload]).to eql({ file_id: attachment.id, annotation_id: annotation.id })
    end

    it "points notes on a submitted file at the assignment and file index, which the professor's tools take" do
      assignment = course.assignments.create!(title: "Proofs", submission_types: "online_upload")
      uploads = %w[part1.pdf part2.pdf].map { |name| attachment_model(context: student, filename: name, content_type: "application/pdf") }
      submission = assignment.submit_homework(student, submission_type: "online_upload", attachments: uploads)
      Delayed::Job.delete_all

      DocumentAnnotation.create!(attachment: uploads.last,
                                 submission:,
                                 user: student,
                                 annotation_type: "point",
                                 contents: "Is step 2 right?",
                                 geometry: { "x" => 0.1, "y" => 0.2 })
      _course_id, event = queued.sole
      expect(event[:payload]).to include(assignment_id: assignment.id, attachment_index: 1)
      expect(event[:payload]).not_to have_key(:file_id)
    end

    it "stays quiet for the professor's own annotations" do
      DocumentAnnotation.create!(attachment:,
                                 user: professor,
                                 annotation_type: "point",
                                 contents: "Note this",
                                 geometry: { "x" => 0.1, "y" => 0.2 })
      expect(queued).to be_empty
    end
  end

  describe ".work_ahead" do
    let(:start) { 2.weeks.ago.beginning_of_day }

    before { course.update!(start_at: start) }

    def homework(title, due_at, published: true)
      course.assignments.create!(title:, due_at:, submission_types: "online_text_entry", points_possible: 10,
                                 workflow_state: published ? "published" : "unpublished")
    end

    def ahead
      described_class.work_ahead(course, student.id)
    end

    it "counts the plan's days the learner has left, wherever the calendar is" do
      ps1 = homework("PS1", start + 3.days)
      ps2 = homework("PS2", start + 7.days)
      ps3 = homework("PS3", start + 10.days)
      homework("PS4", start + 14.days)
      homework("Draft", start + 20.days, published: false)
      course.assignments.create!(title: "Undated reading", submission_types: "online_text_entry")
      expect(ahead).to eql({ days: 14.0, items: 4 })

      # Done early, long before its due date: the buffer shrinks now, not when the date passes.
      ps3.submit_homework(student, submission_type: "online_text_entry", body: "answer")
      expect(ahead).to eql({ days: 11.0, items: 3 })

      # Excused or graded without a hand-in is done too; overdue work still counts.
      ps1.grade_student(student, excuse: true, grader: professor)
      ps2.grade_student(student, grade: 8, grader: professor)
      expect(ahead).to eql({ days: 4.0, items: 1 })
    end

    it "splits a day among items due together and caps one item at a week" do
      homework("Quiz A", start + 2.days)
      homework("Quiz B", start + 2.days)
      homework("Final", start + 90.days)
      expect(ahead).to eql({ days: 9.0, items: 3 })
    end
  end

  describe ".deliver" do
    let(:url) { "http://127.0.0.1:3941/faculty/courses/42/events" }
    let(:event) { { type: "quiz.completed", summary: "4/10" } }
    let(:home) { Dir.mktmpdir("openlms-home") }

    before do
      FileUtils.mkdir_p(File.join(home, "tokens"))
      File.write(File.join(home, "tokens", "agents.token"), "secret-token\n")
      allow(OpenLms::AgentRuntime).to receive(:new).and_return(OpenLms::AgentRuntime.new(port: 3941, home:))
    end

    after { FileUtils.remove_entry(home) }

    it "posts the event with the runtime's token" do
      stub = stub_request(:post, url)
             .with(body: event.to_json, headers: { "Authorization" => "Bearer secret-token" })
             .to_return(status: 202, body: { queued: true }.to_json)
      expect(described_class.deliver(42, event)).to eql({ "queued" => true })
      expect(stub).to have_been_requested
    end

    it "adds the learner's unfinished work when it knows the learner" do
      course.assignments.create!(title: "PS1", due_at: 3.days.from_now, submission_types: "online_text_entry", workflow_state: "published")
      url = "http://127.0.0.1:3941/faculty/courses/#{course.id}/events"
      stub = stub_request(:post, url).with(body: hash_including("type" => "quiz.completed", "work_ahead" => { "days" => 7.0, "items" => 1 }))
                                     .to_return(status: 202, body: "{}")
      course.update!(start_at: 1.week.ago)
      described_class.deliver(course.id, event, student.id)
      expect(stub).to have_been_requested
    end

    it "drops the event when the course has no professor" do
      stub_request(:post, url).to_return(status: 404, body: { error: "course 42 has no professor yet" }.to_json)
      expect(described_class.deliver(42, event)).to be_nil
    end

    it "raises so the job retries when the runtime is down, restarted or failing" do
      stub_request(:post, url).to_raise(Errno::ECONNREFUSED)
      expect { described_class.deliver(42, event) }.to raise_error(OpenLms::AgentRuntime::Unavailable)

      [401, 500].each do |status|
        stub_request(:post, url).to_return(status:, body: "{}")
        expect { described_class.deliver(42, event) }.to raise_error(OpenLms::AgentRuntime::Error)
      end
    end
  end
end
