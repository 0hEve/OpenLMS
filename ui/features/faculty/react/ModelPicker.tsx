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

import {useCallback, useMemo, useRef, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Button} from '@instructure/ui-buttons'
import {Flex} from '@instructure/ui-flex'
import {Menu} from '@instructure/ui-menu'
import {Spinner} from '@instructure/ui-spinner'
import {Text} from '@instructure/ui-text'
import {IconArrowOpenDownLine, IconWarningLine} from '@instructure/ui-icons'
import {showFlashError} from '@instructure/platform-alerts'
import {
  effortLabel,
  pickEffort,
  ProviderLogo,
  providerName,
  resolveSelection,
  saveSelection,
  type OverviewState,
  type ProviderId,
  type Selection,
} from '@canvas/ai-providers'

const I18n = createI18nScope('faculty')

export const PROVIDERS_SETTINGS_PATH = '/profile/ai_providers'

export type ModelPickerProps = {
  state: OverviewState
}

/**
 * The model the AI faculty uses right now, shown top left in the Faculty tab.
 * Clicking it picks the provider, one of the models enabled in
 * Settings > AI Providers, and an effort.
 */
export function ModelPicker({state}: ModelPickerProps) {
  const {overview, loading, error, applySettings} = state
  const [draft, setDraft] = useState<Selection | null>(null)
  const [saving, setSaving] = useState(false)

  const selection = draft ?? overview?.settings.selection
  const resolved = useMemo(
    () => (overview && selection ? resolveSelection(overview, selection) : null),
    [overview, selection],
  )

  // Quick Provider -> Model -> Effort clicks queue up: saves reach the runtime
  // in click order, and only the newest one settles the picker.
  const latest = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const save = useCallback(
    (next: Selection) => {
      const seq = ++latest.current
      setDraft(next)
      setSaving(true)
      const request = queue.current.then(() => saveSelection(next))
      queue.current = request.catch(() => {})
      request
        // Saves run in order, so each answer is the newest server state so far.
        .then(settings => applySettings(settings))
        .catch(() => {
          if (seq === latest.current)
            showFlashError(I18n.t('The faculty model could not be saved.'))()
        })
        .finally(() => {
          if (seq !== latest.current) return
          setDraft(null)
          setSaving(false)
        })
    },
    [applySettings],
  )

  if (!overview) {
    if (loading) {
      return (
        <Flex gap="x-small" alignItems="center">
          <Spinner size="x-small" renderTitle={I18n.t('Loading AI providers')} />
          <Text size="small" color="secondary">
            {I18n.t('Loading AI faculty…')}
          </Text>
        </Flex>
      )
    }
    return (
      <Button
        size="small"
        href={PROVIDERS_SETTINGS_PATH}
        renderIcon={<IconWarningLine />}
        data-testid="faculty-model-offline"
      >
        {error && 'runtimeUnavailable' in error && error.runtimeUnavailable
          ? I18n.t('AI faculty offline')
          : I18n.t('AI providers unavailable')}
      </Button>
    )
  }

  const provider = resolved?.provider
  const model = resolved?.model
  const effort = resolved?.effort ?? null
  const connected = provider?.auth.status === 'authenticated'
  const label = model
    ? effort
      ? I18n.t('%{model} · %{effort}', {model: model.displayName, effort: effortLabel(effort)})
      : model.displayName
    : I18n.t('Choose a model')

  const chooseProvider = (id: ProviderId) => {
    if (!selection || id === selection.provider) return
    const target = overview.providers.find(p => p.id === id)
    const first = target?.models.find(m => target.enabledModels.includes(m.id))
    save({provider: id, model: first?.id ?? null, effort: pickEffort(first, selection.effort)})
  }

  const chooseModel = (id: string) => {
    if (!selection || !provider) return
    const next = provider.models.find(m => m.id === id)
    save({...selection, provider: provider.id, model: id, effort: pickEffort(next, effort)})
  }

  const chooseEffort = (value: string) => {
    if (!selection || !provider || !model) return
    save({provider: provider.id, model: model.id, effort: value})
  }

  const enabledModels = provider
    ? provider.models.filter(m => provider.enabledModels.includes(m.id))
    : []

  return (
    <Menu
      placement="bottom start"
      shouldHideOnSelect={false}
      label={I18n.t('Faculty model')}
      trigger={
        <Button
          size="small"
          color="secondary"
          data-testid="faculty-model-indicator"
          renderIcon={
            provider ? <ProviderLogo provider={provider.id} size={16} /> : <IconWarningLine />
          }
          aria-label={I18n.t('Faculty model: %{label}. Change model', {label})}
        >
          <Flex as="span" gap="x-small" alignItems="center">
            <Text size="small">{label}</Text>
            {!connected && (
              <Text size="x-small" color="warning">
                {I18n.t('not connected')}
              </Text>
            )}
            {saving ? (
              <Spinner size="x-small" renderTitle={I18n.t('Saving')} />
            ) : (
              <IconArrowOpenDownLine size="x-small" />
            )}
          </Flex>
        </Button>
      }
    >
      <Menu.Group
        label={I18n.t('Provider')}
        selected={provider ? [provider.id] : []}
        onSelect={(_e, values) => chooseProvider(values[0] as ProviderId)}
      >
        {overview.providers.map(p => (
          <Menu.Item key={p.id} value={p.id} data-testid={`faculty-provider-${p.id}`}>
            <Flex as="span" gap="x-small" alignItems="center" wrap="no-wrap">
              <ProviderLogo provider={p.id} size={14} />
              <span>{providerName(p.id)}</span>
              {p.auth.status !== 'authenticated' && (
                <Text size="x-small" color="secondary">
                  {I18n.t('not connected')}
                </Text>
              )}
            </Flex>
          </Menu.Item>
        ))}
      </Menu.Group>
      <Menu.Separator />
      {enabledModels.length > 0 ? (
        <Menu.Group
          label={I18n.t('Model')}
          selected={model ? [model.id] : []}
          onSelect={(_e, values) => chooseModel(String(values[0]))}
        >
          {enabledModels.map(m => (
            <Menu.Item key={m.id} value={m.id} data-testid={`faculty-model-${m.id}`}>
              {m.displayName}
            </Menu.Item>
          ))}
        </Menu.Group>
      ) : (
        <Menu.Item disabled>{I18n.t('No models enabled for this provider')}</Menu.Item>
      )}
      {model && model.efforts.length > 0 && <Menu.Separator />}
      {model && model.efforts.length > 0 && (
        <Menu.Group
          label={I18n.t('Effort')}
          selected={effort ? [effort] : []}
          onSelect={(_e, values) => chooseEffort(String(values[0]))}
        >
          {model.efforts.map(e => (
            <Menu.Item key={e} value={e} data-testid={`faculty-effort-${e}`}>
              {effortLabel(e)}
            </Menu.Item>
          ))}
        </Menu.Group>
      )}
      <Menu.Separator />
      <Menu.Item href={PROVIDERS_SETTINGS_PATH}>{I18n.t('Manage AI providers…')}</Menu.Item>
    </Menu>
  )
}
