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
import type {Selection, UsageOverview} from '@canvas/ai-providers'
import {overviewFixture} from '@canvas/ai-providers/__fixtures__/overview'
import {resetLabel, UsageLimitBanner} from '../UsageLimitBanner'

const RESETS = '2026-12-10T17:00:00.000Z'
let usage: UsageOverview
const saved: Selection[] = []
const server = setupServer(
  http.get('/faculty/agents/usage', () => HttpResponse.json(usage)),
  http.patch('/faculty/agents/settings', async ({request}) => {
    const body = (await request.json()) as {selection: Selection}
    saved.push(body.selection)
    usage = {provider: body.selection.provider, limit: null, alternative: null}
    return HttpResponse.json({...overviewFixture().settings, selection: body.selection})
  }),
)

const sol = {
  id: 'gpt-sol',
  displayName: 'GPT Sol',
  description: '',
  efforts: ['low', 'high'],
  defaultEffort: 'low',
  isDefault: false,
}

describe('UsageLimitBanner', () => {
  beforeAll(() => server.listen())
  afterAll(() => server.close())
  afterEach(() => {
    saved.length = 0
    cleanup()
  })

  it('shows nothing while the faculty has usage', async () => {
    usage = {provider: 'anthropic', limit: null, alternative: null}
    render(<UsageLimitBanner />)
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(screen.queryByTestId('usage-limit-banner')).toBeNull()
  })

  it('shows when usage resets, and switches to a model of the other provider', async () => {
    usage = {
      provider: 'anthropic',
      limit: {resetsAt: RESETS},
      alternative: {provider: 'openai', models: [sol]},
    }
    const onSwitched = vi.fn()
    const user = userEvent.setup()
    render(<UsageLimitBanner onSwitched={onSwitched} />)

    const banner = await screen.findByTestId('usage-limit-banner')
    expect(banner).toHaveTextContent('Anthropic usage limit reached.')
    expect(banner).toHaveTextContent(resetLabel(RESETS))

    // The models open inside the banner, not in a popup.
    expect(screen.queryByTestId('usage-limit-model-gpt-sol')).toBeNull()
    await user.click(screen.getByTestId('usage-limit-switch'))
    expect(screen.getByTestId('usage-limit-switch')).toHaveAttribute('aria-expanded', 'true')
    expect(banner).toContainElement(screen.getByTestId('usage-limit-model-gpt-sol'))
    await user.click(screen.getByTestId('usage-limit-model-gpt-sol'))
    await waitFor(() => expect(onSwitched).toHaveBeenCalled())
    expect(saved).toEqual([{provider: 'openai', model: 'gpt-sol', effort: 'high'}])
    await waitFor(() => expect(screen.queryByTestId('usage-limit-banner')).toBeNull())
  })

  it('offers no other model when the other provider has no usage either', async () => {
    usage = {provider: 'openai', limit: {resetsAt: RESETS}, alternative: null}
    render(<UsageLimitBanner />)
    expect(await screen.findByTestId('usage-limit-banner')).toHaveTextContent(
      'OpenAI usage limit reached.',
    )
    expect(screen.queryByTestId('usage-limit-switch')).toBeNull()
  })

  it('names the day when usage comes back after today', () => {
    const now = new Date('2026-12-10T09:00:00')
    expect(resetLabel('2026-12-10T17:30:00', now)).toMatch(/^Resets at /)
    expect(resetLabel('2026-12-12T17:30:00', now)).toMatch(/^Resets \w+, \w+ 12, /)
  })
})
