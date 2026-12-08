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
import {
  answerWidget,
  cancelTurn,
  fetchOfficeHours,
  OfficeHoursError,
  resetOfficeHours,
  retryTurn,
  sendText,
} from './api'
import type {OfficeHoursState, WidgetResponse} from './types'

const POLL_MS = 1200

export function isThinking(state: OfficeHoursState | null) {
  return !!state?.run && ['queued', 'running'].includes(state.run.status)
}

export type OfficeHoursHook = {
  state: OfficeHoursState | null
  loading: boolean
  sending: boolean
  error: OfficeHoursError | Error | null
  send: (text: string) => Promise<boolean>
  answer: (widgetId: string, response: WidgetResponse) => Promise<boolean>
  retry: () => Promise<void>
  cancel: () => Promise<void>
  reset: () => Promise<void>
}

/** Office hours state, polled while the Dean is answering. */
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
    run(fetchOfficeHours).finally(() => setLoading(false))
  }, [run])

  // While a turn runs, poll: Rails syncs the run from the agent runtime and
  // returns its live activity, then the Dean's reply once it finishes.
  // Each answer schedules the next poll; a failed poll (web server restarting)
  // bumps `misses` so polling backs off and keeps going instead of stalling.
  const [misses, setMisses] = useState(0)
  useEffect(() => {
    if (!isThinking(state)) return
    const timer = setTimeout(
      async () => {
        const ok = await run(fetchOfficeHours)
        setMisses(m => (ok ? 0 : m + 1))
      },
      POLL_MS * Math.min(2 ** misses, 8),
    )
    return () => clearTimeout(timer)
  }, [state, misses, run])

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
    send: text => act(() => sendText(text)),
    answer: (widgetId, response) => act(() => answerWidget(widgetId, response)),
    retry: async () => {
      await act(retryTurn)
    },
    cancel: async () => {
      await act(cancelTurn)
    },
    reset: async () => {
      await act(resetOfficeHours)
    },
  }
}
