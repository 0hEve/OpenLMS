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

require "net/http"

module OpenLms
  # Client for the local agent runtime (agent-runtime/, `script/openlms/run agents`),
  # which hosts the Codex app-server and Claude Agent SDK connectors on loopback.
  # Rails is the only caller the browser talks to; the runtime trusts the bearer
  # token in tokens/agents.token.
  class AgentRuntime
    class Unavailable < StandardError; end

    class Error < StandardError
      attr_reader :status

      def initialize(message, status)
        super(message)
        @status = status
      end
    end

    PROVIDERS = %w[openai anthropic].freeze

    def initialize(port: ENV.fetch("OPENLMS_AGENTS_PORT", "3941"), home: ENV["OPENLMS_HOME"])
      @port = port.to_i
      @home = home.presence || File.join(Dir.home, "Library", "Application Support", "OpenLMS")
    end

    def get(path, timeout: 45)
      request(Net::HTTP::Get.new(path), timeout:)
    end

    def post(path, body = {}, timeout: 45)
      request(json_request(Net::HTTP::Post, path, body), timeout:)
    end

    def patch(path, body = {}, timeout: 15)
      request(json_request(Net::HTTP::Patch, path, body), timeout:)
    end

    private

    def json_request(klass, path, body)
      req = klass.new(path)
      req["Content-Type"] = "application/json"
      req.body = body.to_json
      req
    end

    def token
      File.read(File.join(@home, "tokens", "agents.token")).strip
    rescue Errno::ENOENT
      raise Unavailable, "The agent runtime has not started yet."
    end

    def request(req, timeout:)
      req["Authorization"] = "Bearer #{token}"
      http = Net::HTTP.new("127.0.0.1", @port)
      http.open_timeout = 2
      http.read_timeout = timeout
      response = http.request(req)
      body = response.body.present? ? JSON.parse(response.body) : {}
      return body if response.is_a?(Net::HTTPSuccess)

      raise Error.new(body["error"] || "Agent runtime error (#{response.code})", response.code.to_i)
    rescue Errno::ECONNREFUSED, Errno::EADDRNOTAVAIL, Net::OpenTimeout
      raise Unavailable, "The agent runtime is not running. Start it with `script/openlms/run agents` or restart OpenLMS."
    rescue Net::ReadTimeout
      raise Error.new("The agent runtime took too long to answer.", 504)
    rescue EOFError, Errno::ECONNRESET, Errno::EPIPE
      raise Unavailable, "The agent runtime restarted. Try again."
    rescue JSON::ParserError
      raise Error.new("The agent runtime sent an unreadable answer.", 502)
    end
  end
end
