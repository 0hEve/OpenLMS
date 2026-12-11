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

import {type ReactNode, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {ScreenReaderContent} from '@instructure/ui-a11y-content'
import {Button, CondensedButton} from '@instructure/ui-buttons'
import {IconAddLine, IconArrowOpenDownLine, IconStarSolid} from '@instructure/ui-icons'
import {Menu} from '@instructure/ui-menu'
import {Spinner} from '@instructure/ui-spinner'
import {TextArea} from '@instructure/ui-text-area'
import {AttachmentTray, SentAttachments, useFileDrop} from './Attachments'
import {PlanPanel} from './PlanPanel'
import {RichText} from './RichText'
import {isThinking, type OfficeHoursHook} from './useOfficeHours'
import type {Activity, ChatThread, Message} from './types'
import {WidgetView} from './Widgets'
import './officeHours.css'

const I18n = createI18nScope('faculty')

/** Who the learner talks to: the Dean in office hours, or a course's professor. */
export type ChatAgent = {
  /** The agent that answers in this chat */
  role: 'dean' | 'professor'
  name: string
  heading: string
  /** Accessible names of the chat and its message box */
  chatLabel: string
  inputLabel: string
  welcome: string
  placeholder: string
  firstPlaceholder: string
  examples: string[]
}

const DEAN_NAME = () => I18n.t('Dean of Faculty')

export const dean = (): ChatAgent => ({
  role: 'dean',
  name: DEAN_NAME(),
  heading: I18n.t('Office hours'),
  chatLabel: I18n.t('Office hours with the Dean'),
  inputLabel: I18n.t('Message the Dean'),
  welcome: I18n.t(
    'Welcome to the Faculty. Tell me what you want to learn, check in on how your courses are going, or ask to adjust your schedule — I coordinate with your course professors so everything stays on track.',
  ),
  placeholder: I18n.t('Ask the Dean anything, check on a course, or start a new goal'),
  firstPlaceholder: I18n.t('I want to learn…'),
  examples: [
    I18n.t('Teach me maths'),
    I18n.t('How am I doing across my courses?'),
    I18n.t('Get me through MIT 18.06 Linear Algebra'),
    I18n.t('Adjust my weekly study schedule'),
  ],
})

/** What the Dean is doing right now: uses the latest event's server label when present. */
export function activityLabel(activity: Activity[] = []) {
  const last = [...activity]
    .reverse()
    .find(
      a =>
        a.type === 'status' ||
        ((a.type === 'tool.started' || a.type === 'tool.completed') && a.tool !== 'ToolSearch'),
    )
  if (!last) return I18n.t('Thinking')
  if (last.label) return last.label
  const tool = last.tool || ''
  const name = tool.replace(/^mcp:[^/]+\//, '')
  if (name === 'office_hours_ask') return I18n.t('Writing a question for you')
  if (name === 'office_hours_update_plan') return I18n.t('Updating your learning plan')
  if (name === 'faculty_roster') return I18n.t('Checking in with the faculty…')
  if (name === 'faculty_open_course') return I18n.t('Opening a new course…')
  if (name === 'faculty_close_course') return I18n.t('Closing a course…')
  if (name === 'faculty_coordinate') return I18n.t('Consulting a course professor…')
  if (tool.startsWith('mcp:openlms/')) return I18n.t('Checking OpenLMS')
  if (/web_?search/i.test(tool)) return I18n.t('Searching the web')
  if (/web_?fetch/i.test(tool)) return I18n.t('Reading a web page')
  if (/^(Write|Edit|MultiEdit)$/.test(tool)) return I18n.t('Updating faculty notes')
  if (/^(Read|Grep|Glob|LS|shell|Bash)$/.test(tool)) return I18n.t('Reading your material')
  return I18n.t('Thinking')
}

function Avatar({role}: {role: ChatAgent['role']}) {
  return (
    <div className={`oh-avatar is-${role}`} aria-hidden="true">
      {role === 'dean' ? 'D' : 'P'}
    </div>
  )
}

function MessageView({
  message,
  agent,
  disabled,
  onAnswer,
}: {
  message: Message
  agent: ChatAgent
  disabled: boolean
  onAnswer: (widgetId: string, response: Record<string, unknown>) => void
}) {
  if (message.role === 'learner') {
    return (
      <div className="oh-msg is-learner">
        <div className="oh-msg-body">
          {!!message.attachments?.length && <SentAttachments files={message.attachments} />}
          {message.text && <div className="oh-bubble">{message.text}</div>}
        </div>
      </div>
    )
  }
  if (message.role === 'system') {
    if (message.kind === 'compaction') {
      return (
        <div className="oh-divider" data-testid="compaction-divider">
          <span>{message.text}</span>
        </div>
      )
    }
    return (
      <div
        className={`oh-system${message.error ? ' is-error' : ''}`}
        role={message.error ? 'alert' : undefined}
      >
        {message.text}
      </div>
    )
  }
  // The Dean also speaks in a professor's chat: in the threads where it instructs the professor.
  const role = message.role === 'professor' ? 'professor' : 'dean'
  return (
    <div className="oh-msg is-dean">
      <Avatar role={role} />
      <div className="oh-msg-body">
        <div className="oh-who">{role === agent.role ? agent.name : DEAN_NAME()}</div>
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

/**
 * Top right of the chat: the open thread, the others, and a new one. Main has the star.
 * A professor's chat also lists the threads in which the Dean instructed it.
 */
function ThreadPicker({hook}: {hook: OfficeHoursHook}) {
  const all: ChatThread[] = hook.state?.threads ?? [{id: 'main', title: 'Main'}]
  const threads = all.filter(t => t.kind !== 'dean')
  const deanThreads = all.filter(t => t.kind === 'dean')
  const label = (t: ChatThread) =>
    t.id === 'main' ? (
      <>
        <IconStarSolid size="x-small" /> {I18n.t('Main')}
      </>
    ) : (
      t.title
    )
  const open = all.find(t => t.id === hook.thread)
  return (
    <Menu
      placement="bottom end"
      label={I18n.t('Threads')}
      trigger={
        <Button size="small" data-testid="office-hours-thread-picker">
          <span className="oh-thread">
            {open ? label(open) : (hook.title ?? I18n.t('New thread'))}
          </span>{' '}
          <IconArrowOpenDownLine size="x-small" />
        </Button>
      }
    >
      <Menu.Item onSelect={() => hook.selectThread(null)}>
        <IconAddLine size="x-small" /> {I18n.t('New thread')}
      </Menu.Item>
      <Menu.Separator />
      <Menu.Group
        label={I18n.t('Threads')}
        selected={hook.thread ? [hook.thread] : []}
        onSelect={(_e, [id]) => hook.selectThread(String(id))}
      >
        {threads.map(t => (
          <Menu.Item key={t.id} value={t.id}>
            <span className="oh-thread">{label(t)}</span>
          </Menu.Item>
        ))}
      </Menu.Group>
      {deanThreads.length > 0 && <Menu.Separator />}
      {deanThreads.length > 0 && (
        <Menu.Group
          label={I18n.t('With the Dean')}
          selected={hook.thread ? [hook.thread] : []}
          onSelect={(_e, [id]) => hook.selectThread(String(id))}
        >
          {deanThreads.map(t => (
            <Menu.Item key={t.id} value={t.id}>
              <span className="oh-thread">{t.title}</span>
            </Menu.Item>
          ))}
        </Menu.Group>
      )}
    </Menu>
  )
}

export function OfficeHours({
  hook,
  agent = dean(),
  notice,
}: {
  hook: OfficeHoursHook
  agent?: ChatAgent
  /** Shown just above the message box, such as the usage-limit banner. */
  notice?: ReactNode
}) {
  const {state, loading, sending, error, send, answer, retry, cancel} = hook
  // A thread between the Dean and a professor: the learner reads along.
  const readOnly = !!state?.read_only
  const [draft, setDraft] = useState('')
  const log = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const chat = useRef<HTMLElement>(null)
  const drop = useFileDrop(chat)
  const thinking = isThinking(state)
  const busy = thinking || sending
  const messages = state?.messages ?? []
  const live = state?.activity?.filter(a => a.type === 'message' && a.text).at(-1)?.text
  const lastLearner = [...messages].reverse().find(m => m.role !== 'system')?.role === 'learner'
  // A turn a usage limit paused carries on by itself: no Try again.
  const failed =
    !busy && !readOnly && lastLearner && messages.at(-1)?.role === 'system' && !state?.interrupted

  useLayoutEffect(() => {
    const el = log.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length, thinking, live])

  useEffect(() => {
    if (!busy) composerRef.current?.focus()
  }, [busy])

  const submit = async (text: string, files = drop.files) => {
    const value = text.trim()
    if ((!value && !files.length) || busy) return
    setDraft('')
    drop.setFiles([])
    if (!(await send(value, files))) {
      setDraft(value)
      drop.setFiles(files)
    }
  }

  if (loading && !state) {
    return (
      <div className="oh-loading">
        <Spinner renderTitle={I18n.t('Loading office hours')} size="small" />
      </div>
    )
  }

  return (
    <div className={`oh-grid${state?.plan ? '' : ' is-single'}`} data-testid="office-hours">
      <section
        ref={chat}
        className={`oh-chat${drop.over ? ' is-dropping' : ''}`}
        aria-label={agent.chatLabel}
        {...(readOnly ? {} : drop.handlers)}
      >
        <div className="oh-chat-head">
          <h2>{agent.heading}</h2>
          <ThreadPicker hook={hook} />
        </div>
        <div className="oh-log" ref={log} aria-live="polite">
          {loading && <Spinner renderTitle={I18n.t('Loading thread')} size="x-small" />}
          {messages.length === 0 && !loading && !readOnly && (
            <div className="oh-msg is-dean">
              <Avatar role={agent.role} />
              <div className="oh-msg-body">
                <div className="oh-who">{agent.name}</div>
                <div className="oh-bubble">{agent.welcome}</div>
              </div>
            </div>
          )}
          {messages.map(m => (
            <MessageView key={m.id} message={m} agent={agent} disabled={busy} onAnswer={answer} />
          ))}
          {thinking && (
            <div className="oh-msg is-dean" data-testid="dean-thinking">
              <Avatar role={agent.role} />
              <div className="oh-msg-body">
                <div className="oh-who">{agent.name}</div>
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
                  <span>{activityLabel(state?.activity)}</span>
                  {!readOnly && (
                    <CondensedButton size="small" onClick={cancel}>
                      {I18n.t('Stop')}
                    </CondensedButton>
                  )}
                </div>
              </div>
            </div>
          )}
          {failed && (
            <div className="oh-retry">
              <CondensedButton size="small" onClick={retry}>
                {I18n.t('Try again')}
              </CondensedButton>
            </div>
          )}
        </div>
        {error && !state?.messages.at(-1)?.error && (
          <div className="oh-system is-error" role="alert">
            {error.message}
          </div>
        )}
        {drop.error && (
          <div className="oh-system is-error" role="alert">
            {drop.error}
          </div>
        )}
        {messages.length === 0 && !loading && !readOnly && agent.examples.length > 0 && (
          <div className="oh-suggest">
            {agent.examples.map(e => (
              <Button
                key={e}
                size="small"
                interaction={busy ? 'disabled' : 'enabled'}
                onClick={() => submit(e, [])}
              >
                {e}
              </Button>
            ))}
          </div>
        )}
        {!readOnly && notice && <div className="oh-notice">{notice}</div>}
        {!readOnly && (
          <form
            className="oh-compose"
            onSubmit={e => {
              e.preventDefault()
              submit(draft)
            }}
          >
            <AttachmentTray files={drop.files} onRemove={drop.remove} />
            <div className="oh-compose-row">
              <div className="oh-compose-input">
                <TextArea
                  id="office-hours-input"
                  textareaRef={el => {
                    composerRef.current = el
                  }}
                  label={<ScreenReaderContent>{agent.inputLabel}</ScreenReaderContent>}
                  value={draft}
                  disabled={busy}
                  resize="none"
                  height="2.75rem"
                  placeholder={messages.length ? agent.placeholder : agent.firstPlaceholder}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      submit(draft)
                    }
                  }}
                />
              </div>
              <Button
                type="submit"
                color="primary"
                interaction={busy || (!draft.trim() && !drop.files.length) ? 'disabled' : 'enabled'}
              >
                {I18n.t('Send')}
              </Button>
            </div>
          </form>
        )}
      </section>
      {state?.plan && <PlanPanel plan={state.plan} faculty={state.faculty} />}
    </div>
  )
}
