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

describe OpenLms::AgentRuntime do
  subject(:runtime) { described_class.new(port: 39_499, home:) }

  let(:home) { Dir.mktmpdir("openlms-home") }
  let(:base) { "http://127.0.0.1:39499" }

  after { FileUtils.rm_rf(home) }

  context "with a token" do
    before do
      FileUtils.mkdir_p(File.join(home, "tokens"))
      File.write(File.join(home, "tokens", "agents.token"), "secret-token\n")
    end

    describe "#get" do
      it "sends the bearer token and parses JSON" do
        stub_request(:get, "#{base}/providers")
          .with(headers: { "Authorization" => "Bearer secret-token" })
          .to_return(status: 200, body: { providers: [] }.to_json)
        expect(runtime.get("/providers")).to eql({ "providers" => [] })
      end

      it "raises the runtime's error with its status" do
        stub_request(:get, "#{base}/providers").to_return(status: 422, body: { error: "nope" }.to_json)
        expect { runtime.get("/providers") }.to raise_error(OpenLms::AgentRuntime::Error, "nope") { |e| expect(e.status).to be(422) }
      end

      it "reports a stopped runtime as unavailable" do
        stub_request(:get, "#{base}/providers").to_raise(Errno::ECONNREFUSED)
        expect { runtime.get("/providers") }.to raise_error(OpenLms::AgentRuntime::Unavailable)
      end
    end

    describe "#patch" do
      it "sends a JSON body" do
        stub_request(:patch, "#{base}/settings")
          .with(body: { selection: { provider: "openai" } }.to_json, headers: { "Content-Type" => "application/json" })
          .to_return(status: 200, body: "{}")
        expect(runtime.patch("/settings", { selection: { provider: "openai" } })).to eql({})
      end
    end
  end

  describe "#get without a token file" do
    it "is unavailable" do
      expect { runtime.get("/providers") }.to raise_error(OpenLms::AgentRuntime::Unavailable, /not started/)
    end
  end
end
