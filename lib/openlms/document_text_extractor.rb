# frozen_string_literal: true

require "nokogiri"
require "open3"
require "tempfile"

module Openlms
  # Reads a document's text so AI faculty can anchor annotations by quoting it.
  #
  # PDFs come from Poppler's `pdftotext -bbox-layout`, which gives every word a
  # box we normalize to 0..1 page space. Text and Office files have no fixed
  # layout, so they only carry text; the viewer finds the quote in the rendered
  # page itself. Pages and lines are 0-indexed here; the agent API adds 1.
  module DocumentTextExtractor
    PDFTOTEXT = %w[/opt/homebrew/bin/pdftotext /usr/local/bin/pdftotext /usr/bin/pdftotext].freeze
    CACHE_VERSION = "v2"

    # Canvas InstUI palette, so feedback reads like the rest of Canvas.
    CATEGORY_COLORS = {
      "praise" => "#0B874B",
      "issue" => "#E0061F",
      "suggestion" => "#0374B5",
      "question" => "#CF4A00",
      "rubric" => "#6B3FA0"
    }.freeze
    TYPE_COLORS = {
      "highlight" => "#FFC50D",
      "strikeout" => "#E0061F",
      "area" => "#0374B5",
      "point" => "#0374B5",
      "freetext" => "#2D3B45"
    }.freeze

    class << self
      def extract(attachment)
        key = ["openlms_docmap", CACHE_VERSION, attachment.id, attachment.md5.presence || attachment.updated_at.to_i]
        Rails.cache.fetch(key, expires_in: 1.week) do
          renderer = Openlms::Docviewer.renderer_for(attachment.content_type)
          pages = case renderer
                  when :pdf then pdf_pages(attachment)
                  when :text then text_pages(read(attachment))
                  when :office_html then text_pages(office_text(attachment))
                  else []
                  end
          { renderer: renderer.to_s, positioned: renderer == :pdf, pages: }
        end
      end

      # Numbered text, one entry per page, for an agent's context window.
      def numbered_pages(doc)
        doc[:pages].map do |p|
          { page: p[:page] + 1, text: p[:lines].map.with_index(1) { |l, i| "#{i}: #{l[:text]}" }.join("\n") }
        end
      end

      # Finds a quote (or a 1-based line) and returns { page:, rects:, text: }.
      def locate(doc, quote: nil, page: nil, line: nil, occurrence: 1)
        pages = page.nil? ? doc[:pages] : doc[:pages].select { |p| p[:page] == page }

        if line
          l = pages.first&.dig(:lines, line - 1)
          return l && { page: pages.first[:page], rects: [l[:bbox]].compact, text: l[:text] }
        end

        needle = squash(quote)
        return nil if needle.empty?

        hits = pages.flat_map { |p| find_in_page(p, needle, quote.to_s.squish) }
        hits[[occurrence.to_i, 1].max - 1]
      end

      # The lines that share the most words with a quote that was not found.
      def suggestions(doc, quote, limit: 3)
        wanted = words(quote)
        return [] if wanted.empty?

        scored = doc[:pages].flat_map do |p|
          p[:lines].each_with_index.map do |l, i|
            { score: (words(l[:text]) & wanted).size, page: p[:page] + 1, line: i + 1, text: l[:text] }
          end
        end
        scored.select { |s| s[:score].positive? }.max_by(limit) { |s| s[:score] }.map { |s| s.except(:score) }
      end

      # Turns a located match into the geometry the viewer draws.
      def geometry_for(type, hit)
        rects = hit[:rects]
        geometry = { "selectedText" => hit[:text] }
        return geometry if rects.empty? # text/Office: the viewer anchors by selectedText

        x0 = rects.pluck("x").min
        y0 = rects.pluck("y").min
        x1 = rects.map { |r| r["x"] + r["width"] }.max
        y1 = rects.map { |r| r["y"] + r["height"] }.max
        case type
        when "highlight", "strikeout"
          geometry.merge("rects" => rects)
        when "area"
          geometry.merge("x" => clamp(x0 - 0.01),
                         "y" => clamp(y0 - 0.008),
                         "width" => clamp(x1 - x0 + 0.02),
                         "height" => clamp(y1 - y0 + 0.016))
        when "freetext"
          geometry.merge("x" => clamp(x0), "y" => clamp(y0 - 0.035))
        else # point: just right of the first matched line
          first = rects.first
          geometry.merge("x" => clamp(first["x"] + first["width"] + 0.012), "y" => clamp(first["y"] + (first["height"] / 2)))
        end
      end

      def default_color(type, category)
        CATEGORY_COLORS[category.to_s] || TYPE_COLORS[type.to_s]
      end

      private

      def read(attachment)
        buffer = +""
        attachment.open { |chunk| buffer << chunk }
        buffer.force_encoding("UTF-8").scrub
      end

      def with_tempfile(attachment, ext)
        Tempfile.create(["openlms-doc", ext]) do |file|
          file.binmode
          attachment.open { |chunk| file.write(chunk) }
          file.flush
          yield file.path
        end
      end

      def pdf_pages(attachment)
        bin = PDFTOTEXT.find { |p| File.executable?(p) }
        return [] unless bin

        xml = with_tempfile(attachment, ".pdf") do |path|
          out, _err, status = Open3.capture3(bin, "-bbox-layout", path, "-")
          status.success? ? out : ""
        end
        Nokogiri::HTML(xml).css("page").each_with_index.map do |page, index|
          w = page["width"].to_f.nonzero? || 612.0
          h = page["height"].to_f.nonzero? || 792.0
          lines = page.css("line").filter_map do |line|
            boxes = line.css("word").filter_map { |word| word_box(word, w, h) }
            next if boxes.empty?

            { text: boxes.pluck(:text).join(" "), bbox: bounding_rect(boxes), words: boxes }
          end
          { page: index, lines: }
        end
      rescue => e
        Rails.logger.warn("[openlms_docviewer] pdftotext failed for attachment #{attachment.id}: #{e.message}")
        []
      end

      def office_text(attachment)
        return "" unless Openlms::Docviewer.textutil_available?

        ext = File.extname(attachment.filename.to_s).presence || ".docx"
        with_tempfile(attachment, ext) do |path|
          out, _err, status = Open3.capture3("/usr/bin/textutil", "-convert", "txt", "-stdout", path)
          status.success? ? out.force_encoding("UTF-8").scrub : ""
        end
      end

      def text_pages(text)
        lines = text.to_s.lines.map(&:strip).reject(&:empty?).map { |t| { text: t, bbox: nil, words: [] } }
        [{ page: 0, lines: }]
      end

      def word_box(node, page_w, page_h)
        text = node.text.strip
        return if text.empty?

        x0 = clamp(node["xmin"].to_f / page_w)
        y0 = clamp(node["ymin"].to_f / page_h)
        { :text => text,
          "x" => x0,
          "y" => y0,
          "width" => clamp(node["xmax"].to_f / page_w) - x0,
          "height" => clamp(node["ymax"].to_f / page_h) - y0 }
      end

      def bounding_rect(boxes)
        x0 = boxes.pluck("x").min
        y0 = boxes.pluck("y").min
        { "x" => x0,
          "y" => y0,
          "width" => (boxes.map { |b| b["x"] + b["width"] }.max - x0).round(5),
          "height" => (boxes.map { |b| b["y"] + b["height"] }.max - y0).round(5) }
      end

      # Matches ignoring case, whitespace, ligatures and curly quotes/dashes,
      # mapping each squashed character back to the word it came from.
      def find_in_page(page, needle, quote)
        haystack = +""
        owners = [] # [line_index, word_index] for each haystack char
        add = lambda do |text, owner|
          chars = squash(text)
          haystack << chars
          owners.concat(Array.new(chars.length, owner))
        end
        page[:lines].each_with_index do |line, li|
          if line[:words].empty?
            add.call(line[:text], [li, nil])
          else
            line[:words].each_with_index { |word, wi| add.call(word[:text], [li, wi]) }
          end
        end

        hits = []
        from = 0
        while (pos = haystack.index(needle, from))
          span = owners[pos, needle.length]
          hits << build_hit(page, span, quote)
          from = pos + 1
        end
        hits
      end

      # PDFs report the matched words; text files (no word boxes) keep the quote
      # itself so the viewer can find it in the rendered page.
      def build_hit(page, span, quote)
        by_line = span.uniq.group_by(&:first)
        text = by_line.map do |li, refs|
          wis = refs.filter_map(&:last)
          wis.empty? ? quote : page[:lines][li][:words][wis.min..wis.max].pluck(:text).join(" ")
        end.uniq.join(" ")
        rects = by_line.filter_map do |li, refs|
          wis = refs.filter_map(&:last)
          bounding_rect(page[:lines][li][:words][wis.min..wis.max]) if wis.any?
        end
        { page: page[:page], rects:, text: }
      end

      def squash(str)
        str.to_s.unicode_normalize(:nfkc).downcase.tr("‘’“”–—−", "''\"\"---").gsub(/\s+/, "")
      end

      def words(str)
        str.to_s.unicode_normalize(:nfkc).downcase.scan(/[[:alnum:]]{3,}/).uniq
      end

      def clamp(value)
        value.to_f.clamp(0.0, 1.0).round(5)
      end
    end
  end
end
