# frozen_string_literal: true

describe ProfessorChatController do
  before :once do
    course_with_student(active_all: true)
  end

  before do
    user_session(@student)
    allow(OpenLms).to receive(:local_request?).and_return(true)
    allow(OpenLms::ProfessorChat).to receive(:available?).and_return(true)
  end

  describe "GET show" do
    it "opens the Dean's thread in flight when the Faculty tab's link asks for it" do
      expect(OpenLms::ProfessorChat).to receive(:dean_thread_for).with(@course.id).and_return("as_0123456789ab")
      get :show, params: { course_id: @course.id, thread: "dean" }
      expect(response).to be_successful
      expect(assigns[:js_env][:PROFESSOR_CHAT]).to include(course_id: @course.id, thread: "as_0123456789ab")
      expect(assigns[:active_tab]).to eq("professor")
    end

    it "opens the main chat when no Dean thread is recent, or the thread is unknown" do
      allow(OpenLms::ProfessorChat).to receive(:dean_thread_for).and_return(nil)
      get :show, params: { course_id: @course.id, thread: "dean" }
      expect(assigns[:js_env][:PROFESSOR_CHAT][:thread]).to eq("main")
      get :show, params: { course_id: @course.id, thread: "../../etc" }
      expect(assigns[:js_env][:PROFESSOR_CHAT][:thread]).to eq("main")
    end

    it "is not found for a course without a professor" do
      allow(OpenLms::ProfessorChat).to receive(:available?).and_return(false)
      get :show, params: { course_id: @course.id }
      expect(response).to have_http_status(:not_found)
    end

    it "is closed to someone outside the course" do
      user_session(user_factory(active_all: true))
      get :show, params: { course_id: @course.id }
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe "POST create" do
    it "sends the learner's message to the professor's chat" do
      chat = instance_double(OpenLms::ProfessorChat, submit: { "messages" => [] })
      expect(OpenLms::ProfessorChat).to receive(:new).with(course_id: @course.id, thread: "th_0123456789ab").and_return(chat)
      post :create, params: { course_id: @course.id, thread_id: "th_0123456789ab", text: "Why?" }, format: :json
      expect(response).to be_successful
      expect(chat).to have_received(:submit).with(text: "Why?", attachments: nil)
    end

    it "refuses to write in a Dean thread" do
      allow(OpenLms::ProfessorChat).to receive(:dean_thread_for)
      post :create, params: { course_id: @course.id, thread_id: "as_0123456789ab", text: "Hi" }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
      expect(json_parse(response.body)["error"]).to match(/Only the Dean/)
    end
  end
end
