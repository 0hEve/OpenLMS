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

import doFetchApi, {FetchApiError} from '@canvas/do-fetch-api-effect'
import type {OfficeHoursState, WidgetResponse} from './types'

const BASE = '/faculty/office_hours'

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
      let message = error.message
      let code: string | undefined
      let state: OfficeHoursState | undefined
      try {
        const parsed = await error.response.json()
        message = parsed.error || message
        code = parsed.code
        state = parsed.state
      } catch {
        // keep the generic message
      }
      throw new OfficeHoursError(message, error.response.status, code, state)
    }
    throw error
  }
}

export const fetchOfficeHours = () => call('')
export const sendText = (text: string) => call('/messages', 'POST', {text})
export const answerWidget = (widgetId: string, response: WidgetResponse) =>
  call('/messages', 'POST', {widget_id: widgetId, response})
export const retryTurn = () => call('/retry', 'POST')
export const cancelTurn = () => call('/cancel', 'POST')
export const resetOfficeHours = () => call('', 'DELETE')
