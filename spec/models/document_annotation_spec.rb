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
end
