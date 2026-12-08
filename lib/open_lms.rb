# frozen_string_literal: true

# OpenLMS runs Canvas as a local app for one person. In single-user mode
# (OPENLMS_SINGLE_USER=1, set by `script/openlms/run web`) every local request
# is signed in as the local student, and the sign-in, sign-out and password
# re-prompt surfaces are switched off. Set OPENLMS_SINGLE_USER=0 to bring
# Canvas accounts back; nothing is deleted.
#
# The AI professor (see script/openlms/ensure_tokens.rb) is not affected: it
# authenticates with its own API token.
module OpenLms
  LOCAL_HOSTS = %w[127.0.0.1 localhost ::1 [::1]].freeze

  class << self
    def single_user?
      ENV["OPENLMS_SINGLE_USER"] == "1"
    end

    def student_email
      ENV.fetch("OPENLMS_STUDENT_EMAIL", "student@openlms.local")
    end

    # Only requests addressed to loopback are signed in automatically, so a
    # DNS-rebound hostname cannot ride the implicit session. Browsers mark
    # requests started by another site; those are not signed in either.
    def local_request?(request)
      LOCAL_HOSTS.include?(request.host) &&
        request.local? &&
        request.headers["Sec-Fetch-Site"] != "cross-site"
    end

    # Whether script/openlms/build-extensions has installed the built-in
    # browser extensions (the build output is not committed).
    def extensions_built?
      Rails.public_path.join("openlms/extensions/VERSIONS").exist?
    end

    # Cache-busting version for the built-in browser extensions served from
    # public/openlms/extensions (see script/openlms/build-extensions). Static
    # files are cached for a day, so their URLs change whenever they do.
    def extensions_version
      @extensions_version ||= begin
        files = Dir[Rails.public_path.join("openlms/extensions/**/*.{js,css}").to_s]
        Digest::SHA256.hexdigest(files.map { |f| "#{f}:#{File.mtime(f).to_i}:#{File.size(f)}" }.join("|"))[0, 12]
      end
    end

    # The student's login, or nil (no implicit sign-in) if it is missing.
    def local_pseudonym
      pseudonym = Account.default.pseudonyms.active.by_unique_id(student_email).first
      pseudonym unless pseudonym&.suspended?
    end
  end
end
