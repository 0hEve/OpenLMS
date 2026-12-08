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
import {Alert} from '@instructure/ui-alerts'
import {Button} from '@instructure/ui-buttons'
import {Checkbox, CheckboxGroup} from '@instructure/ui-checkbox'
import {Flex} from '@instructure/ui-flex'
import {Heading} from '@instructure/ui-heading'
import {Pill} from '@instructure/ui-pill'
import {ScreenReaderContent} from '@instructure/ui-a11y-content'
import {Text} from '@instructure/ui-text'
import {View} from '@instructure/ui-view'
import {showFlashError} from '@instructure/platform-alerts'
import {
  accountLine,
  effortLabel,
  harnessLabel,
  logout,
  ProviderLogo,
  providerName,
  saveEnabledModels,
  type AgentSettings,
  type ProviderSummary,
} from '@canvas/ai-providers'
import {SignInPanel} from './SignInPanel'

const I18n = createI18nScope('ai_providers')

export type ProviderCardProps = {
  provider: ProviderSummary
  onChanged: () => void
  onSettings: (settings: AgentSettings) => void
}

function StatusPill({provider}: {provider: ProviderSummary}) {
  if (!provider.installed) return <Pill color="danger">{I18n.t('Not installed')}</Pill>
  if (provider.auth.status === 'authenticated')
    return <Pill color="success">{I18n.t('Connected')}</Pill>
  if (provider.auth.status === 'unknown') return <Pill color="warning">{I18n.t('Unknown')}</Pill>
  return <Pill>{I18n.t('Not connected')}</Pill>
}

export function ProviderCard({provider, onChanged, onSettings}: ProviderCardProps) {
  const [busy, setBusy] = useState(false)
  const connected = provider.auth.status === 'authenticated'
  const account = accountLine(provider)
  const name = providerName(provider.id)

  const signOut = async () => {
    setBusy(true)
    try {
      await logout(provider.id)
      onChanged()
    } catch (e) {
      showFlashError((e as Error).message)()
    } finally {
      setBusy(false)
    }
  }

  // Checkboxes show the change at once; saves reach the runtime in click order,
  // so two quick clicks never drop the first one.
  const [pendingModels, setPendingModels] = useState<string[] | null>(null)
  const latest = useRef(0)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const toggleModels = (values: string[]) => {
    const seq = ++latest.current
    setPendingModels(values)
    const request = queue.current.then(() => saveEnabledModels(provider.id, values))
    queue.current = request.catch(() => {})
    request
      .then(settings => onSettings(settings))
      .catch(e => {
        if (seq === latest.current) showFlashError((e as Error).message)()
      })
      .finally(() => {
        if (seq === latest.current) setPendingModels(null)
      })
  }
  const enabledModels = pendingModels ?? provider.enabledModels

  return (
    <View
      as="section"
      borderWidth="small"
      borderRadius="medium"
      padding="medium"
      margin="0 0 medium"
      data-testid={`provider-card-${provider.id}`}
      aria-labelledby={`provider-heading-${provider.id}`}
    >
      <Flex gap="small" alignItems="start" wrap="wrap">
        <Flex.Item>
          <View as="span" display="inline-block" padding="xx-small 0 0">
            <ProviderLogo provider={provider.id} size={28} />
          </View>
        </Flex.Item>
        <Flex.Item shouldGrow shouldShrink>
          <Heading level="h2" id={`provider-heading-${provider.id}`}>
            {name}
          </Heading>
          <Text size="small" color="secondary">
            {provider.version
              ? I18n.t('%{harness} · version %{version}', {
                  harness: harnessLabel(provider),
                  version: provider.version,
                })
              : harnessLabel(provider)}
          </Text>
        </Flex.Item>
        <Flex.Item>
          <StatusPill provider={provider} />
        </Flex.Item>
      </Flex>

      {provider.error && (
        <Alert variant="warning" margin="small 0 0" hasShadow={false}>
          {provider.error}
        </Alert>
      )}

      {provider.installed && connected && (
        <Flex gap="small" alignItems="center" margin="small 0 0" wrap="wrap">
          <Flex.Item shouldGrow shouldShrink>
            <Text>{account}</Text>
          </Flex.Item>
          <Button
            size="small"
            interaction={busy ? 'disabled' : 'enabled'}
            onClick={signOut}
            data-testid={`signout-${provider.id}`}
          >
            {provider.auth.method === 'apiKey' ? I18n.t('Remove key') : I18n.t('Sign out')}
            <ScreenReaderContent>{name}</ScreenReaderContent>
          </Button>
        </Flex>
      )}

      {provider.installed && !connected && (
        <SignInPanel provider={provider.id} onSignedIn={onChanged} />
      )}

      {provider.installed && provider.models.length > 0 && (
        <View as="div" margin="medium 0 0">
          <CheckboxGroup
            name={`models-${provider.id}`}
            description={I18n.t('Models the AI faculty may use')}
            value={enabledModels}
            onChange={values => toggleModels(values as string[])}
            messages={
              enabledModels.length === 0
                ? [
                    {
                      type: 'hint',
                      text: I18n.t('Enable at least one model to use %{name}.', {name}),
                    },
                  ]
                : []
            }
          >
            {provider.models.map(model => (
              <Checkbox
                key={model.id}
                value={model.id}
                data-testid={`model-${provider.id}-${model.id}`}
                label={
                  <span>
                    <Text weight="bold">{model.displayName}</Text>
                    {model.description && <Text color="secondary"> — {model.description}</Text>}
                    {model.efforts.length > 0 && (
                      <Text as="div" size="x-small" color="secondary">
                        {I18n.t('Effort: %{efforts}', {
                          efforts: model.efforts.map(effortLabel).join(', '),
                        })}
                      </Text>
                    )}
                  </span>
                }
              />
            ))}
          </CheckboxGroup>
        </View>
      )}
    </View>
  )
}
