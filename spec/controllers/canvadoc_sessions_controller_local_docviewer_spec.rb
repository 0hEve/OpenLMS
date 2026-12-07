# frozen_string_literal: true

require "spec_helper"

describe CanvadocSessionsController do
  before(:once) do
    course_with_teacher(active_all: true)
    student_in_course(active_all: true)
    @attachment = attachment_model(
      context: @course,
      filename: "syllabus.pdf",
      content_type: "application/pdf"
    )
  end

  around do |example|
    prev = Openlms::Docviewer.instance_variable_get(:@enabled_override)
    Openlms::Docviewer.enabled_override = true
    example.run
  ensure
    Openlms::Docviewer.enabled_override = prev
  end

  it "redirects to the local OpenLMS DocViewer session without calling external Canvadocs" do
    user_session(@student)
    expect(Canvadocs.enabled?).to be true
    expect(@attachment.canvadocable?).to be true

    url = @attachment.canvadoc_url(@student)
    query = Rack::Utils.parse_nested_query(URI.parse(url).query)

    get :show, params: { blob: query["blob"], hmac: query["hmac"] }
    expect(response).to have_http_status(:found)
    expect(response.location).to include("/openlms_docviewer/sessions/")
  end

  it "saves file-upload submissions with previewable PDFs without calling cloud Canvadocs" do
    assignment = @course.assignments.create!(title: "HW1", submission_types: "online_upload")
    student_pdf = attachment_model(context: @student, filename: "hw1.pdf", content_type: "application/pdf")
    submission = assignment.submit_homework(@student, submission_type: "online_upload", attachments: [student_pdf])
    expect(submission).to be_persisted
    expect(submission.attachments).to include(student_pdf)
  end
end
