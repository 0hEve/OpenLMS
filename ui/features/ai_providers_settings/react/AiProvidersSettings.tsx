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

import {useCallback} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Alert} from '@instructure/ui-alerts'
import {Button} from '@instructure/ui-buttons'
import {Flex} from '@instructure/ui-flex'
import {Heading} from '@instructure/ui-heading'
import {Spinner} from '@instructure/ui-spinner'
import {Text} from '@instructure/ui-text'
import {View} from '@instructure/ui-view'
import {IconRefreshLine} from '@instructure/ui-icons'
import {useProvidersOverview} from '@canvas/ai-providers'
import {ProviderCard} from './ProviderCard'

const I18n = createI18nScope('ai_providers')

/** Settings > AI Providers. */
export function AiProvidersSettings() {
  const {overview, loading, error, reload, applySettings} = useProvidersOverview()
  const refresh = useCallback(() => reload({fresh: true}), [reload])

  return (
    <View as="div" maxWidth="52rem" data-testid="ai-providers-settings">
      <Flex alignItems="center" margin="0 0 small" gap="small">
        <Flex.Item shouldGrow shouldShrink>
          <Heading level="h1">{I18n.t('AI Providers')}</Heading>
        </Flex.Item>
        <Button
          size="small"
          renderIcon={<IconRefreshLine />}
          interaction={loading ? 'disabled' : 'enabled'}
          onClick={refresh}
        >
          {I18n.t('Refresh')}
        </Button>
      </Flex>
      <Text as="p">
        {I18n.t(
          'Link the accounts your AI faculty works with. Each course agent runs on this Mac through the provider’s own harness — the Codex app-server for OpenAI, the Claude Agent SDK for Anthropic — and can only read its course folder and the material folders you share with it.',
        )}
      </Text>

      {error && (
        <Alert variant="error" margin="small 0" hasShadow={false}>
          <Flex gap="small" alignItems="center" wrap="wrap">
            <Flex.Item shouldGrow shouldShrink>
              {error.message}
            </Flex.Item>
            <Button size="small" onClick={refresh}>
              {I18n.t('Try again')}
            </Button>
          </Flex>
        </Alert>
      )}

      {!overview && loading && (
        <View as="div" textAlign="center" padding="large">
          <Spinner renderTitle={I18n.t('Checking AI providers')} />
        </View>
      )}

      {overview && (
        <View as="div" margin="medium 0 0">
          {overview.providers.map(provider => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              onChanged={refresh}
              onSettings={applySettings}
            />
          ))}
        </View>
      )}
    </View>
  )
}
