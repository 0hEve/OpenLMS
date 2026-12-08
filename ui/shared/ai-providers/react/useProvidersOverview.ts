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

import {useCallback, useEffect, useRef, useState} from 'react'
import {AgentRuntimeError, fetchProviders} from '../api'
import type {AgentSettings, ProvidersOverview} from '../types'

export type OverviewState = {
  overview: ProvidersOverview | null
  loading: boolean
  error: AgentRuntimeError | Error | null
  reload: (opts?: {fresh?: boolean}) => Promise<void>
  applySettings: (settings: AgentSettings) => void
}

/** Providers, their sign-in state and models, plus the saved selection. */
export function useProvidersOverview(): OverviewState {
  const [overview, setOverview] = useState<ProvidersOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<AgentRuntimeError | Error | null>(null)
  const latest = useRef(0)

  const reload = useCallback(async ({fresh = false}: {fresh?: boolean} = {}) => {
    const request = ++latest.current
    setLoading(true)
    try {
      const next = await fetchProviders({fresh})
      if (request !== latest.current) return
      setOverview(next)
      setError(null)
    } catch (e) {
      if (request !== latest.current) return
      setError(e as Error)
    } finally {
      if (request === latest.current) setLoading(false)
    }
  }, [])

  // Settings writes return the new settings; enabled lists follow from them.
  const applySettings = useCallback((settings: AgentSettings) => {
    setOverview(current => {
      if (!current) return current
      return {
        settings,
        providers: current.providers.map(p => {
          const chosen = settings.providers[p.id]?.enabledModels
          return Array.isArray(chosen)
            ? {...p, enabledModels: p.models.filter(m => chosen.includes(m.id)).map(m => m.id)}
            : p
        }),
      }
    })
  }, [])

  useEffect(() => {
    reload()
  }, [reload])

  return {overview, loading, error, reload, applySettings}
}
