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
      expect(response.body).to include("openlms-docviewer-config")
      expect(response.body).to include("Lecture 1.pdf")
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

  describe "annotations CRUD" do
    it "creates, lists, updates, replies to, and deletes annotations" do
      user_session(@student)
      token = signed_token

      post :annotations_create,
           params: {
             token:,
             annotation_type: "point",
             page: 0,
             color: "#E11D48",
             contents: "Check proof",
             geometry: { x: 0.4, y: 0.5 }
           },
           as: :json
      expect(response).to have_http_status(:created)
      created = response.parsed_body["annotation"]
      expect(created["contents"]).to eq("Check proof")

      post :annotations_create,
           params: {
             token:,
             annotation_type: "comment_reply",
             parent_id: created["id"],
             contents: "Makes sense now"
           },
           as: :json
      expect(response).to have_http_status(:created)

      get :annotations_index, params: { token: }, as: :json
      expect(response).to be_successful
      expect(response.parsed_body["annotations"].size).to eq(2)

      patch :annotations_update,
            params: {
              token:,
              id: created["id"],
              contents: "Updated proof note",
              color: "#2563EB"
            },
            as: :json
      expect(response).to be_successful
      expect(response.parsed_body["annotation"]["contents"]).to eq("Updated proof note")
      expect(response.parsed_body["annotation"]["color"]).to eq("#2563EB")

      delete :annotations_destroy, params: { token:, id: created["id"] }, as: :json
      expect(response).to be_successful

      get :annotations_index, params: { token: }, as: :json
      expect(response.parsed_body["annotations"]).to be_empty
    end

    it "forbids creating annotations when read_only is true" do
      user_session(@student)
      post :annotations_create,
           params: {
             token: signed_token("read_only" => true),
             annotation_type: "point",
             page: 0,
             contents: "Should fail"
           },
           as: :json
      expect(response).to have_http_status(:forbidden)
    end
  end
end
