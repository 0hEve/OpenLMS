/*
 * Copyright (C) 2026 - present Instructure, Inc.
 *
 * This file is part of Canvas.
 *
 * Canvas is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, version 3 of the License.
 *
 * Canvas is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
 * A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License along
 * with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import doFetchApi, {FetchApiError} from '@canvas/do-fetch-api-effect'
import type {
  AgentSettings,
  LoginFlow,
  LoginMethod,
  ProviderId,
  ProvidersOverview,
  Selection,
  Dreaming,
  UsageOverview,
} from './types'

const BASE = '/faculty/agents'

export class AgentRuntimeError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }

  get runtimeUnavailable() {
    return this.code === 'runtime_unavailable'
  }
}

async function call<T>(opts: {path: string; method?: string; body?: object}): Promise<T> {
  try {
    const {json} = await doFetchApi<T>({
      path: `${BASE}${opts.path}`,
      method: opts.method ?? 'GET',
      body: opts.body,
    })
    return json as T
  } catch (error) {
    if (error instanceof FetchApiError) {
      let message = error.message
      let code: string | undefined
      try {
        const body = await error.response.json()
        message = body.error || message
        code = body.code
      } catch {
        // keep the generic message
      }
      throw new AgentRuntimeError(message, error.response.status, code)
    }
    throw error
  }
}

export function fetchProviders({fresh = false} = {}) {
  return call<ProvidersOverview>({path: `/providers${fresh ? '?fresh=1' : ''}`})
}

export function fetchUsage() {
  return call<UsageOverview>({path: '/usage'})
}

export function startLogin(provider: ProviderId, method: LoginMethod, apiKey?: string) {
  return call<LoginFlow>({
    path: `/providers/${provider}/login`,
    method: 'POST',
    body: {method, ...(apiKey ? {api_key: apiKey} : {})},
  })
}

export function getLogin(provider: ProviderId, flowId: string) {
  return call<LoginFlow>({path: `/providers/${provider}/login/${encodeURIComponent(flowId)}`})
}

export function submitLoginCode(provider: ProviderId, flowId: string, code: string) {
  return call<LoginFlow>({
    path: `/providers/${provider}/login/${encodeURIComponent(flowId)}/code`,
    method: 'POST',
    body: {code},
  })
}

export function cancelLogin(provider: ProviderId) {
  return call<{ok: boolean}>({path: `/providers/${provider}/login/cancel`, method: 'POST'})
}

export function logout(provider: ProviderId) {
  return call<{ok: boolean}>({path: `/providers/${provider}/logout`, method: 'POST'})
}

export function saveEnabledModels(provider: ProviderId, enabledModels: string[]) {
  return call<AgentSettings>({
    path: '/settings',
    method: 'PATCH',
    body: {providers: {[provider]: {enabled_models: enabledModels}}},
  })
}

export function saveSelection(selection: Partial<Selection>) {
  return call<AgentSettings>({path: '/settings', method: 'PATCH', body: {selection}})
}

export function saveDreaming(dreaming: Dreaming) {
  return call<AgentSettings>({path: '/settings', method: 'PATCH', body: {dreaming}})
}
