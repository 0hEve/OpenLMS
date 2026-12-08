# frozen_string_literal: true

class CreateDocumentAnnotations < ActiveRecord::Migration[8.0]
  tag :predeploy

  def change
    create_table :document_annotations do |t|
      t.references :attachment, null: false, foreign_key: true
      t.references :submission, foreign_key: true
      t.references :user, null: false, foreign_key: true
      t.references :root_account, foreign_key: { to_table: :accounts }, index: false
      t.references :parent, foreign_key: { to_table: :document_annotations, on_delete: :cascade }
      t.string :annotation_context
      t.string :annotation_type, null: false, limit: 32
      t.integer :page, null: false, default: 0
      t.string :color, limit: 32
      t.text :contents
      t.jsonb :geometry, null: false, default: {}
      t.string :workflow_state, null: false, default: "active", limit: 32
      t.timestamps

      t.index %i[attachment_id submission_id annotation_context],
              name: "index_doc_annotations_on_attachment_submission_context"
      t.index %i[attachment_id workflow_state page],
              name: "index_doc_annotations_on_attachment_state_page"
    end
  end
end
