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
import type {OfficeHoursState, WidgetResponse} from './types'

const BASE = '/faculty/office_hours'
const ACTIVE_POLL_MS = 1200
const BACKGROUND_POLL_MS = 5000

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

async function call(path: string, method = 'GET', body?: object): Promise<OfficeHoursState> {
  try {
    const {json} = await doFetchApi<OfficeHoursState>({path: `${BASE}${path}`, method, body})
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
  state: OfficeHoursState | null
  loading: boolean
  sending: boolean
  error: OfficeHoursError | Error | null
  send: (text: string) => Promise<boolean>
  answer: (widgetId: string, response: WidgetResponse) => Promise<boolean>
  retry: () => Promise<void>
  cancel: () => Promise<void>
}

export function useOfficeHours(): OfficeHoursHook {
  const [state, setState] = useState<OfficeHoursState | null>(null)
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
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
    run(() => call('')).finally(() => setLoading(false))
  }, [run])

  const [misses, setMisses] = useState(0)
  const thinking = isThinking(state)
  const background = hasActiveAssignments(state)

  useEffect(() => {
    if (!thinking && !background) return undefined
    const timer = setTimeout(
      async () => {
        const ok = await run(() => call(''))
        setMisses(m => (ok ? 0 : m + 1))
      },
      (thinking ? ACTIVE_POLL_MS : BACKGROUND_POLL_MS) * Math.min(2 ** misses, 8),
    )
    return () => clearTimeout(timer)
  }, [state, thinking, background, misses, run])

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

  return {
    state,
    loading,
    sending,
    error,
    send: text => act(() => call('/messages', 'POST', {text})),
    answer: (widgetId, response) =>
      act(() => call('/messages', 'POST', {widget_id: widgetId, response})),
    retry: async () => {
      await act(() => call('/retry', 'POST'))
    },
    cancel: async () => {
      await act(() => call('/cancel', 'POST'))
    },
  }
}
