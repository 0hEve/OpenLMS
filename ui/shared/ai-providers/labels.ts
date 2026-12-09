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

import {useScope as createI18nScope} from '@canvas/i18n'
import type {
  ProviderId,
  ProviderModel,
  ProviderSummary,
  ProvidersOverview,
  Selection,
} from './types'

const I18n = createI18nScope('ai_providers')

export function effortLabel(effort: string): string {
  switch (effort) {
    case 'none':
      return I18n.t('None')
    case 'minimal':
      return I18n.t('Minimal')
    case 'low':
      return I18n.t('Low')
    case 'medium':
      return I18n.t('Medium')
    case 'high':
      return I18n.t('High')
    case 'xhigh':
      return I18n.t('Extra high')
    case 'max':
      return I18n.t('Max')
    case 'ultra':
      return I18n.t('Ultra')
    default:
      return effort
  }
}

export function harnessLabel(provider: ProviderSummary): string {
  return provider.harness === 'codex-app-server'
    ? I18n.t('Codex app-server')
    : I18n.t('Claude Agent SDK')
}

export function providerName(id: ProviderId): string {
  return id === 'openai' ? I18n.t('OpenAI') : I18n.t('Anthropic')
}

export type ResolvedSelection = {
  provider: ProviderSummary | undefined
  model: ProviderModel | undefined
  effort: string | null
}

/**
 * The model the faculty uses right now: the saved selection when it is still
 * enabled, otherwise the provider's first enabled model, with an effort that
 * model supports.
 */
export function resolveSelection(
  overview: ProvidersOverview,
  selection: Selection = overview.settings.selection,
): ResolvedSelection {
  const provider = overview.providers.find(p => p.id === selection.provider)
  if (!provider) return {provider: undefined, model: undefined, effort: null}
  const enabled = provider.models.filter(m => provider.enabledModels.includes(m.id))
  const model = enabled.find(m => m.id === selection.model) ?? enabled[0]
  return {provider, model, effort: pickEffort(model, selection.effort)}
}

const MODEL_FAMILIES = ['sol', 'astra', 'terra', 'luna', 'opus', 'sonnet', 'fable', 'haiku']

function familyOf(text: string): string | undefined {
  const lower = text.toLowerCase()
  return MODEL_FAMILIES.find(f => new RegExp(`(^|[^a-z])${f}([^a-z]|$)`).test(lower))
}

/**
 * The listed model for `id`: the same id, else the listed model of its family
 * (a saved "claude-opus-5-5" finds the harness's "opus" alias). Each provider
 * lists one model per family.
 */
export function findModel(models: ProviderModel[], id: string | null): ProviderModel | undefined {
  if (!id) return undefined
  const exact = models.find(m => m.id === id)
  if (exact) return exact
  const family = familyOf(id)
  return family ? models.find(m => familyOf(`${m.id} ${m.displayName}`) === family) : undefined
}

export function pickEffort(model: ProviderModel | undefined, wanted: string | null): string | null {
  if (!model || model.efforts.length === 0) return null
  if (wanted && model.efforts.includes(wanted)) return wanted
  if (model.efforts.includes('high')) return 'high'
  return model.defaultEffort ?? model.efforts[0]
}

export function accountLine(provider: ProviderSummary): string | null {
  const {auth} = provider
  if (auth.status !== 'authenticated') return null
  if (auth.method === 'apiKey') {
    return auth.keyHint
      ? I18n.t('API key ending %{hint}', {hint: auth.keyHint.replace(/^…/, '')})
      : I18n.t('API key')
  }
  const who = auth.email || auth.organization
  const plan = auth.plan ? auth.plan.charAt(0).toUpperCase() + auth.plan.slice(1) : null
  const via = auth.method === 'chatgpt' ? I18n.t('ChatGPT') : I18n.t('Claude')
  if (who && plan) return I18n.t('%{via} %{plan} · %{who}', {via, plan, who})
  if (who) return I18n.t('%{via} · %{who}', {via, who})
  return via
}
