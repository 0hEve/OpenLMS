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

describe AgentProvidersController do
  let_once(:user) { user_with_pseudonym(active_all: true) }
  let(:runtime) { instance_double(OpenLms::AgentRuntime) }
  let(:json) { response.parsed_body }

  before do
    user_session(user)
    allow(OpenLms).to receive(:local_request?).and_return(true)
    allow(OpenLms::AgentRuntime).to receive(:new).and_return(runtime)
  end

  describe "GET index" do
    it "passes the runtime's provider overview through" do
      allow(runtime).to receive(:get).with("/providers", timeout: 60).and_return({ "providers" => [], "settings" => {} })
      get :index, format: :json
      expect(response).to be_successful
      expect(json).to eql({ "providers" => [], "settings" => {} })
    end

    it "asks for fresh status when requested" do
      allow(runtime).to receive(:get).with("/providers?fresh=1", timeout: 60).and_return({})
      get :index, params: { fresh: "1" }, format: :json
      expect(response).to be_successful
    end

    it "is refused for a request that is not from this Mac" do
      allow(OpenLms).to receive(:local_request?).and_return(false)
      get :index, format: :json
      expect(response).to have_http_status(:forbidden)
    end

    it "says when the runtime is not running" do
      allow(runtime).to receive(:get).and_raise(OpenLms::AgentRuntime::Unavailable, "not running")
      get :index, format: :json
      expect(response).to have_http_status(:service_unavailable)
      expect(json).to eql({ "error" => "not running", "code" => "runtime_unavailable" })
    end

    it "keeps the runtime's client errors" do
      allow(runtime).to receive(:get).and_raise(OpenLms::AgentRuntime::Error.new("bad", 422))
      get :index, format: :json
      expect(response).to have_http_status(:unprocessable_content)
    end

    it "requires a signed-in user" do
      remove_user_session
      get :index, format: :json
      expect(response).not_to be_successful
    end
  end

  describe "GET usage" do
    it "passes the runtime's usage limit through" do
      usage = { "provider" => "anthropic", "limit" => { "resetsAt" => "2026-12-10T17:00:00.000Z" }, "alternative" => nil }
      allow(runtime).to receive(:get).with("/usage", timeout: 30).and_return(usage)
      get :usage, format: :json
      expect(json).to eql(usage)
    end
  end

  describe "POST login" do
    it "starts a sign-in with a known method" do
      allow(runtime).to receive(:post).with("/providers/openai/login", { method: "chatgpt" }, timeout: 45)
                                      .and_return({ "flowId" => "f1", "authUrl" => "https://auth.openai.com/x" })
      post :login, params: { provider: "openai", method: "chatgpt" }, format: :json
      expect(json["authUrl"]).to eql("https://auth.openai.com/x")
    end

    it "forwards an API key only for the apiKey method" do
      allow(runtime).to receive(:post).with("/providers/anthropic/login", { method: "apiKey", apiKey: "sk-ant-x" }, timeout: 45).and_return({})
      post :login, params: { provider: "anthropic", method: "apiKey", api_key: "sk-ant-x" }, format: :json
      expect(response).to be_successful
    end

    it "rejects unknown methods and providers" do
      post :login, params: { provider: "openai", method: "password" }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
      post :login, params: { provider: "mistral", method: "chatgpt" }, format: :json
      expect(response).to have_http_status(:not_found)
    end
  end

  describe "GET login_status" do
    it "rejects a malformed flow id" do
      get :login_status, params: { provider: "anthropic", flow_id: "../settings" }, format: :json
      expect(response).to have_http_status(:bad_request)
    end

    it "reads the flow" do
      allow(runtime).to receive(:get).with("/providers/anthropic/login/abc-123").and_return({ "phase" => "waiting" })
      get :login_status, params: { provider: "anthropic", flow_id: "abc-123" }, format: :json
      expect(json).to eql({ "phase" => "waiting" })
    end
  end

  describe "POST login_code" do
    it "hands the pasted code to the runtime" do
      allow(runtime).to receive(:post).with("/providers/anthropic/login/abc/code", { code: "code#state" }).and_return({ "codeSent" => true })
      post :login_code, params: { provider: "anthropic", flow_id: "abc", code: "code#state" }, format: :json
      expect(json).to eql({ "codeSent" => true })
    end
  end

  describe "POST logout" do
    it "signs the provider out" do
      allow(runtime).to receive(:post).with("/providers/openai/logout").and_return({ "ok" => true })
      post :logout, params: { provider: "openai" }, format: :json
      expect(response).to be_successful
    end
  end

  describe "PATCH update_settings" do
    it "saves enabled models and the selection" do
      allow(runtime).to receive(:patch).and_return({ "selection" => {} })
      patch :update_settings,
            params: {
              providers: { anthropic: { enabled_models: ["opus", "sonnet"] }, bogus: { enabled_models: ["x"] } },
              selection: { provider: "anthropic", model: "opus", effort: "high" }
            },
            format: :json
      expect(response).to be_successful
      expect(runtime).to have_received(:patch).with(
        "/settings",
        {
          providers: { "anthropic" => { enabledModels: ["opus", "sonnet"] } },
          selection: { "provider" => "anthropic", "model" => "opus", "effort" => "high" }
        }
      )
    end

    it "saves the dreaming model and the hour it dreams" do
      allow(runtime).to receive(:patch).and_return({ "dreaming" => {} })
      patch :update_settings,
            params: { dreaming: { provider: "anthropic", model: "claude-opus-5-5", effort: "medium", hour: "2", extra: "x" } },
            format: :json
      expect(response).to be_successful
      expect(runtime).to have_received(:patch).with(
        "/settings",
        { dreaming: { "provider" => "anthropic", "model" => "claude-opus-5-5", "effort" => "medium", "hour" => 2 } }
      )
    end

    it "rejects an unknown provider or effort" do
      patch :update_settings, params: { selection: { provider: "mistral" } }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
      patch :update_settings, params: { selection: { provider: "openai", effort: "turbo" } }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
      patch :update_settings, params: { dreaming: { provider: "mistral" } }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
      patch :update_settings, params: { dreaming: { hour: "25" } }, format: :json
      expect(response).to have_http_status(:unprocessable_content)
    end
  end
end
