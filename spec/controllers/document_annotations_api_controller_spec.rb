# frozen_string_literal: true

require "spec_helper"

describe DocumentAnnotationsApiController do
  before(:once) do
    course_with_teacher(active_all: true)
    student_in_course(active_all: true)
    @attachment = attachment_model(
      context: @course,
      filename: "homework.pdf",
      content_type: "application/pdf"
    )
  end

  it "allows AI faculty/teachers to create, list, update, and delete annotations via API" do
    user_session(@teacher)

    post :create,
         params: {
           file_id: @attachment.id,
           annotation_type: "highlight",
           page: 0,
           color: "#FACC15",
           contents: "Great intuition on step 2!",
           geometry: { rects: [{ x: 0.1, y: 0.2, width: 0.4, height: 0.03 }] }
         },
         as: :json
    expect(response).to have_http_status(:created)
    ann_id = response.parsed_body["id"]

    get :index, params: { file_id: @attachment.id }, as: :json
    expect(response).to be_successful
    expect(response.parsed_body.length).to eq(1)
    expect(response.parsed_body.first["contents"]).to eq("Great intuition on step 2!")

    patch :update,
          params: {
            file_id: @attachment.id,
            id: ann_id,
            contents: "Excellent intuition on step 2!"
          },
          as: :json
    expect(response).to be_successful
    expect(response.parsed_body["contents"]).to eq("Excellent intuition on step 2!")

    delete :destroy, params: { file_id: @attachment.id, id: ann_id }, as: :json
    expect(response).to be_successful
    expect(DocumentAnnotation.active.where(attachment: @attachment)).to be_empty
  end
end
