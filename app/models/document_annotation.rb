# frozen_string_literal: true

class DocumentAnnotation < ApplicationRecord
  ANNOTATION_TYPES = %w[
    point
    highlight
    freetext
    strikeout
    ink
    area
    comment_reply
  ].freeze

  WORKFLOW_STATES = %w[active deleted].freeze

  COLOR_PALETTE = %w[
    #E11D48
    #EA580C
    #FACC15
    #16A34A
    #2563EB
    #9333EA
    #111827
  ].freeze

  belongs_to :attachment
  belongs_to :submission, optional: true
  belongs_to :user
  belongs_to :root_account, class_name: "Account", optional: true
  belongs_to :parent, class_name: "DocumentAnnotation", optional: true
  has_many :replies,
           -> { active.order(:created_at, :id) },
           class_name: "DocumentAnnotation",
           foreign_key: :parent_id,
           dependent: :destroy,
           inverse_of: :parent

  scope :active, -> { where(workflow_state: "active") }
  scope :top_level, -> { where(parent_id: nil) }
  scope :for_document_scope, lambda { |attachment_id:, submission_id: nil, annotation_context: nil|
    rel = active.where(attachment_id:)
    rel = submission_id.present? ? rel.where(submission_id:) : rel.where(submission_id: nil)
    if annotation_context.present?
      rel.where(annotation_context:)
    else
      rel.where(annotation_context: [nil, ""])
    end
  }

  validates :annotation_type, inclusion: { in: ANNOTATION_TYPES }
  validates :workflow_state, inclusion: { in: WORKFLOW_STATES }
  validates :page, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
  validates :color, format: { with: /\A#[0-9A-Fa-f]{6}\z/ }, allow_blank: true
  validate :reply_requires_parent
  validate :geometry_must_be_hash

  before_validation :assign_defaults

  def soft_delete!
    transaction do
      update!(workflow_state: "deleted")
      replies.update_all(workflow_state: "deleted", updated_at: Time.current)
    end
  end

  def editable_by?(actor, can_moderate: false)
    return false unless actor

    user_id == actor.id || can_moderate
  end

  def as_viewer_json(current_user: nil, can_moderate: false, anonymize_author: false)
    {
      id:,
      attachment_id:,
      submission_id:,
      annotation_context:,
      parent_id:,
      annotation_type:,
      page:,
      color:,
      contents: contents.to_s,
      geometry: geometry || {},
      user_id:,
      author_name: anonymize_author ? "Instructor" : (user&.short_name.presence || user&.name || "User"),
      can_edit: editable_by?(current_user, can_moderate:),
      can_delete: editable_by?(current_user, can_moderate:),
      created_at: created_at&.iso8601,
      updated_at: updated_at&.iso8601
    }
  end

  private

  def assign_defaults
    self.workflow_state ||= "active"
    self.page ||= 0
    self.geometry = {} if geometry.nil?
    self.root_account_id ||= attachment&.root_account_id
    if annotation_type == "comment_reply" && parent
      self.attachment_id ||= parent.attachment_id
      self.submission_id ||= parent.submission_id
      self.annotation_context ||= parent.annotation_context
      self.page = parent.page
    end
  end

  def reply_requires_parent
    if annotation_type == "comment_reply" && parent_id.blank?
      errors.add(:parent_id, "is required for comment replies")
    elsif annotation_type != "comment_reply" && parent_id.present?
      errors.add(:parent_id, "is only allowed for comment replies")
    end
  end

  def geometry_must_be_hash
    errors.add(:geometry, "must be a JSON object") unless geometry.is_a?(Hash)
  end
end
