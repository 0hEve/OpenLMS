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
 * The model that dreams over the Dean's and each professor's memory, once a
 * night at the chosen local hour. Any model a provider lists may dream,
 * enabled for the faculty or not.
 */
export function DreamingCard({overview, onSettings}: DreamingCardProps) {
  const [draft, setDraft] = useState<Dreaming | null>(null)
  const dreaming = draft ?? overview.settings.dreaming
  const provider = overview.providers.find(p => p.id === dreaming.provider)
  const models = provider?.models ?? []
  const model = models.find(m => m.id === dreaming.model)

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

  const chooseModel = (id: ProviderId, next: ProviderModel | undefined) => {
    if (next)
      save({
        ...dreaming,
        provider: id,
        model: next.id,
        effort: pickDreamEffort(next, dreaming.effort),
      })
  }
  const chooseProvider = (id: ProviderId) => {
    const listed = overview.providers.find(p => p.id === id)?.models ?? []
    if (id !== dreaming.provider) chooseModel(id, listed.find(m => m.isDefault) ?? listed[0])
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
        <Choice
          name="provider"
          label={I18n.t('Provider')}
          size="11rem"
          value={dreaming.provider}
          options={overview.providers.map(p => ({value: p.id, label: providerName(p.id)}))}
          onChange={id => chooseProvider(id as ProviderId)}
        />
        <Choice
          name="model"
          label={I18n.t('Model')}
          size="13rem"
          value={model?.id ?? ''}
          placeholder={I18n.t('Choose a model')}
          options={models.map(m => ({value: m.id, label: m.displayName}))}
          onChange={id =>
            chooseModel(
              dreaming.provider,
              models.find(m => m.id === id),
            )
          }
        />
        {model && model.efforts.length > 0 && (
          <Choice
            name="effort"
            label={I18n.t('Effort')}
            size="9rem"
            value={pickDreamEffort(model, dreaming.effort) ?? ''}
            options={model.efforts.map(e => ({value: e, label: effortLabel(e)}))}
            onChange={effort => save({...dreaming, model: model.id, effort})}
          />
        )}
        <Choice
          name="hour"
          label={I18n.t('Time')}
          size="8rem"
          value={String(dreaming.hour)}
          options={HOURS.map(h => ({value: String(h), label: hourLabel(h)}))}
          onChange={hour => save({...dreaming, hour: Number(hour)})}
        />
      </Flex>
    </View>
  )
}

type ChoiceProps = {
  name: string
  label: string
  size: string
  value: string
  options: {value: string; label: string}[]
  onChange: (value: string) => void
  placeholder?: string
}

function Choice({name, label, size, value, options, onChange, placeholder}: ChoiceProps) {
  return (
    <Flex.Item size={size} shouldShrink>
      <SimpleSelect
        renderLabel={label}
        value={value}
        placeholder={placeholder}
        interaction={options.length ? 'enabled' : 'disabled'}
        onChange={(_e, {value: next}) => onChange(String(next))}
        data-testid={`dreaming-${name}`}
      >
        {options.map(o => (
          <SimpleSelect.Option key={o.value} id={`dreaming-${name}-${o.value}`} value={o.value}>
            {o.label}
          </SimpleSelect.Option>
        ))}
      </SimpleSelect>
    </Flex.Item>
  )
}
