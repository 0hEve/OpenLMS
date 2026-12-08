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

import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Button} from '@instructure/ui-buttons'
import {Spinner} from '@instructure/ui-spinner'
import {PlanPanel} from './PlanPanel'
import {RichText} from './RichText'
import {isThinking, type OfficeHoursHook} from './useOfficeHours'
import type {Activity, Message} from './types'
import {WidgetView} from './Widgets'
import './officeHours.css'

const I18n = createI18nScope('faculty')

const EXAMPLES = [
  () => I18n.t('Teach me maths'),
  () => I18n.t('Get me through MIT 18.06 Linear Algebra'),
  () => I18n.t('I want to understand machine learning properly'),
  () => I18n.t('Undergraduate physics from my old notes'),
]

/** What the Dean is doing right now: its latest step, from the run's tool calls. */
export function activityLabel(activity: Activity[] = []) {
  const last = [...activity]
    .reverse()
    .find(
      a => (a.type === 'tool.started' || a.type === 'tool.completed') && a.tool !== 'ToolSearch',
    )
  if (!last) return I18n.t('Thinking')
  const tool = last.tool || ''
  const name = tool.replace(/^mcp:[^/]+\//, '')
  if (name === 'office_hours_ask') return I18n.t('Writing a question for you')
  if (name === 'office_hours_update_plan') return I18n.t('Updating your learning plan')
  if (name === 'office_hours_get') return I18n.t('Re-reading our conversation')
  if (name === 'create_course') return I18n.t('Creating a course')
  if (/^mcp:openlms\/(create|update|publish|upload)_/.test(tool))
    return I18n.t('Building your course')
  if (tool.startsWith('mcp:openlms/')) return I18n.t('Working in OpenLMS')
  if (/web_?search/i.test(tool)) return I18n.t('Searching the web')
  if (/web_?fetch/i.test(tool)) return I18n.t('Reading a web page')
  if (/^(Write|Edit|MultiEdit)$/.test(tool)) return I18n.t('Writing in the faculty workspace')
  if (/^(Read|Grep|Glob|LS|shell|Bash)$/.test(tool)) return I18n.t('Reading your material')
  return I18n.t('Thinking')
}

function DeanAvatar() {
  return (
    <div className="oh-avatar" aria-hidden="true">
      D
    </div>
  )
}

function MessageView({
  message,
  disabled,
  onAnswer,
}: {
  message: Message
  disabled: boolean
  onAnswer: (widgetId: string, response: Record<string, unknown>) => void
}) {
  if (message.role === 'learner') {
    return (
      <div className="oh-msg is-learner">
        <div className="oh-bubble">{message.text}</div>
      </div>
    )
  }
  if (message.role === 'system') {
    return (
      <div
        className={`oh-system${message.error ? ' is-error' : ''}`}
        role={message.error ? 'alert' : undefined}
      >
        {message.text}
      </div>
    )
  }
  return (
    <div className="oh-msg is-dean">
      <DeanAvatar />
      <div className="oh-msg-body">
        <div className="oh-who">{I18n.t('Dean of Faculty')}</div>
        {message.text && (
          <div className="oh-bubble">
            <RichText text={message.text} />
          </div>
        )}
        {message.widgets?.map(w => (
          <WidgetView key={w.id} widget={w} disabled={disabled} onAnswer={r => onAnswer(w.id, r)} />
        ))}
      </div>
    </div>
  )
}

export function OfficeHours({hook}: {hook: OfficeHoursHook}) {
  const {state, loading, sending, error, send, answer, retry, cancel, reset} = hook
  const [draft, setDraft] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const thinking = isThinking(state)
  const busy = thinking || sending
  const messages = state?.messages ?? []
  const live = state?.activity?.filter(a => a.type === 'message' && a.text).at(-1)?.text
  const lastLearner = [...messages].reverse().find(m => m.role !== 'system')?.role === 'learner'
  const failed = !busy && lastLearner && messages.at(-1)?.role === 'system'

  useLayoutEffect(() => {
    const el = log.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, thinking, live])

  useEffect(() => {
    if (!busy) document.getElementById('office-hours-input')?.focus()
  }, [busy])

  const submit = async (text: string) => {
    const value = text.trim()
    if (!value || busy) return
    setDraft('')
    if (!(await send(value))) setDraft(value)
  }

  if (loading && !state) {
    return (
      <div className="oh-loading">
        <Spinner renderTitle={I18n.t('Loading office hours')} size="small" />
      </div>
    )
  }

  return (
    <div className="oh-grid" data-testid="office-hours">
      <section className="oh-chat" aria-label={I18n.t('Office hours with the Dean')}>
        <div className="oh-chat-head">
          <div>
            <h2>{I18n.t('Office hours')}</h2>
            <span className="oh-muted">
              {I18n.t(
                'Tell the Dean what you want to learn. It plans every course from where you are to your goal.',
              )}
            </span>
          </div>
          {messages.length > 0 && (
            <Button
              size="small"
              withBackground={false}
              interaction={sending ? 'disabled' : 'enabled'}
              onClick={() => {
                // eslint-disable-next-line no-alert
                if (window.confirm(I18n.t('Start over? This conversation and plan are archived.')))
                  reset()
              }}
            >
              {I18n.t('Start over')}
            </Button>
          )}
        </div>
        <div className="oh-log" ref={log} aria-live="polite">
          {messages.length === 0 && (
            <div className="oh-msg is-dean">
              <DeanAvatar />
              <div className="oh-msg-body">
                <div className="oh-who">{I18n.t('Dean of Faculty')}</div>
                <div className="oh-bubble">
                  {I18n.t(
                    'Welcome to the Faculty. Tell me what you want to learn, as broad or as specific as you like. If there is a course, syllabus or folder of notes you want to build on, mention it.',
                  )}
                </div>
              </div>
            </div>
          )}
          {messages.map(m => (
            <MessageView key={m.id} message={m} disabled={busy} onAnswer={answer} />
          ))}
          {thinking && (
            <div className="oh-msg is-dean" data-testid="dean-thinking">
              <DeanAvatar />
              <div className="oh-msg-body">
                <div className="oh-who">{I18n.t('Dean of Faculty')}</div>
                {live && (
                  <div className="oh-bubble">
                    <RichText text={live} />
                  </div>
                )}
                <div className="oh-thinking">
                  <span className="oh-dots" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                  {activityLabel(state?.activity)}
                  <button type="button" className="oh-link" onClick={cancel}>
                    {I18n.t('Stop')}
                  </button>
                </div>
              </div>
            </div>
          )}
          {failed && (
            <div className="oh-retry">
              <Button size="small" onClick={retry}>
                {I18n.t('Try again')}
              </Button>
            </div>
          )}
        </div>
        {error && !state?.messages.at(-1)?.error && (
          <div className="oh-system is-error" role="alert">
            {error.message}
          </div>
        )}
        {messages.length === 0 && (
          <div className="oh-suggest">
            {EXAMPLES.map(e => (
              <button
                key={e()}
                type="button"
                className="oh-chip"
                disabled={busy}
                onClick={() => submit(e())}
              >
                {e()}
              </button>
            ))}
          </div>
        )}
        <form
          className="oh-compose"
          onSubmit={e => {
            e.preventDefault()
            submit(draft)
          }}
        >
          <textarea
            id="office-hours-input"
            className="oh-input"
            rows={1}
            value={draft}
            disabled={busy}
            aria-label={I18n.t('Message the Dean')}
            placeholder={
              messages.length
                ? I18n.t('Ask the Dean anything, or tell it something about you')
                : I18n.t('I want to learn…')
            }
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                submit(draft)
              }
            }}
          />
          <Button
            type="submit"
            color="primary"
            interaction={busy || !draft.trim() ? 'disabled' : 'enabled'}
          >
            {I18n.t('Send')}
          </Button>
        </form>
      </section>
      {state && <PlanPanel plan={state.plan} />}
    </div>
  )
}
