# frozen_string_literal: true

require "spec_helper"

describe OpenlmsDocviewerController do
  render_views
  before do
    course_with_teacher(active_all: true)
    student_in_course(active_all: true)
    @attachment = attachment_model(
      context: @course,
      display_name: "Lecture 1.pdf",
      uploaded_data: stub_file_data(
        "lecture.pdf",
        "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
        "application/pdf"
      )
    )
  end

  around do |example|
    prev = Openlms::Docviewer.instance_variable_get(:@enabled_override)
    Openlms::Docviewer.enabled_override = true
    example.run
  ensure
    Openlms::Docviewer.enabled_override = prev
  end

  def signed_token(overrides = {})
    Openlms::Docviewer.sign_session(
      {
        "attachment_id" => @attachment.id,
        "user_id" => @student.id,
        "submission_id" => nil,
        "annotation_context" => nil,
        "enable_annotations" => true,
        "read_only" => false,
        "can_moderate" => false
      }.merge(overrides)
    )
  end

  describe "GET #show" do
    it "renders the inline viewer with signed session config" do
      user_session(@student)
      get :show, params: { token: signed_token }
      expect(response).to be_successful
      expect(response.body).to include("dv-config")
      expect(response.body).to include("Lecture 1.pdf")
    end

    it "renders only the feedback list for the comment column with layout=panel" do
      user_session(@student)
      get :show, params: { token: signed_token, layout: "panel" }
      page = Nokogiri::HTML5(response.body)

      aggregate_failures do
        expect(page.at_css("body.dv-panel #dv-list")).not_to be_nil
        expect(page.at_css(".dv-bar, #dv-doc")).to be_nil
        expect(JSON.parse(page.at_css("#dv-config").text)["layout"]).to eq "panel"
      end
    end

    it "rejects invalid or tampered tokens" do
      user_session(@student)
      get :show, params: { token: "invalid.token" }
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe "GET #content and #download" do
    it "streams PDF bytes inline for #content" do
      user_session(@student)
      get :content, params: { token: signed_token }
      expect(response).to be_successful
      expect(response.media_type).to eq("application/pdf")
      expect(response.headers["Content-Disposition"]).to include("inline")
      expect(response.body).to start_with("%PDF-1.4")
    end

    it "streams PDF bytes as attachment for #download" do
      user_session(@student)
      get :download, params: { token: signed_token }
      expect(response).to be_successful
      expect(response.headers["Content-Disposition"]).to include("attachment")
    end
  end

  describe "GET #asset" do
    it "serves local pdf.min.mjs and rejects unknown assets" do
      get :asset, params: { asset: "pdf.min.mjs" }
      expect(response).to be_successful
      expect(response.media_type).to eq("application/javascript")

      get :asset, params: { asset: "unknown.js" }
      expect(response).to have_http_status(:not_found)
    end
  end

  describe "annotations" do
    let!(:feedback) do
      DocumentAnnotation.create!(attachment: @attachment,
                                 user: @teacher,
                                 annotation_type: "highlight",
                                 contents: "Check proof",
                                 geometry: { "rects" => [{ "x" => 0.1, "y" => 0.1, "width" => 0.3, "height" => 0.02 }] })
    end

    it "lists feedback and lets the learner reply to and delete their reply" do
      user_session(@student)
      token = signed_token

      post :annotations_create, params: { token:, parent_id: feedback.id, contents: "Makes sense now" }, as: :json
      expect(response).to have_http_status(:created)
      reply_id = response.parsed_body.dig("annotation", "id")

      get :annotations_index, params: { token: }, as: :json
      expect(response.parsed_body["annotations"].pluck("annotation_type")).to eq(%w[highlight comment_reply])

      delete :annotations_destroy, params: { token:, id: feedback.id }, as: :json
      expect(response).to have_http_status(:forbidden)

      delete :annotations_destroy, params: { token:, id: reply_id }, as: :json
      expect(response).to be_successful
    end

    it "forbids replies when the session is read-only" do
      user_session(@student)
      post :annotations_create, params: { token: signed_token("read_only" => true), parent_id: feedback.id, contents: "No" }, as: :json
      expect(response).to have_http_status(:forbidden)
    end
  end
end
