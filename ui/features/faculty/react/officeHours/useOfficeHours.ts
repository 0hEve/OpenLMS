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
import doFetchApi, {FetchApiError} from '@canvas/do-fetch-api-effect'
import type {Attachment, OfficeHoursState, WidgetResponse} from './types'

const OFFICE_HOURS = '/faculty/office_hours'
const ACTIVE_POLL_MS = 1200
const BACKGROUND_POLL_MS = 5000
// A turn a usage limit paused starts again on its own, maybe hours later.
const PAUSED_POLL_MS = 30_000

export class OfficeHoursError extends Error {
  status: number
  code?: string
  state?: OfficeHoursState

  constructor(message: string, status: number, code?: string, state?: OfficeHoursState) {
    super(message)
    this.status = status
    this.code = code
    this.state = state
  }
}

async function request(
  base: string,
  path: string,
  method = 'GET',
  body?: object,
): Promise<OfficeHoursState> {
  try {
    const {json} = await doFetchApi<OfficeHoursState>({path: `${base}${path}`, method, body})
    return json as OfficeHoursState
  } catch (error) {
    if (error instanceof FetchApiError) {
      let parsed: {error?: string; code?: string; state?: OfficeHoursState} = {}
      try {
        parsed = await error.response.json()
      } catch {}
      throw new OfficeHoursError(
        parsed.error || error.message,
        error.response.status,
        parsed.code,
        parsed.state,
      )
    }
    throw error
  }
}

export const isThinking = (state: OfficeHoursState | null) =>
  !!state?.run && ['starting', 'queued', 'running'].includes(state.run.status)

export const hasActiveAssignments = (state: OfficeHoursState | null) =>
  state?.faculty?.assignments?.some(a => a.status === 'queued' || a.status === 'running') ?? false

export type OfficeHoursHook = {
  /** null while a new thread waits for its first message */
  thread: string | null
  selectThread: (thread: string | null) => void
  /** The new thread's first words, shown until the server lists it */
  title?: string
  state: OfficeHoursState | null
  loading: boolean
  sending: boolean
  error: OfficeHoursError | Error | null
  send: (text: string, attachments?: Attachment[]) => Promise<boolean>
  answer: (widgetId: string, response: WidgetResponse) => Promise<boolean>
  retry: () => Promise<void>
  cancel: () => Promise<void>
}

/**
 * One thread's chat; remount (key) it to switch threads. `base` is the chat's
 * endpoint: office hours with the Dean, or a course's professor.
 */
export function useOfficeHours(
  thread: string | null = 'main',
  onThread: (view: {thread: string | null; seed?: OfficeHoursState}) => void = () => {},
  seed?: OfficeHoursState,
  base = OFFICE_HOURS,
): OfficeHoursHook {
  const q = thread && thread !== 'main' ? `?thread_id=${thread}` : ''
  const call = useCallback(
    (path: string, method?: string, body?: object) => request(base, path, method, body),
    [base],
  )
  // A new thread, or one the server just answered for, needs no first load.
  const fresh = !thread || seed?.thread_id === thread
  const [state, setState] = useState<OfficeHoursState | null>(seed ?? null)
  const [loading, setLoading] = useState(!fresh)
  const [sending, setSending] = useState(false)
  const [title, setTitle] = useState<string>()
  const [error, setError] = useState<OfficeHoursError | Error | null>(null)

  const run = useCallback(async (action: () => Promise<OfficeHoursState>) => {
    try {
      setState(await action())
      setError(null)
      return true
    } catch (e) {
      if (e instanceof OfficeHoursError && e.state) setState(e.state)
      setError(e as Error)
      return false
    }
  }, [])

  useEffect(() => {
    if (!fresh) run(() => call(q)).finally(() => setLoading(false))
  }, [run, call, q, fresh])

  const [misses, setMisses] = useState(0)
  const thinking = isThinking(state)
  const background = hasActiveAssignments(state)
  const naming = state?.threads?.some(t => t.naming)
  const paused = Boolean(state?.interrupted)

  useEffect(() => {
    if (!thread || (!thinking && !background && !naming && !paused)) return undefined
    const every = thinking
      ? ACTIVE_POLL_MS
      : background || naming
        ? BACKGROUND_POLL_MS
        : PAUSED_POLL_MS
    const timer = setTimeout(
      async () => {
        const ok = await run(() => call(q))
        setMisses(m => (ok ? 0 : m + 1))
      },
      every * Math.min(2 ** misses, 8),
    )
    return () => clearTimeout(timer)
  }, [state, thinking, background, naming, paused, misses, run, call, q, thread])

  const act = useCallback(
    async (action: () => Promise<OfficeHoursState>) => {
      setSending(true)
      try {
        return await run(action)
      } finally {
        setSending(false)
      }
    },
    [run],
  )

  // The first message creates the thread, then a fast model names it.
  // A thread started with only files is named after them.
  const startThread = async (text: string, attachments: {path: string}[]) => {
    const names = attachments.map(a => a.path.split('/').pop()).join(', ')
    const words = (text.trim() || names).split(/\s+/)
    setTitle(words.slice(0, 5).join(' ') + (words.length > 5 ? '…' : ''))
    let created: OfficeHoursState | undefined
    const ok = await act(
      async () => (created = await call('/threads', 'POST', {text, attachments})),
    )
    if (created?.thread_id) onThread({thread: created.thread_id, seed: created})
    else setTitle(undefined)
    return ok
  }

  // Keep the plan on screen; the chat empties until the picked thread loads.
  const selectThread = (next: string | null) =>
    onThread({
      thread: next,
      seed: state
        ? {...state, thread_id: undefined, messages: [], run: null, activity: undefined}
        : undefined,
    })

  return {
    thread,
    selectThread,
    title,
    state,
    loading,
    sending,
    error,
    send: (text, files = []) => {
      const attachments = files.map(({path}) => ({path}))
      return thread
        ? act(() => call(`/messages${q}`, 'POST', {text, attachments}))
        : startThread(text, attachments)
    },
    answer: (widgetId, response) =>
      act(() => call(`/messages${q}`, 'POST', {widget_id: widgetId, response})),
    retry: async () => {
      await act(() => call(`/retry${q}`, 'POST'))
    },
    cancel: async () => {
      await act(() => call(`/cancel${q}`, 'POST'))
    },
  }
}
