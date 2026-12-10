# frozen_string_literal: true

#
# Copyright (C) 2026 - present Instructure, Inc.
#
# This file is part of Canvas.
#
# Canvas is free software: you can redistribute it and/or modify it under
# the terms of the GNU Affero General Public License as published by the Free
# Software Foundation, version 3 of the License.
#
# Canvas is distributed in the hope that it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
# A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
# details.
#
# You should have received a copy of the GNU Affero General Public License along
# with this program. If not, see <http://www.gnu.org/licenses/>.

module OpenLms
  # A page the faculty designed (its root carries data-openlms-live) gets the
  # learner's state each time it is read, so a course home never goes stale:
  # - elements with data-date="YYYY-MM-DD" get is-today, is-past or is-future;
  #   data-week="YYYY-MM-DD" (a week's first day) the same for that week;
  # - links to course items the learner has finished get is-done;
  # - data-openlms="up-next" is filled with the next unfinished module items
  #   (data-count, default 3) and data-openlms="progress" with how many are done.
  # The professor styles those classes in the page's style sheet.
  class LivePage
    MARKER = "data-openlms-live"
    STATE_CLASSES = %w[is-today is-past is-future is-done].freeze
    TRACKED_TYPES = %w[Assignment Quizzes::Quiz WikiPage Attachment DiscussionTopic].freeze
    SUBMITTED_STATES = %w[submitted graded pending_review complete].freeze

    def self.render(html, course:, user:, today: nil)
      return html unless html.is_a?(String) && html.include?(MARKER) && course.is_a?(Course) && user

      new(course, user, today || (user.time_zone || Time.zone).today).render(html)
    end

    def initialize(course, user, today)
      @course = course
      @user = user
      @today = today
    end

    def render(html)
      doc = Nokogiri::HTML5.fragment(html, nil, **CanvasSanitize::SANITIZE[:parser_options])
      doc.css("[data-date]").each { |el| mark_time(el, parse_date(el["data-date"]), 0) }
      doc.css("[data-week]").each { |el| mark_time(el, parse_date(el["data-week"]), 6) }
      doc.css("a[href]").each do |a|
        key = item_key(a["href"])
        toggle(a, "is-done", key && done_keys.include?(key))
      end
      doc.css('[data-openlms="up-next"]').each { |el| fill_up_next(el) }
      doc.css('[data-openlms="progress"]').each { |el| fill_progress(el) }
      doc.to_html
    end

    private

    def parse_date(value)
      Date.iso8601(value.to_s)
    rescue Date::Error
      nil
    end

    def mark_time(el, first, extra_days)
      return unless first

      state = if @today < first then "is-future"
              elsif @today > first + extra_days then "is-past"
              else "is-today"
              end
      %w[is-today is-past is-future].each { |c| toggle(el, c, c == state) }
    end

    def toggle(el, name, on)
      classes = el["class"].to_s.split - [name]
      classes << name if on
      classes.empty? ? el.remove_attribute("class") : el["class"] = classes.join(" ")
    end

    # "Assignment:165" for a link to one of this course's items, else nil.
    def item_key(href)
      path = URI.parse(href.to_s).path.to_s
      match = %r{\A/courses/#{@course.id}/(modules/items|assignments|quizzes|pages|files|discussion_topics)/([^/?#]+)}.match(path)
      return unless match

      id = match[2]
      case match[1]
      when "modules/items" then tag_keys[id.to_i]
      when "assignments" then "Assignment:#{id.to_i}"
      when "quizzes" then "Quizzes::Quiz:#{id.to_i}"
      when "files" then "Attachment:#{id.to_i}"
      when "discussion_topics" then "DiscussionTopic:#{id.to_i}"
      when "pages" then page_keys[URI.decode_www_form_component(id)]
      end
    rescue URI::InvalidURIError
      nil
    end

    def tags
      @tags ||= @course.context_module_tags.not_deleted.where(workflow_state: "active", content_type: TRACKED_TYPES)
                       .joins(:context_module).where(context_modules: { workflow_state: "active" })
                       .reorder("context_modules.position, context_modules.id, content_tags.position, content_tags.id").to_a
    end

    def tag_keys
      @tag_keys ||= tags.to_h { |t| [t.id, "#{t.content_type}:#{t.content_id}"] }
    end

    def page_keys
      @page_keys ||= @course.wiki_pages.not_deleted.pluck(:url, :id).to_h { |url, id| [url, "WikiPage:#{id}"] }
    end

    # Every item the learner has finished: a submission, a finished quiz, a met
    # module requirement, or a view of a page, file or discussion.
    def done_keys
      @done_keys ||= begin
        keys = Set.new
        assignment_ids = @user.submissions.where(workflow_state: SUBMITTED_STATES).where.not(submission_type: nil)
                              .joins(:assignment).where(assignments: { context_id: @course.id, context_type: "Course" })
                              .pluck(:assignment_id)
        keys.merge(assignment_ids.map { |id| "Assignment:#{id}" })
        keys.merge(@course.quizzes.where(assignment_id: assignment_ids).pluck(:id).map { |id| "Quizzes::Quiz:#{id}" })
        keys.merge(Quizzes::QuizSubmission.where(user: @user, quiz_id: @course.quizzes.select(:id), workflow_state: "complete")
                                          .pluck(:quiz_id).map { |id| "Quizzes::Quiz:#{id}" })
        met = ContextModuleProgression.where(user: @user, context_module_id: @course.context_modules.select(:id))
                                      .flat_map { |p| Array(p.requirements_met).pluck(:id) }
        keys.merge(met.filter_map { |id| tag_keys[id] })
        viewed = AssetUserAccess.where(user: @user, context: @course).pluck(:asset_code)
        keys.merge(viewed.filter_map { |code| viewed_key(code) })
        keys
      end
    end

    VIEWED = { "wiki_page" => "WikiPage", "attachment" => "Attachment", "discussion_topic" => "DiscussionTopic" }.freeze

    def viewed_key(code)
      type, id = /\A(wiki_page|attachment|discussion_topic)_(\d+)\z/.match(code.to_s)&.captures
      type && "#{VIEWED[type]}:#{id}"
    end

    def remaining_tags
      tags.reject { |t| done_keys.include?(tag_keys[t.id]) }
    end

    def fill_up_next(el)
      count = el["data-count"].to_i.clamp(1, 10)
      count = 3 if el["data-count"].blank?
      next_tags = remaining_tags.first(count)
      el.inner_html = if next_tags.empty?
                        %(<p class="up-next-empty">#{ERB::Util.h(el["data-empty"].presence || "All caught up.")}</p>)
                      else
                        items = next_tags.map do |t|
                          %(<li><a href="/courses/#{@course.id}/modules/items/#{t.id}">#{ERB::Util.h(t.title)}</a></li>)
                        end
                        %(<ul class="up-next">#{items.join}</ul>)
                      end
    end

    def fill_progress(el)
      total = tags.size
      done = total - remaining_tags.size
      percent = total.zero? ? 0 : (100 * done / total)
      el.inner_html = %(<span class="progress-text">#{done} of #{total} done</span>) +
                      %(<span class="progress-bar"><span class="progress-fill" style="width:#{percent}%"></span></span>)
    end
  end
end
