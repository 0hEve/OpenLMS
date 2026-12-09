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

import {useState} from 'react'
import {cleanup, render, screen, waitFor} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {http, HttpResponse} from 'msw'
import {setupServer} from 'msw/node'
import {overviewFixture} from '@canvas/ai-providers/__fixtures__/overview'
import type {AgentSettings} from '@canvas/ai-providers'
import {DreamingCard} from '../DreamingCard'

// Applies saved settings, as the AI Providers page does.
function Page() {
  const [overview, setOverview] = useState(overviewFixture)
  const apply = (settings: AgentSettings) => setOverview(o => ({...o, settings}))
  return <DreamingCard overview={overview} onSettings={apply} />
}

const saved: unknown[] = []
const server = setupServer(
  http.patch('/faculty/agents/settings', async ({request}) => {
    const body = (await request.json()) as {dreaming: unknown}
    saved.push(body)
    const settings = overviewFixture().settings
    return HttpResponse.json({...settings, dreaming: body.dreaming})
  }),
)

describe('DreamingCard', () => {
  beforeAll(() => server.listen())
  afterAll(() => server.close())
  afterEach(() => {
    server.resetHandlers()
    saved.length = 0
    cleanup()
  })

  it('shows the saved dreaming model and effort', () => {
    render(<DreamingCard overview={overviewFixture()} onSettings={vi.fn()} />)
    expect(screen.getByRole('heading', {name: 'Dreaming'})).toBeInTheDocument()
    expect(screen.getByLabelText('Provider')).toHaveValue('Anthropic')
    expect(screen.getByLabelText('Model')).toHaveValue('CLAUDE-OPUS-5-5')
    expect(screen.getByLabelText('Effort')).toHaveValue('Low')
    expect(screen.getByLabelText('Time')).toHaveValue(
      new Date(2000, 0, 1, 3).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'}),
    )
  })

  it('saves a new dream time', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(screen.getByLabelText('Time'))
    const twoAm = new Date(2000, 0, 1, 2).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    })
    await user.click(await screen.findByRole('option', {name: twoAm}))
    await waitFor(() =>
      expect(saved).toEqual([
        {dreaming: {provider: 'anthropic', model: 'claude-opus-5-5', effort: 'low', hour: 2}},
      ]),
    )
    await waitFor(() => expect(screen.getByLabelText('Time')).toHaveValue(twoAm))
  })

  it('saves a new effort', async () => {
    const user = userEvent.setup()
    const onSettings = vi.fn()
    render(<DreamingCard overview={overviewFixture()} onSettings={onSettings} />)
    await user.click(screen.getByLabelText('Effort'))
    await user.click(await screen.findByRole('option', {name: 'High'}))
    await waitFor(() => expect(onSettings).toHaveBeenCalled())
    expect(saved).toEqual([
      {dreaming: {provider: 'anthropic', model: 'claude-opus-5-5', effort: 'high', hour: 3}},
    ])
  })

  it('offers every listed model, not only the ones enabled for the faculty', async () => {
    const user = userEvent.setup()
    render(<Page />)
    await user.click(screen.getByLabelText('Provider'))
    await user.click(await screen.findByRole('option', {name: 'OpenAI'}))
    // gpt-a is not enabled for the faculty; the first listed model is picked, keeping the effort.
    await waitFor(() =>
      expect(saved).toEqual([
        {dreaming: {provider: 'openai', model: 'gpt-a', effort: 'low', hour: 3}},
      ]),
    )
    await waitFor(() => expect(screen.getByLabelText('Model')).toHaveValue('GPT-A'))
    await user.click(screen.getByLabelText('Model'))
    expect(await screen.findByRole('option', {name: 'GPT-A'})).toBeInTheDocument()
    expect(screen.getByRole('option', {name: 'GPT-B'})).toBeInTheDocument()
  })
})
