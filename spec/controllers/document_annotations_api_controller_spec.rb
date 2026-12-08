# frozen_string_literal: true

require "spec_helper"

describe DocumentAnnotationsApiController do
  before(:once) do
    course_with_teacher(active_all: true)
    student_in_course(active_all: true)
  end

  before do
    user_session(@teacher)
    @text_file = attachment_model(
      context: @course,
      display_name: "solution.txt",
      uploaded_data: stub_file_data(
        "solution.txt",
        "Problem 1: Merge Sort\nThe recurrence is T(n) = 2T(n/2) + O(n).\nBy Master Theorem Case 2, T(n) = Theta(n log n).\n",
        "text/plain"
      )
    )
  end

  def create_annotations(file, annotations, **extra)
    post :create, params: { file_id: file.id, annotations: }.merge(extra), as: :json
  end

  it "returns numbered text, existing annotations and a viewer url" do
    get :index, params: { file_id: @text_file.id, include_text: true }, as: :json

    body = response.parsed_body
    expect(response).to be_successful
    expect(body["pages"]).to eq([{ "page" => 1, "text" => "1: Problem 1: Merge Sort\n2: The recurrence is T(n) = 2T(n/2) + O(n).\n3: By Master Theorem Case 2, T(n) = Theta(n log n)." }])
    expect(body["annotations"]).to eq([])
    expect(body["viewer_url"]).to include("/openlms_docviewer/sessions/")
  end

  it "creates a batch of quote- and line-anchored annotations with category colors" do
    create_annotations(@text_file, [
                         { type: "highlight", quote: "t(n)=2T(n/2) + O(n)", category: "praise", comment: "Exact recurrence" },
                         { type: "point", page: 1, line: 3, category: "question", comment: "Why case 2?" }
                       ])

    expect(response).to have_http_status(:created)
    created = response.parsed_body["created"]
    expect(created.pluck("quote")).to eq(["t(n)=2T(n/2) + O(n)", "By Master Theorem Case 2, T(n) = Theta(n log n)."])
    expect(created.first).to include("page" => 1, "category" => "praise", "author" => @teacher.short_name)
    expect(DocumentAnnotation.where(id: created.pluck("id")).order(:id).pluck(:color)).to eq(["#0B874B", "#CF4A00"])
  end

  it "saves nothing and suggests the closest lines when a quote is not found" do
    create_annotations(@text_file, [
                         { quote: "Merge Sort", comment: "ok" },
                         { quote: "Master theorem case three", comment: "wrong case" }
                       ])

    expect(response).to have_http_status(:unprocessable_content)
    error = response.parsed_body["details"].sole
    expect(error["index"]).to eq(1)
    expect(error["suggestions"].first).to include("page" => 1, "line" => 3)
    expect(response.parsed_body["error"]).to start_with("Nothing was saved.")
    expect(DocumentAnnotation.where(attachment: @text_file)).to be_empty
  end

  it "replaces the caller's previous annotations and threads replies" do
    create_annotations(@text_file, [{ quote: "Merge Sort", comment: "first pass" }])
    first_id = response.parsed_body["created"].sole["id"]

    create_annotations(@text_file, [{ quote: "Merge Sort", comment: "second pass" }], replace_mine: true)
    second_id = response.parsed_body["created"].sole["id"]
    create_annotations(@text_file, [{ reply_to: second_id, comment: "Follow-up" }])

    get :index, params: { file_id: @text_file.id }, as: :json
    annotations = response.parsed_body["annotations"]
    expect(annotations.pluck("id")).to eq([second_id])
    expect(annotations.sole["replies"].pluck("comment")).to eq(["Follow-up"])
    expect(DocumentAnnotation.find(first_id).workflow_state).to eq("deleted")
  end

  it "updates, re-anchors and deletes an annotation" do
    create_annotations(@text_file, [{ quote: "Merge Sort", comment: "old" }])
    id = response.parsed_body["created"].sole["id"]

    put :update, params: { file_id: @text_file.id, id:, comment: "new", category: "issue", quote: "Theta(n log n)" }, as: :json
    expect(response.parsed_body).to include("comment" => "new", "category" => "issue", "quote" => "Theta(n log n)")
    expect(DocumentAnnotation.find(id).color).to eq("#E0061F")

    delete :destroy, params: { file_id: @text_file.id, id: }, as: :json
    expect(DocumentAnnotation.active.where(attachment: @text_file)).to be_empty
  end

  it "anchors quotes to word boxes in a PDF" do
    skip "pdftotext (poppler) is not installed" unless Openlms::DocumentTextExtractor::PDFTOTEXT.any? { |p| File.executable?(p) }

    pdf = attachment_model(context: @course, uploaded_data: fixture_file_upload("example.pdf", "application/pdf"))
    create_annotations(pdf, [{ type: "highlight", quote: "ENTCS Macro Home Page", comment: "see" }])

    expect(response).to have_http_status(:created)
    rects = DocumentAnnotation.last.geometry["rects"]
    expect(rects).to be_present
    expect(rects.first.values_at("x", "y", "width", "height")).to all(be_between(0, 1))
  end

  it "keeps markup with the faculty: learners can read but not write course-file annotations" do
    create_annotations(@text_file, [{ quote: "T(n) = 2T(n/2) + O(n)", comment: "Recurrence" }])
    user_session(@student)

    get :index, params: { file_id: @text_file.id }, as: :json
    expect(response.parsed_body["annotations"].size).to eq 1
    create_annotations(@text_file, [{ quote: "Merge Sort", comment: "Self-graded" }])
    expect(response).to have_http_status(:forbidden)
    expect(DocumentAnnotation.where(attachment: @text_file).count).to eq 1
  end

  it "lets students read but not change feedback on a submitted student-annotation attempt" do
    pdf = attachment_model(context: @course, filename: "reading.pdf", content_type: "application/pdf")
    assignment = @course.assignments.create!(title: "Annotate", submission_types: "student_annotation", annotatable_attachment: pdf)
    submission = assignment.submission_for_student(@student)
    context = submission.canvadocs_annotation_contexts.create!(attachment: pdf, submission_attempt: 1)
    note = DocumentAnnotation.create!(attachment: pdf,
                                      submission:,
                                      annotation_context: context.launch_id,
                                      user: @student,
                                      annotation_type: "point",
                                      geometry: { "x" => 0.5, "y" => 0.5 })
    scope = { file_id: pdf.id, submission_id: submission.id, annotation_context: context.launch_id }

    user_session(@student)
    get :index, params: scope, as: :json
    expect(response.parsed_body["annotations"].pluck("id")).to eq([note.id])

    post :create, params: scope.merge(annotations: [{ type: "point", page: 1, geometry: { x: 0.1, y: 0.1 } }]), as: :json
    expect(response).to have_http_status(:forbidden)
    put :update, params: { file_id: pdf.id, id: note.id, comment: "Tampered" }, as: :json
    expect(response).to have_http_status(:forbidden)

    user_session(@teacher)
    post :create, params: scope.merge(annotations: [{ type: "point", page: 1, geometry: { x: 0.1, y: 0.1 }, comment: "Feedback" }]), as: :json
    expect(response).to have_http_status(:created)
  end
end
