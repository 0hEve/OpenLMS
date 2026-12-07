# frozen_string_literal: true

require "nokogiri"
require "open3"
require "tempfile"

module Openlms
  # Extracts structured per-page text and normalized (0..1) word/line bounding
  # boxes from local attachments so AI agents can read documents and anchor
  # annotations semantically by quoted text instead of guessing coordinates.
  module DocumentTextExtractor
    PDFTOTEXT_CANDIDATES = %w[
      /opt/homebrew/bin/pdftotext
      /usr/local/bin/pdftotext
      /usr/bin/pdftotext
    ].freeze

    CATEGORY_COLORS = {
      "praise" => "#16A34A",
      "rubric" => "#2563EB",
      "suggestion" => "#9333EA",
      "issue" => "#E11D48",
      "question" => "#EA580C"
    }.freeze

    class << self
      def pdftotext_path
        @pdftotext_path ||= PDFTOTEXT_CANDIDATES.find { |p| File.executable?(p) }
      end

      def extract(attachment)
        renderer = Openlms::Docviewer.renderer_for(attachment.content_type)
        pages = case renderer
                when :pdf
                  extract_pdf_pages(attachment)
                when :office_html
                  extract_office_pages(attachment)
                when :text
                  extract_text_pages(attachment)
                when :image
                  [{ page: 0, width: 1000.0, height: 1000.0, text: "", lines: [] }]
                else
                  []
                end

        {
          attachment_id: attachment.id,
          display_name: attachment.display_name,
          content_type: attachment.content_type,
          renderer: renderer.to_s,
          page_count: pages.length,
          pages:
        }
      end

      # Compact serialization for LLM context windows (omits per-word boxes unless requested).
      def compact_map(doc_map, include_words: false)
        doc_map.merge(
          pages: doc_map[:pages].map do |p|
            {
              page: p[:page],
              page_number: p[:page] + 1,
              width: p[:width],
              height: p[:height],
              text: p[:text],
              lines: p[:lines].map do |l|
                entry = { index: l[:index], text: l[:text], bbox: l[:bbox] }
                entry[:words] = l[:words] if include_words
                entry
              end
            }
          end
        )
      end

      # Resolves a semantic quote/target_text to canonical normalized (0..1)
      # geometry for any annotation_type.
      def resolve_anchor(doc_map, quote:, annotation_type:, page: nil, occurrence: 1)
        needle = normalize_text(quote)
        return nil if needle.blank?

        target_occurrence = [occurrence.to_i, 1].max
        candidate_pages = if page.nil?
                            doc_map[:pages]
                          else
                            doc_map[:pages].select { |p| p[:page] == page.to_i }
                          end

        matches = []
        candidate_pages.each do |page_data|
          matches.concat(find_word_matches(page_data, needle))
        end

        # Fallback: substring match across line text (handles punctuation/hyphen variance)
        if matches.empty?
          candidate_pages.each do |page_data|
            matches.concat(find_line_matches(page_data, needle))
          end
        end

        hit = matches[target_occurrence - 1] || matches.first
        return nil unless hit

        {
          page: hit[:page],
          matched_text: hit[:matched_text],
          geometry: build_geometry(annotation_type, hit[:rects], hit[:matched_text])
        }
      end

      def default_color_for(annotation_type:, category: nil)
        return CATEGORY_COLORS[category.to_s.downcase] if category.present? && CATEGORY_COLORS.key?(category.to_s.downcase)

        case annotation_type.to_s
        when "highlight" then "#FACC15"
        when "freetext" then "#2563EB"
        when "area" then "#16A34A"
        else "#E11D48"
        end
      end

      private

      def extract_pdf_pages(attachment)
        bin = pdftotext_path
        return [] unless bin

        Tempfile.create(["openlms-extract", ".pdf"]) do |infile|
          infile.binmode
          attachment.open { |chunk| infile.write(chunk) }
          infile.flush

          stdout, _stderr, status = Open3.capture3(bin, "-bbox-layout", infile.path, "-")
          return [] unless status.success? && stdout.present?

          parse_pdftotext_bbox(stdout)
        end
      rescue StandardError => e
        Rails.logger.warn("[openlms_docviewer] PDF text extraction failed for attachment #{attachment.id}: #{e.message}")
        []
      end

      def parse_pdftotext_bbox(xml_str)
        doc = Nokogiri::HTML(xml_str)
        doc.css("page").each_with_index.map do |page_node, page_idx|
          page_w = page_node["width"].to_f
          page_h = page_node["height"].to_f
          page_w = 612.0 if page_w <= 0
          page_h = 792.0 if page_h <= 0

          lines = []
          line_nodes = page_node.css("line")
          if line_nodes.any?
            line_nodes.each_with_index do |line_node, idx|
              words = extract_words(line_node.css("word"), page_w, page_h)
              next if words.empty?

              lines << build_line(idx, words)
            end
          else
            words = extract_words(page_node.css("word"), page_w, page_h)
            words.group_by { |w| (w[:y] * 100).round }.values.each_with_index do |row_words, idx|
              lines << build_line(idx, row_words.sort_by { |w| w[:x] })
            end
          end

          {
            page: page_idx,
            width: page_w,
            height: page_h,
            text: lines.map { |l| l[:text] }.join("\n"),
            lines:
          }
        end
      end

      def extract_words(word_nodes, page_w, page_h)
        word_nodes.filter_map do |w|
          txt = w.text.to_s.strip
          next if txt.empty?

          xmin = clamp01(w["xmin"].to_f / page_w)
          ymin = clamp01(w["ymin"].to_f / page_h)
          xmax = clamp01(w["xmax"].to_f / page_w)
          ymax = clamp01(w["ymax"].to_f / page_h)
          {
            text: txt,
            x: xmin.round(5),
            y: ymin.round(5),
            width: [xmax - xmin, 0.002].max.round(5),
            height: [ymax - ymin, 0.002].max.round(5)
          }
        end
      end

      def build_line(idx, words)
        min_x = words.map { |w| w[:x] }.min
        min_y = words.map { |w| w[:y] }.min
        max_x = words.map { |w| w[:x] + w[:width] }.max
        max_y = words.map { |w| w[:y] + w[:height] }.max
        {
          index: idx,
          text: words.map { |w| w[:text] }.join(" "),
          bbox: {
            x: min_x.round(5),
            y: min_y.round(5),
            width: (max_x - min_x).round(5),
            height: (max_y - min_y).round(5)
          },
          words:
        }
      end

      def extract_text_pages(attachment)
        raw = +""
        attachment.open { |chunk| raw << chunk }
        raw = raw.force_encoding("UTF-8").encode("UTF-8", invalid: :replace, undef: :replace)
        build_synthetic_text_page(raw)
      rescue StandardError
        []
      end

      def extract_office_pages(attachment)
        return [] unless Openlms::Docviewer.textutil_available?

        ext = File.extname(attachment.filename.to_s).presence || ".docx"
        Tempfile.create(["openlms-extract-in", ext]) do |infile|
          infile.binmode
          attachment.open { |chunk| infile.write(chunk) }
          infile.flush

          stdout, _stderr, status = Open3.capture3("/usr/bin/textutil", "-convert", "txt", "-stdout", infile.path)
          return [] unless status.success?

          build_synthetic_text_page(stdout.force_encoding("UTF-8").encode("UTF-8", invalid: :replace, undef: :replace))
        end
      rescue StandardError
        []
      end

      def build_synthetic_text_page(raw_text)
        raw_lines = raw_text.lines.map(&:rstrip)
        total = [raw_lines.length, 40].max
        line_h = (0.90 / total).round(5)

        lines = raw_lines.each_with_index.filter_map do |text, idx|
          next if text.strip.empty?

          y = (0.04 + idx * line_h).round(5)
          words = text.split(/\s+/).each_with_index.map do |w, wi|
            {
              text: w,
              x: clamp01(0.06 + wi * 0.05).round(5),
              y:,
              width: 0.045,
              height: [line_h * 0.85, 0.014].min.round(5)
            }
          end
          {
            index: idx,
            text: text.strip,
            bbox: { x: 0.06, y:, width: 0.88, height: [line_h * 0.9, 0.018].min.round(5) },
            words:
          }
        end

        [{ page: 0, width: 816.0, height: 960.0, text: raw_text, lines: }]
      end

      def find_word_matches(page_data, needle)
        flat_words = []
        page_data[:lines].each do |line|
          line[:words].each do |w|
            flat_words << w.merge(line_index: line[:index])
          end
        end
        return [] if flat_words.empty?

        # Build a normalized string with character offset -> word index mapping
        norm_chars = +""
        char_to_word = []
        flat_words.each_with_index do |w, idx|
          token = normalize_text(w[:text])
          next if token.empty?

          unless norm_chars.empty?
            norm_chars << " "
            char_to_word << idx
          end
          token.each_char do |ch|
            norm_chars << ch
            char_to_word << idx
          end
        end

        matches = []
        search_from = 0
        while (pos = norm_chars.index(needle, search_from))
          end_pos = pos + needle.length - 1
          start_word_idx = char_to_word[pos]
          end_word_idx = char_to_word[end_pos]
          if start_word_idx && end_word_idx && start_word_idx <= end_word_idx
            matched_words = flat_words[start_word_idx..end_word_idx]
            rects = merge_words_to_line_rects(matched_words)
            matches << {
              page: page_data[:page],
              rects:,
              matched_text: matched_words.map { |w| w[:text] }.join(" ")
            }
          end
          search_from = pos + 1
        end
        matches
      end

      def find_line_matches(page_data, needle)
        matches = []
        page_data[:lines].each do |line|
          norm_line = normalize_text(line[:text])
          next unless norm_line.include?(needle)

          matches << {
            page: page_data[:page],
            rects: [line[:bbox]],
            matched_text: line[:text]
          }
        end
        matches
      end

      def merge_words_to_line_rects(words)
        words.group_by { |w| w[:line_index] }.values.map do |row|
          min_x = row.map { |w| w[:x] }.min
          min_y = row.map { |w| w[:y] }.min
          max_x = row.map { |w| w[:x] + w[:width] }.max
          max_y = row.map { |w| w[:y] + w[:height] }.max
          {
            "x" => min_x.round(5),
            "y" => min_y.round(5),
            "width" => (max_x - min_x).round(5),
            "height" => (max_y - min_y).round(5)
          }
        end
      end

      def build_geometry(annotation_type, rects, matched_text)
        str_rects = rects.map { |r| r.transform_keys(&:to_s) }
        min_x = str_rects.map { |r| r["x"].to_f }.min || 0.1
        min_y = str_rects.map { |r| r["y"].to_f }.min || 0.1
        max_x = str_rects.map { |r| r["x"].to_f + r["width"].to_f }.max || 0.5
        max_y = str_rects.map { |r| r["y"].to_f + r["height"].to_f }.max || 0.14

        case annotation_type.to_s
        when "highlight", "strikeout"
          { "rects" => str_rects, "selectedText" => matched_text }
        when "point"
          # Place pin cleanly at the right edge of the first matched line (or slightly inset)
          first = str_rects.first || { "x" => min_x, "y" => min_y, "width" => 0.1, "height" => 0.02 }
          {
            "x" => clamp01(first["x"].to_f + first["width"].to_f + 0.012).round(5),
            "y" => clamp01(first["y"].to_f + first["height"].to_f / 2.0).round(5),
            "selectedText" => matched_text
          }
        when "area"
          pad_x = 0.01
          pad_y = 0.008
          x = clamp01(min_x - pad_x)
          y = clamp01(min_y - pad_y)
          {
            "x" => x.round(5),
            "y" => y.round(5),
            "width" => clamp01(max_x + pad_x - x).round(5),
            "height" => clamp01(max_y + pad_y - y).round(5),
            "selectedText" => matched_text
          }
        when "freetext"
          {
            "x" => clamp01(min_x).round(5),
            "y" => clamp01([min_y - 0.035, 0.02].max).round(5),
            "selectedText" => matched_text
          }
        else
          { "rects" => str_rects, "selectedText" => matched_text }
        end
      end

      def normalize_text(str)
        str.to_s.downcase.gsub(/\s+/, " ").strip
      end

      def clamp01(val)
        [[val.to_f, 0.0].max, 1.0].min
      end
    end
  end
end
