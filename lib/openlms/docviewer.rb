# frozen_string_literal: true

require "base64"
require "json"
require "open3"
require "tempfile"

module Openlms
  module Docviewer
    SESSION_TTL = 12.hours

    PDF_MIME_TYPES = %w[
      application/pdf
    ].freeze

    IMAGE_MIME_TYPES = %w[
      image/png
      image/jpeg
      image/gif
      image/webp
      image/bmp
      image/tiff
      image/svg+xml
    ].freeze

    TEXT_MIME_TYPES = %w[
      text/plain
      text/markdown
      text/csv
      text/xml
      text/css
      text/javascript
      text/x-python
      text/x-ruby
      text/x-c
      text/x-java-source
      application/json
      application/xml
      application/javascript
    ].freeze

    TEXTUTIL_MIME_TYPES = %w[
      application/msword
      application/vnd.openxmlformats-officedocument.wordprocessingml.document
      application/vnd.oasis.opendocument.text
      application/rtf
      text/rtf
    ].freeze

    class << self
      attr_writer :enabled_override

      # Local DocViewer is enabled by default in OpenLMS outside of test
      # (in test, specs opt in via Openlms::Docviewer.enabled_override = true
      # or ENV["OPENLMS_DOCVIEWER"] = "1" so upstream Canvadocs specs stay unaffected).
      def enabled?
        return @enabled_override unless @enabled_override.nil?

        env = ENV["OPENLMS_DOCVIEWER"]
        return ActiveModel::Type::Boolean.new.cast(env) unless env.nil? || env.empty?

        !Rails.env.test?
      end

      def renderer_for(content_type)
        mime = content_type.to_s.downcase.split(";").first.to_s.strip
        return :pdf if PDF_MIME_TYPES.include?(mime)
        return :image if IMAGE_MIME_TYPES.include?(mime)
        return :office_html if TEXTUTIL_MIME_TYPES.include?(mime) && textutil_available?
        return :text if TEXT_MIME_TYPES.include?(mime) || mime.start_with?("text/")

        :unsupported
      end

      def textutil_available?
        @textutil_available = File.executable?("/usr/bin/textutil") if @textutil_available.nil?
        @textutil_available
      end

      # Converts .docx / .doc / .rtf / .odt to self-contained HTML locally via macOS textutil.
      def convert_to_html(attachment)
        ext = File.extname(attachment.filename.to_s).presence || ".docx"
        Tempfile.create(["openlms-docviewer-in", ext]) do |infile|
          infile.binmode
          attachment.open do |chunk|
            infile.write(chunk)
          end
          infile.flush

          Tempfile.create(["openlms-docviewer-out", ".html"]) do |outfile|
            outfile.close
            _stdout, _stderr, status = Open3.capture3(
              "/usr/bin/textutil",
              "-convert",
              "html",
              "-output",
              outfile.path,
              infile.path
            )
            return nil unless status.success? && File.exist?(outfile.path)

            File.read(outfile.path, encoding: "UTF-8", invalid: :replace, undef: :replace)
          end
        end
      rescue => e
        Rails.logger.warn("[openlms_docviewer] textutil conversion failed for attachment #{attachment.id}: #{e.message}")
        nil
      end

      def sign_session(payload)
        data = payload.merge("exp" => (Time.current + SESSION_TTL).to_i)
        encoded = Base64.urlsafe_encode64(JSON.generate(data), padding: false)
        sig = Canvas::Security.hmac_sha1(encoded)
        "#{encoded}.#{sig}"
      end

      def verify_session(token)
        return nil if token.blank?

        encoded, sig = token.to_s.split(".", 2)
        return nil if encoded.blank? || sig.blank?
        return nil unless Canvas::Security.verify_hmac_sha1(sig, encoded)

        payload = JSON.parse(Base64.urlsafe_decode64(encoded))
        return nil if payload["exp"].to_i < Time.current.to_i

        payload
      rescue ArgumentError, JSON::ParserError
        nil
      end

      def pdfjs_dir
        Rails.root.join("vendor/openlms-tools/node_modules/pdfjs-dist/build")
      end
    end
  end
end
