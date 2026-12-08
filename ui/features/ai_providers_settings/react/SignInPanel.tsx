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

import {useEffect, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Alert} from '@instructure/ui-alerts'
import {Button} from '@instructure/ui-buttons'
import {Flex} from '@instructure/ui-flex'
import {Link} from '@instructure/ui-link'
import {Spinner} from '@instructure/ui-spinner'
import {Text} from '@instructure/ui-text'
import {TextInput} from '@instructure/ui-text-input'
import {View} from '@instructure/ui-view'
import {
  cancelLogin,
  getLogin,
  startLogin,
  submitLoginCode,
  type LoginFlow,
  type LoginMethod,
  type ProviderId,
} from '@canvas/ai-providers'

const I18n = createI18nScope('ai_providers')

const POLL_MS = 2000

export type SignInPanelProps = {
  provider: ProviderId
  onSignedIn: () => void
}

type Option = {method: LoginMethod; label: string; primary?: boolean}

function options(provider: ProviderId): Option[] {
  return provider === 'openai'
    ? [
        {method: 'chatgpt', label: I18n.t('Sign in with ChatGPT'), primary: true},
        {method: 'deviceCode', label: I18n.t('Use a device code')},
        {method: 'apiKey', label: I18n.t('Use an API key')},
      ]
    : [
        {method: 'claudeai', label: I18n.t('Sign in with Claude'), primary: true},
        {method: 'console', label: I18n.t('Use Anthropic Console')},
        {method: 'apiKey', label: I18n.t('Use an API key')},
      ]
}

/** Links an OpenAI or Anthropic account through the provider's own sign-in. */
export function SignInPanel({provider, onSignedIn}: SignInPanelProps) {
  const [flow, setFlow] = useState<LoginFlow | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [apiKeyMode, setApiKeyMode] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [code, setCode] = useState('')

  // Poll a browser sign-in until the provider's CLI reports the result. Keyed
  // on the flow id, and an answer that lands after Cancel or a new flow is dropped.
  const waitingFlowId = flow?.phase === 'waiting' ? flow.flowId : null
  useEffect(() => {
    if (!waitingFlowId) return undefined
    let cancelled = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const next = await getLogin(provider, waitingFlowId)
        if (cancelled) return
        if (next.phase === 'waiting') {
          setFlow(current => (current?.flowId === waitingFlowId ? {...current, ...next} : current))
          timer = window.setTimeout(poll, POLL_MS)
          return
        }
        setFlow(null)
        if (next.phase === 'succeeded') onSignedIn()
        else if (next.phase !== 'cancelled')
          setError(next.error || I18n.t('Sign-in did not finish.'))
      } catch (e) {
        if (cancelled) return
        setError((e as Error).message)
        setFlow(null)
      }
    }
    timer = window.setTimeout(poll, POLL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [waitingFlowId, provider, onSignedIn])

  const begin = async (method: LoginMethod) => {
    if (method === 'apiKey') {
      setApiKeyMode(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const started = await startLogin(provider, method)
      setFlow(started)
      if (started.authUrl) window.open(started.authUrl, '_blank', 'noopener')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const saveKey = async () => {
    setBusy(true)
    setError(null)
    try {
      await startLogin(provider, 'apiKey', apiKey)
      setApiKey('')
      setApiKeyMode(false)
      onSignedIn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const sendCode = async () => {
    if (!flow) return
    setBusy(true)
    setError(null)
    try {
      setFlow(await submitLoginCode(provider, flow.flowId, code))
      setCode('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    await cancelLogin(provider).catch(() => {})
    setFlow(null)
    setApiKeyMode(false)
    setError(null)
  }

  const waiting = flow?.phase === 'waiting'

  return (
    <View as="div" margin="small 0 0">
      {error && (
        <Alert variant="error" margin="0 0 small" hasShadow={false}>
          {error}
        </Alert>
      )}

      {!waiting && !apiKeyMode && (
        <Flex gap="small" wrap="wrap">
          {options(provider).map(o => (
            <Button
              key={o.method}
              color={o.primary ? 'primary' : 'secondary'}
              interaction={busy ? 'disabled' : 'enabled'}
              onClick={() => begin(o.method)}
              data-testid={`signin-${provider}-${o.method}`}
            >
              {o.label}
            </Button>
          ))}
        </Flex>
      )}

      {apiKeyMode && (
        <Flex gap="small" alignItems="end" wrap="wrap">
          <Flex.Item shouldGrow shouldShrink>
            <TextInput
              type="password"
              renderLabel={
                provider === 'openai' ? I18n.t('OpenAI API key') : I18n.t('Anthropic API key')
              }
              placeholder={provider === 'openai' ? 'sk-…' : 'sk-ant-…'}
              value={apiKey}
              onChange={(_e, value) => setApiKey(value)}
              autoComplete="off"
            />
          </Flex.Item>
          <Button
            color="primary"
            interaction={busy || !apiKey ? 'disabled' : 'enabled'}
            onClick={saveKey}
          >
            {I18n.t('Save key')}
          </Button>
          <Button onClick={cancel}>{I18n.t('Cancel')}</Button>
        </Flex>
      )}

      {waiting && flow && (
        <View as="div" background="secondary" borderRadius="medium" padding="small">
          <Flex gap="small" alignItems="center" margin="0 0 x-small">
            <Spinner size="x-small" renderTitle={I18n.t('Waiting for sign-in')} />
            <Text weight="bold">{I18n.t('Finish signing in in your browser')}</Text>
          </Flex>
          {flow.authUrl && (
            <Text as="p" size="small">
              {I18n.t('If no browser window opened,')}{' '}
              <Link href={flow.authUrl} target="_blank" rel="noopener noreferrer">
                {I18n.t('open the sign-in page')}
              </Link>
              .
            </Text>
          )}
          {flow.userCode && (
            <Text as="p" size="small">
              {I18n.t('Enter this code on the page:')}{' '}
              <Text weight="bold" data-testid="device-code">
                {flow.userCode}
              </Text>
            </Text>
          )}
          {flow.needsCode && !flow.codeSent && (
            <Flex gap="small" alignItems="end" wrap="wrap" margin="small 0 0">
              <Flex.Item shouldGrow shouldShrink>
                <TextInput
                  renderLabel={I18n.t('Code from Claude’s page')}
                  messages={[
                    {
                      type: 'hint',
                      text: I18n.t(
                        'After you authorize, Claude shows a code. Paste it here, or wait if the page says you can close it.',
                      ),
                    },
                  ]}
                  value={code}
                  onChange={(_e, value) => setCode(value)}
                  autoComplete="off"
                />
              </Flex.Item>
              <Button
                color="primary"
                interaction={busy || !code ? 'disabled' : 'enabled'}
                onClick={sendCode}
              >
                {I18n.t('Submit code')}
              </Button>
            </Flex>
          )}
          <View as="div" margin="small 0 0">
            <Button size="small" onClick={cancel}>
              {I18n.t('Cancel sign-in')}
            </Button>
          </View>
        </View>
      )}
    </View>
  )
}
