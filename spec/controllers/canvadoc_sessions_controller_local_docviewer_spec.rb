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
end
