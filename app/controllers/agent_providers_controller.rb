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

# JSON endpoints behind Settings > AI Providers and the faculty model picker.
# They pass through to the local agent runtime, which owns sign-in, model
# discovery and the saved selection. Only the local learner on this Mac can
# reach them: provider sign-in starts processes and stores credentials here.
class AgentProvidersController < ApplicationController
  before_action :require_user
  before_action :require_local_request
  before_action :require_known_provider, except: %i[index usage update_settings]

  LOGIN_METHODS = %w[chatgpt deviceCode apiKey claudeai console].freeze
  EFFORTS = %w[none minimal low medium high xhigh max ultra].freeze

  def index
    fresh = value_to_boolean(params[:fresh]) ? "?fresh=1" : ""
    relay { runtime.get("/providers#{fresh}", timeout: 60) }
  end

  # Whether the faculty's provider is out of usage, when it resets, and the other provider's models.
  def usage
    relay { runtime.get("/usage", timeout: 30) }
  end

  def login
    method = params[:method].to_s
    return render_error(t("Unknown sign-in method."), :unprocessable_content) unless LOGIN_METHODS.include?(method)

    body = { method: }
    body[:apiKey] = params[:api_key].to_s if method == "apiKey"
    relay { runtime.post("/providers/#{provider}/login", body, timeout: 45) }
  end

  def login_status
    relay { runtime.get("/providers/#{provider}/login/#{flow_id}") }
  end

  def login_code
    relay { runtime.post("/providers/#{provider}/login/#{flow_id}/code", { code: params[:code].to_s }) }
  end

  def login_cancel
    relay { runtime.post("/providers/#{provider}/login/cancel") }
  end

  def logout
    relay { runtime.post("/providers/#{provider}/logout") }
  end

  def update_settings
    patch = {}
    if params[:providers].respond_to?(:to_unsafe_h)
      providers = params[:providers].to_unsafe_h.slice(*OpenLms::AgentRuntime::PROVIDERS)
      return render_error(t("Each provider needs a list of models."), :unprocessable_content) unless providers.values.all?(Hash)

      patch[:providers] = providers.transform_values do |value|
        { enabledModels: Array(value["enabled_models"] || value["enabledModels"]).map(&:to_s) }
      end
    end
    # selection: the faculty's model. dreaming: the model and hour for nightly dreams.
    %i[selection dreaming].each do |key|
      next unless params[key].respond_to?(:to_unsafe_h)

      choice = params[key].to_unsafe_h.slice("provider", "model", "effort")
      return render_error(t("Unknown provider."), :unprocessable_content) if choice.key?("provider") && OpenLms::AgentRuntime::PROVIDERS.exclude?(choice["provider"])
      return render_error(t("Unknown effort."), :unprocessable_content) if choice["effort"].present? && EFFORTS.exclude?(choice["effort"])

      # The local hour the nightly dream starts.
      if key == :dreaming && params[key].key?(:hour)
        hour = Integer(params[key][:hour].to_s, exception: false)
        return render_error(t("Pick an hour from 0 to 23."), :unprocessable_content) unless hour&.between?(0, 23)

        choice["hour"] = hour
      end

      patch[key] = choice
    end
    relay { runtime.patch("/settings", patch) }
  end

  private

  def runtime
    @runtime ||= OpenLms::AgentRuntime.new
  end

  def provider
    params[:provider].to_s
  end

  def flow_id
    id = params[:flow_id].to_s
    raise ActionController::BadRequest, "invalid flow id" unless id.match?(/\A[A-Za-z0-9_-]{1,100}\z/)

    id
  end

  def relay
    render json: yield
  rescue OpenLms::AgentRuntime::Unavailable => e
    render_error(e.message, :service_unavailable, code: "runtime_unavailable")
  rescue OpenLms::AgentRuntime::Error => e
    status = e.status.between?(400, 599) ? e.status : 502
    render_error(e.message, status)
  end

  def render_error(message, status, code: nil)
    render json: { error: message, code: }.compact, status:
  end

  def require_local_request
    return if OpenLms.local_request?(request)

    render_error(t("AI providers can only be managed on this Mac."), :forbidden)
  end

  def require_known_provider
    return if OpenLms::AgentRuntime::PROVIDERS.include?(provider)

    render_error(t("Unknown provider."), :not_found)
  end
end
