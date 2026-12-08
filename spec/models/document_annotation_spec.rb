# frozen_string_literal: true

require "spec_helper"

describe DocumentAnnotation do
  before(:once) do
    course_with_teacher(active_all: true)
    student_in_course(active_all: true)
    @attachment = attachment_model(context: @course, filename: "notes.pdf", content_type: "application/pdf")
  end

  it "validates annotation types and creates a point annotation" do
    ann = DocumentAnnotation.create!(
      attachment: @attachment,
      user: @student,
      annotation_type: "point",
      page: 0,
      color: "#E11D48",
      contents: "Key theorem here",
      geometry: { "x" => 0.25, "y" => 0.4 }
    )
    expect(ann).to be_persisted
    expect(ann.workflow_state).to eq("active")
    expect(ann.root_account_id).to eq(@attachment.root_account_id)
  end

  it "rejects invalid annotation types and malformed colors" do
    ann = DocumentAnnotation.new(
      attachment: @attachment,
      user: @student,
      annotation_type: "invalid_type",
      color: "not-a-color"
    )
    expect(ann).not_to be_valid
    expect(ann.errors[:annotation_type]).to be_present
    expect(ann.errors[:color]).to be_present
  end

  it "supports threaded comment replies and cascades soft_delete!" do
    parent = DocumentAnnotation.create!(
      attachment: @attachment,
      user: @teacher,
      annotation_type: "highlight",
      page: 1,
      color: "#FACC15",
      contents: "Double check this derivation",
      geometry: { "rects" => [{ "x" => 0.1, "y" => 0.2, "width" => 0.5, "height" => 0.03 }] }
    )

    reply = DocumentAnnotation.create!(
      parent:,
      user: @student,
      annotation_type: "comment_reply",
      contents: "Fixed in the second line!"
    )

    expect(reply.attachment_id).to eq(@attachment.id)
    expect(reply.page).to eq(1)
    expect(parent.replies).to eq([reply])

    parent.soft_delete!
    expect(parent.reload.workflow_state).to eq("deleted")
    expect(reply.reload.workflow_state).to eq("deleted")
  end

  it "enforces author ownership unless can_moderate is true" do
    ann = DocumentAnnotation.create!(
      attachment: @attachment,
      user: @student,
      annotation_type: "area",
      page: 0,
      geometry: { "x" => 0.1, "y" => 0.1, "width" => 0.2, "height" => 0.2 }
    )
    expect(ann.editable_by?(@student)).to be true
    expect(ann.editable_by?(@teacher)).to be false
    expect(ann.editable_by?(@teacher, can_moderate: true)).to be true
  end

  it "scopes annotations cleanly by attachment, submission, and annotation_context" do
    a1 = DocumentAnnotation.create!(attachment: @attachment, user: @student, annotation_type: "point", page: 0)
    a2 = DocumentAnnotation.create!(attachment: @attachment, user: @student, annotation_type: "point", page: 0, annotation_context: "ctx-1")

    expect(DocumentAnnotation.for_document_scope(attachment_id: @attachment.id)).to eq([a1])
    expect(DocumentAnnotation.for_document_scope(attachment_id: @attachment.id, annotation_context: "ctx-1")).to eq([a2])
  end

  it "serializes compactly for agents with 1-based pages and nested replies" do
    parent = DocumentAnnotation.create!(attachment: @attachment,
                                        user: @teacher,
                                        annotation_type: "highlight",
                                        page: 2,
                                        contents: "Nice",
                                        geometry: { "selectedText" => "Theorem 1", "category" => "praise", "rects" => [] })
    DocumentAnnotation.create!(parent:, user: @student, annotation_type: "comment_reply", contents: "Thanks")

    json = parent.reload.as_agent_json
    expect(json).to include(type: "highlight", page: 3, quote: "Theorem 1", comment: "Nice", category: "praise")
    expect(json).not_to have_key(:geometry)
    expect(json[:replies].pluck(:comment)).to eq(["Thanks"])
  end

  describe ".move_to_replacement" do
    def text_file(name, text)
      attachment_model(context: @course,
                       display_name: name,
                       uploaded_data: stub_file_data(name, text, "text/plain"))
    end

    it "keeps a republished course file's annotations and re-anchors their quotes" do
      old = text_file("ps1.txt", "Problem 1\nSolve x^2 = 4\n")
      kept = DocumentAnnotation.create!(attachment: old,
                                        user: @teacher,
                                        annotation_type: "highlight",
                                        page: 3,
                                        contents: "Show both roots",
                                        geometry: { "selectedText" => "Solve x^2 = 4", "category" => "issue" })
      reply = DocumentAnnotation.create!(parent: kept, user: @student, annotation_type: "comment_reply", contents: "Why?")
      gone = DocumentAnnotation.create!(attachment: old,
                                        user: @teacher,
                                        annotation_type: "point",
                                        page: 1,
                                        geometry: { "selectedText" => "A line that was cut" })

      replacement = text_file("ps1.txt", "Problem 1 (revised)\nSolve x^2 = 4 for real x\n")
      replacement.handle_duplicates(:overwrite)

      expect(old.reload.file_state).to eq "deleted"
      expect([kept, reply, gone].map { |a| a.reload.attachment_id }).to all(eq(replacement.id))
      expect(kept.page).to eq 0
      expect(kept.geometry).to eq("selectedText" => "Solve x^2 = 4", "category" => "issue")
      expect(reply.page).to eq 0
      expect(gone.page).to eq 1
    end

    it "leaves annotations on submission copies alone" do
      old = text_file("essay.txt", "My essay\n")
      submission = @course.assignments.create!(title: "Essay").find_or_create_submission(@student)
      on_submission = DocumentAnnotation.create!(attachment: old, submission:, user: @teacher, annotation_type: "point", page: 0)

      DocumentAnnotation.move_to_replacement([old], text_file("essay-2.txt", "My essay\n"))

      expect(on_submission.reload.attachment_id).to eq old.id
    end
  end
end
