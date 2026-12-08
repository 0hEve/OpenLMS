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

import {cleanup, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {http, HttpResponse} from 'msw'
import {setupServer} from 'msw/node'
import type {OverviewState, Selection} from '@canvas/ai-providers'
import {overviewFixture} from '@canvas/ai-providers/__fixtures__/overview'
import {ModelPicker} from '../ModelPicker'

const saved: Selection[] = []
const server = setupServer(
  http.patch('/faculty/agents/settings', async ({request}) => {
    const body = (await request.json()) as {selection: Selection}
    saved.push(body.selection)
    return HttpResponse.json({...overviewFixture().settings, selection: body.selection})
  }),
)

function state(overrides: Partial<OverviewState> = {}): OverviewState {
  return {
    overview: overviewFixture(),
    loading: false,
    error: null,
    reload: vi.fn(),
    applySettings: vi.fn(),
    ...overrides,
  }
}

describe('ModelPicker', () => {
  beforeAll(() => server.listen())
  afterAll(() => server.close())
  afterEach(() => {
    server.resetHandlers()
    saved.length = 0
    cleanup()
  })

  it('shows the model and effort in use', () => {
    render(<ModelPicker state={state()} />)
    expect(screen.getByTestId('faculty-model-indicator')).toHaveTextContent('CLAUDE-OPUS-5-5 · Max')
  })

  it('lists only enabled models and saves a new effort', async () => {
    const user = userEvent.setup()
    const s = state()
    render(<ModelPicker state={s} />)
    await user.click(screen.getByTestId('faculty-model-indicator'))
    expect(screen.getByTestId('faculty-provider-openai')).toBeInTheDocument()
    expect(screen.getByTestId('faculty-model-claude-haiku-5-5')).toBeInTheDocument()
    await user.click(screen.getByTestId('faculty-effort-low'))
    await waitFor(() => expect(s.applySettings).toHaveBeenCalled())
    expect(saved).toEqual([{provider: 'anthropic', model: 'claude-opus-5-5', effort: 'low'}])
  })

  it('switches provider to its first enabled model', async () => {
    const user = userEvent.setup()
    render(<ModelPicker state={state()} />)
    await user.click(screen.getByTestId('faculty-model-indicator'))
    await user.click(screen.getByTestId('faculty-provider-openai'))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual({provider: 'openai', model: 'gpt-b', effort: 'high'})
  })

  it('links to settings when the runtime is offline', () => {
    const error = Object.assign(new Error('offline'), {runtimeUnavailable: true})
    render(<ModelPicker state={state({overview: null, error})} />)
    expect(screen.getByTestId('faculty-model-offline')).toHaveTextContent('AI faculty offline')
  })
})
