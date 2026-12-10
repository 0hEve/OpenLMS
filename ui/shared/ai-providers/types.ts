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

export type ProviderId = 'openai' | 'anthropic'

export type AuthStatus = 'authenticated' | 'unauthenticated' | 'unknown'

export type ProviderModel = {
  id: string
  displayName: string
  description: string
  efforts: string[]
  defaultEffort: string | null
  isDefault: boolean
}

export type ProviderAuth = {
  status: AuthStatus
  method?: string | null
  email?: string | null
  plan?: string | null
  organization?: string | null
  workspace?: string | null
  keyHint?: string
  expiresAt?: string | null
}

export type ProviderSummary = {
  id: ProviderId
  label: string
  harness: 'codex-app-server' | 'claude-agent-sdk'
  installed: boolean
  version: string | null
  auth: ProviderAuth
  models: ProviderModel[]
  enabledModels: string[]
  error?: string
  modelsError?: string | null
}

export type Selection = {
  provider: ProviderId
  model: string | null
  effort: string | null
}

export type AgentSettings = {
  version: number
  providers: Record<ProviderId, {enabledModels: string[] | null}>
  selection: Selection
  /** The model that dreams over the faculty's memory, and the local hour it dreams. */
  dreaming: Dreaming
}

export type Dreaming = Selection & {hour: number}

export type ProvidersOverview = {
  providers: ProviderSummary[]
  settings: AgentSettings
}

/** The faculty's provider ran out of usage (a plan's 5-hour or weekly limit). */
export type UsageLimit = {
  resetsAt: string | null
  message: string | null
}

/** The other provider, signed in and with usage left, and the models enabled for it. */
export type UsageAlternative = {
  provider: ProviderId
  models: Pick<ProviderModel, 'id' | 'displayName' | 'efforts' | 'defaultEffort'>[]
}

export type UsageOverview = {
  provider: ProviderId
  limit: UsageLimit | null
  alternative: UsageAlternative | null
}

export type LoginMethod = 'chatgpt' | 'deviceCode' | 'apiKey' | 'claudeai' | 'console'

export type LoginFlow = {
  flowId: string
  method: LoginMethod
  phase: 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'expired'
  authUrl?: string | null
  userCode?: string | null
  needsCode?: boolean
  codeSent?: boolean
  error?: string | null
}
