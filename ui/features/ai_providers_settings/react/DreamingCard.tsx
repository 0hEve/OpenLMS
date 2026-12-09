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

import {useRef, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Flex} from '@instructure/ui-flex'
import {Heading} from '@instructure/ui-heading'
import {SimpleSelect} from '@instructure/ui-simple-select'
import {View} from '@instructure/ui-view'
import {showFlashError} from '@instructure/platform-alerts'
import {
  effortLabel,
  findModel,
  providerName,
  saveDreaming,
  type AgentSettings,
  type Dreaming,
  type ProviderId,
  type ProviderModel,
  type ProvidersOverview,
} from '@canvas/ai-providers'

const I18n = createI18nScope('ai_providers')

export type DreamingCardProps = {
  overview: ProvidersOverview
  onSettings: (settings: AgentSettings) => void
}

// Dreaming leans on depth more than the live faculty, so medium is the default step.
function pickDreamEffort(model: ProviderModel | undefined, wanted: string | null): string | null {
  if (!model || model.efforts.length === 0) return null
  if (wanted && model.efforts.includes(wanted)) return wanted
  if (model.efforts.includes('medium')) return 'medium'
  return model.defaultEffort ?? model.efforts[0]
}

const HOURS = Array.from({length: 24}, (_, h) => h)

// "3 AM" or "03:00", in the learner's locale.
function hourLabel(hour: number): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * The model that dreams: it consolidates the Dean's and each professor's
 * memory once a night, at the chosen local hour, and compacts MEMORY.md when
 * it grows past its cap. Any model a provider lists may dream, enabled for the
 * faculty or not.
 */
export function DreamingCard({overview, onSettings}: DreamingCardProps) {
  const [draft, setDraft] = useState<Dreaming | null>(null)
  const dreaming = draft ?? overview.settings.dreaming
  const provider = overview.providers.find(p => p.id === dreaming.provider)
  const models = provider?.models ?? []
  const model = findModel(models, dreaming.model)

  // Saves reach the runtime in the order chosen; only the newest settles the card.
  const latest = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const save = (next: Dreaming) => {
    const seq = ++latest.current
    setDraft(next)
    const request = queue.current.then(() => saveDreaming(next))
    queue.current = request.catch(() => {})
    request
      .then(settings => onSettings(settings))
      .catch(e => {
        if (seq === latest.current) showFlashError((e as Error).message)()
      })
      .finally(() => {
        if (seq === latest.current) setDraft(null)
      })
  }

  const chooseProvider = (id: ProviderId) => {
    if (id === dreaming.provider) return
    const target = overview.providers.find(p => p.id === id)
    const first = target?.models.find(m => m.isDefault) ?? target?.models[0]
    if (!first) return
    save({
      ...dreaming,
      provider: id,
      model: first.id,
      effort: pickDreamEffort(first, dreaming.effort),
    })
  }

  const chooseModel = (id: string) => {
    const next = models.find(m => m.id === id)
    save({...dreaming, model: id, effort: pickDreamEffort(next, dreaming.effort)})
  }

  return (
    <View
      as="section"
      borderWidth="small"
      borderRadius="medium"
      padding="medium"
      margin="0 0 medium"
      data-testid="dreaming-card"
      aria-labelledby="dreaming-heading"
    >
      <Heading level="h2" id="dreaming-heading" margin="0 0 small">
        {I18n.t('Dreaming')}
      </Heading>
      <Flex gap="small" wrap="wrap" alignItems="end">
        <Flex.Item size="11rem" shouldShrink>
          <SimpleSelect
            renderLabel={I18n.t('Provider')}
            value={dreaming.provider}
            onChange={(_e, {value}) => chooseProvider(value as ProviderId)}
            data-testid="dreaming-provider"
          >
            {overview.providers.map(p => (
              <SimpleSelect.Option key={p.id} id={`dreaming-provider-${p.id}`} value={p.id}>
                {providerName(p.id)}
              </SimpleSelect.Option>
            ))}
          </SimpleSelect>
        </Flex.Item>
        <Flex.Item size="13rem" shouldShrink>
          <SimpleSelect
            renderLabel={I18n.t('Model')}
            value={model ? model.id : ''}
            placeholder={I18n.t('Choose a model')}
            interaction={models.length ? 'enabled' : 'disabled'}
            onChange={(_e, {value}) => chooseModel(String(value))}
            data-testid="dreaming-model"
          >
            {models.map(m => (
              <SimpleSelect.Option key={m.id} id={`dreaming-model-${m.id}`} value={m.id}>
                {m.displayName}
              </SimpleSelect.Option>
            ))}
          </SimpleSelect>
        </Flex.Item>
        {model && model.efforts.length > 0 && (
          <Flex.Item size="9rem" shouldShrink>
            <SimpleSelect
              renderLabel={I18n.t('Effort')}
              value={pickDreamEffort(model, dreaming.effort) ?? ''}
              onChange={(_e, {value}) =>
                save({...dreaming, model: model.id, effort: String(value)})
              }
              data-testid="dreaming-effort"
            >
              {model.efforts.map(e => (
                <SimpleSelect.Option key={e} id={`dreaming-effort-${e}`} value={e}>
                  {effortLabel(e)}
                </SimpleSelect.Option>
              ))}
            </SimpleSelect>
          </Flex.Item>
        )}
        <Flex.Item size="8rem" shouldShrink>
          <SimpleSelect
            renderLabel={I18n.t('Time')}
            value={String(dreaming.hour)}
            onChange={(_e, {value}) => save({...dreaming, hour: Number(value)})}
            data-testid="dreaming-hour"
          >
            {HOURS.map(h => (
              <SimpleSelect.Option key={h} id={`dreaming-hour-${h}`} value={String(h)}>
                {hourLabel(h)}
              </SimpleSelect.Option>
            ))}
          </SimpleSelect>
        </Flex.Item>
      </Flex>
    </View>
  )
}
