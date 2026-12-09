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

import type {ProviderModel, ProviderSummary, ProvidersOverview} from '../types'

export const model = (
  id: string,
  efforts: string[] = ['low', 'medium', 'high'],
): ProviderModel => ({
  id,
  displayName: id.toUpperCase(),
  description: '',
  efforts,
  defaultEffort: efforts[0] ?? null,
  isDefault: false,
})

export function overviewFixture(): ProvidersOverview {
  const anthropic: ProviderSummary = {
    id: 'anthropic',
    label: 'Anthropic',
    harness: 'claude-agent-sdk',
    installed: true,
    version: '2.1.0',
    auth: {status: 'authenticated', method: 'claudeai', email: 'learner@example.com', plan: 'pro'},
    models: [model('claude-opus-5-5', ['low', 'high', 'max']), model('claude-haiku-5-5', [])],
    enabledModels: ['claude-opus-5-5', 'claude-haiku-5-5'],
  }
  const openai: ProviderSummary = {
    id: 'openai',
    label: 'OpenAI',
    harness: 'codex-app-server',
    installed: true,
    version: '0.90.0',
    auth: {status: 'unauthenticated'},
    models: [model('gpt-a'), model('gpt-b')],
    enabledModels: ['gpt-b'],
  }
  return {
    providers: [openai, anthropic],
    settings: {
      version: 1,
      providers: {openai: {enabledModels: ['gpt-b']}, anthropic: {enabledModels: null}},
      selection: {provider: 'anthropic', model: 'claude-opus-5-5', effort: 'max'},
      dreaming: {provider: 'anthropic', model: 'claude-opus-5-5', effort: 'low', hour: 3},
    },
  }
}
