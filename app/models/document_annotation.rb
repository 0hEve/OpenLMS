# frozen_string_literal: true

# Feedback that AI faculty pin to a document (submission file, course file or
# student-annotation attempt). Geometry is normalized to 0..1 page space and
# also carries the quoted text and category. Learners reply
# with comment_reply rows.
class DocumentAnnotation < ApplicationRecord
  ANNOTATION_TYPES = %w[point highlight strikeout area freetext comment_reply].freeze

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
    active.where(attachment_id:, submission_id: submission_id.presence, annotation_context: annotation_context.presence)
  }

  validates :annotation_type, inclusion: { in: ANNOTATION_TYPES }
  validates :workflow_state, inclusion: { in: %w[active deleted] }
  validates :page, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
  validates :color, format: { with: /\A#[0-9A-Fa-f]{6}\z/ }, allow_blank: true
  validates :parent_id, presence: true, if: :reply?
  validates :parent_id, absence: true, unless: :reply?
  validate { errors.add(:geometry, "must be a JSON object") unless geometry.is_a?(Hash) }

  before_validation :assign_defaults

  # Faculty republish a course file by overwriting it: same name, new
  # attachment. Carry its annotations over and re-anchor quoted ones on the new
  # text; an annotation whose quote is gone keeps its old place.
  def self.move_to_replacement(old_attachments, replacement)
    ids = where(attachment_id: old_attachments, submission_id: nil).pluck(:id)
    return if ids.empty?

    where(id: ids).update_all(attachment_id: replacement.id, updated_at: Time.current)
    reanchor(replacement, active.top_level.where(id: ids))
  end

  def self.reanchor(attachment, annotations)
    document = Openlms::DocumentTextExtractor.extract(attachment)
    annotations.each do |annotation|
      quote = annotation.geometry["selectedText"]
      next if quote.blank?

      hit = Openlms::DocumentTextExtractor.locate(document, quote:, page: annotation.page) ||
            Openlms::DocumentTextExtractor.locate(document, quote:)
      next unless hit

      geometry = Openlms::DocumentTextExtractor.geometry_for(annotation.annotation_type, hit)
                                               .merge(annotation.geometry.slice("category"))
      annotation.update_columns(page: hit[:page], geometry:, updated_at: Time.current)
      annotation.replies.update_all(page: hit[:page])
    end
  rescue => e
    # Moving the annotations is what matters; positions are best effort.
    Canvas::Errors.capture_exception(:document_annotations, e, :warn)
  end

  def reply?
    annotation_type == "comment_reply"
  end

  def soft_delete!
    transaction do
      update!(workflow_state: "deleted")
      replies.update_all(workflow_state: "deleted", updated_at: Time.current)
    end
  end

  def editable_by?(actor, can_moderate: false)
    actor.present? && (user_id == actor.id || can_moderate)
  end

  def author_name(anonymize: false)
    return "Instructor" if anonymize

    user&.short_name.presence || user&.name || "User"
  end

  # Shape the in-browser viewer draws from (0-indexed page).
  def as_viewer_json(current_user: nil, can_moderate: false, anonymize_author: false)
    {
      id:,
      parent_id:,
      annotation_type:,
      page:,
      color:,
      contents: contents.to_s,
      geometry: geometry || {},
      author_name: author_name(anonymize: anonymize_author),
      can_delete: editable_by?(current_user, can_moderate:),
      created_at: created_at&.iso8601
    }
  end

  # Compact shape for agents: 1-indexed page, quote and category lifted out of
  # geometry, replies nested. Coordinates are left out; agents anchor by quote.
  def as_agent_json
    g = geometry || {}
    {
      id:,
      type: annotation_type,
      page: page + 1,
      quote: g["selectedText"],
      comment: contents.to_s,
      category: g["category"],
      author: author_name,
      created_at: created_at&.iso8601,
      replies: reply? ? nil : replies.map { |r| { id: r.id, author: r.author_name, comment: r.contents.to_s, created_at: r.created_at&.iso8601 } }
    }.compact
  end

  private

  def assign_defaults
    self.workflow_state ||= "active"
    self.page ||= 0
    self.geometry = {} if geometry.nil?
    self.root_account_id ||= attachment&.root_account_id
    return unless reply? && parent

    self.attachment_id ||= parent.attachment_id
    self.submission_id ||= parent.submission_id
    self.annotation_context ||= parent.annotation_context
    self.page = parent.page
  end
end
