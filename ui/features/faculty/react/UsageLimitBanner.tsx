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

import {useCallback, useEffect, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Alert} from '@instructure/ui-alerts'
import {BaseButton} from '@instructure/ui-buttons'
import {Flex} from '@instructure/ui-flex'
import {Text} from '@instructure/ui-text'
import {View} from '@instructure/ui-view'
import {IconArrowOpenDownLine, IconArrowOpenUpLine} from '@instructure/ui-icons'
import {showFlashError} from '@instructure/platform-alerts'
import {
  fetchUsage,
  pickEffort,
  ProviderLogo,
  providerName,
  saveSelection,
  type AgentSettings,
  type UsageOverview,
} from '@canvas/ai-providers'

const I18n = createI18nScope('faculty')

// The frame is the ghost hover's grey, so hover one shade darker, like a secondary button.
const hover = (_: unknown, theme: {colors: {contrasts: {grey1214: string}}}) => ({
  secondaryGhostHoverBackground: theme.colors.contrasts.grey1214,
})

// The limit is noticed when a faculty turn hits it, so check now and then.
const POLL_MS = 60_000

/** "at 5:00 PM" today, else the day and time. */
export function resetLabel(resetsAt: string, now = new Date()): string {
  const at = new Date(resetsAt)
  const time = at.toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'})
  if (at.toDateString() === now.toDateString()) return I18n.t('Resets at %{time}.', {time})
  const day = at.toLocaleDateString(undefined, {weekday: 'short', month: 'short', day: 'numeric'})
  return I18n.t('Resets %{day}, %{time}.', {day, time})
}

function useUsage() {
  const [usage, setUsage] = useState<UsageOverview | null>(null)
  const reload = useCallback(() => {
    fetchUsage()
      .then(setUsage)
      // The runtime being down is the model picker's message, not this banner's.
      .catch(() => setUsage(null))
  }, [])

  useEffect(() => {
    reload()
    const timer = window.setInterval(reload, POLL_MS)
    window.addEventListener('focus', reload)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', reload)
    }
  }, [reload])

  // Check again the moment usage comes back.
  const resetsAt = usage?.limit?.resetsAt
  useEffect(() => {
    if (!resetsAt) return
    const wait = Math.max(Date.parse(resetsAt) - Date.now(), 0) + 5_000
    const timer = window.setTimeout(reload, Math.min(wait, 2 ** 31 - 1))
    return () => window.clearTimeout(timer)
  }, [resetsAt, reload])

  return {usage, reload}
}

export type UsageLimitBannerProps = {
  /** The saved settings after the learner switches to the other provider. */
  onSwitched?: (settings: AgentSettings) => void
}

/**
 * Shown while the faculty's provider is out of usage: when it resets, and,
 * when the other provider is signed in and has usage left, its models.
 */
export function UsageLimitBanner({onSwitched}: UsageLimitBannerProps) {
  const {usage, reload} = useUsage()
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(false)
  if (!usage?.limit) return null

  const {provider, limit, alternative} = usage
  const name = providerName(provider)

  const switchTo = (modelId: string) => {
    if (!alternative || saving) return
    const model = alternative.models.find(m => m.id === modelId)
    setSaving(true)
    saveSelection({provider: alternative.provider, model: modelId, effort: pickEffort(model, null)})
      .then(settings => {
        onSwitched?.(settings)
        reload()
      })
      .catch(() => showFlashError(I18n.t('The faculty model could not be saved.'))())
      .finally(() => setSaving(false))
  }

  return (
    <Alert variant="warning" hasShadow={false} margin="0" data-testid="usage-limit-banner">
      <Flex gap="small" alignItems="start" wrap="wrap">
        {/* The model list sits to the right until the text would get narrower than this. */}
        <Flex.Item shouldGrow shouldShrink size="16rem">
          <Text>
            {I18n.t('%{provider} usage limit reached.', {provider: name})}
            {limit.resetsAt ? ` ${resetLabel(limit.resetsAt)}` : ''}
          </Text>
        </Flex.Item>
        {alternative && (
          // One frame: the toggle, and the models it opens under it at the same width.
          <View as="div" borderWidth="small" borderRadius="medium" background="secondary">
            <BaseButton
              size="small"
              display="block"
              color="secondary"
              withBorder={false}
              withBackground={false}
              themeOverride={hover}
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              renderIcon={<ProviderLogo provider={alternative.provider} size={16} />}
              data-testid="usage-limit-switch"
            >
              <Flex as="span" gap="x-small" alignItems="center">
                <span>{I18n.t('Use a different model')}</span>
                {open ? (
                  <IconArrowOpenUpLine size="x-small" />
                ) : (
                  <IconArrowOpenDownLine size="x-small" />
                )}
              </Flex>
            </BaseButton>
            {open && (
              <View
                as="div"
                role="group"
                aria-label={providerName(alternative.provider)}
                borderWidth="small 0 0"
              >
                {alternative.models.map(m => (
                  <BaseButton
                    key={m.id}
                    size="small"
                    display="block"
                    textAlign="start"
                    color="secondary"
                    withBorder={false}
                    withBackground={false}
                    themeOverride={hover}
                    interaction={saving ? 'disabled' : 'enabled'}
                    renderIcon={<ProviderLogo provider={alternative.provider} size={16} />}
                    onClick={() => switchTo(m.id)}
                    data-testid={`usage-limit-model-${m.id}`}
                  >
                    {m.displayName}
                  </BaseButton>
                ))}
              </View>
            )}
          </View>
        )}
      </Flex>
    </Alert>
  )
}
