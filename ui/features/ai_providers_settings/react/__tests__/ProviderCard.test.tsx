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
import {overviewFixture} from '@canvas/ai-providers/__fixtures__/overview'
import {ProviderCard} from '../ProviderCard'

const requests: {method: string; path: string; body: unknown}[] = []
const record = async (request: Request) => {
  const text = await request.text()
  requests.push({
    method: request.method,
    path: new URL(request.url).pathname,
    body: text ? JSON.parse(text) : null,
  })
}

const server = setupServer(
  http.patch('/faculty/agents/settings', async ({request}) => {
    await record(request)
    return HttpResponse.json(overviewFixture().settings)
  }),
  http.post('/faculty/agents/providers/:provider/logout', async ({request}) => {
    await record(request)
    return HttpResponse.json({ok: true})
  }),
  http.post('/faculty/agents/providers/:provider/login', async ({request}) => {
    await record(request)
    return HttpResponse.json({
      flowId: 'flow1',
      method: 'deviceCode',
      phase: 'waiting',
      userCode: 'ABCD-1234',
    })
  }),
)

const [openai, anthropic] = overviewFixture().providers

describe('ProviderCard', () => {
  beforeAll(() => server.listen())
  afterAll(() => server.close())
  afterEach(() => {
    server.resetHandlers()
    requests.length = 0
    cleanup()
  })

  it('shows a connected account and signs out', async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    render(<ProviderCard provider={anthropic} onChanged={onChanged} onSettings={vi.fn()} />)
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.getByText('Claude Pro · learner@example.com')).toBeInTheDocument()
    expect(screen.getByText(/Claude Agent SDK · version 2\.1\.0/)).toBeInTheDocument()
    await user.click(screen.getByTestId('signout-anthropic'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(requests[0].path).toBe('/faculty/agents/providers/anthropic/logout')
  })

  it('saves the models the faculty may use', async () => {
    const user = userEvent.setup()
    const onSettings = vi.fn()
    render(<ProviderCard provider={openai} onChanged={vi.fn()} onSettings={onSettings} />)
    await user.click(screen.getByText('GPT-A'))
    await waitFor(() => expect(onSettings).toHaveBeenCalled())
    expect(requests[0].body).toEqual({providers: {openai: {enabled_models: ['gpt-b', 'gpt-a']}}})
  })

  it('keeps both of two quick model toggles, saved in click order', async () => {
    const user = userEvent.setup()
    server.use(
      http.patch('/faculty/agents/settings', async ({request}) => {
        await record(request)
        await new Promise(resolve => setTimeout(resolve, 50))
        return HttpResponse.json(overviewFixture().settings)
      }),
    )
    render(<ProviderCard provider={openai} onChanged={vi.fn()} onSettings={vi.fn()} />)
    await user.click(screen.getByText('GPT-A'))
    await user.click(screen.getByText('GPT-B'))
    await waitFor(() => expect(requests).toHaveLength(2))
    expect(requests.map(r => r.body)).toEqual([
      {providers: {openai: {enabled_models: ['gpt-b', 'gpt-a']}}},
      {providers: {openai: {enabled_models: ['gpt-a']}}},
    ])
  })

  it('offers sign-in when not connected and shows a device code', async () => {
    const user = userEvent.setup()
    render(<ProviderCard provider={openai} onChanged={vi.fn()} onSettings={vi.fn()} />)
    expect(screen.getByText('Not connected')).toBeInTheDocument()
    await user.click(screen.getByTestId('signin-openai-deviceCode'))
    expect(await screen.findByTestId('device-code')).toHaveTextContent('ABCD-1234')
    expect(requests[0].body).toEqual({method: 'deviceCode'})
  })

  it('stores an API key', async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    render(<ProviderCard provider={openai} onChanged={onChanged} onSettings={vi.fn()} />)
    await user.click(screen.getByTestId('signin-openai-apiKey'))
    await user.type(screen.getByLabelText('OpenAI API key'), 'sk-test')
    await user.click(screen.getByRole('button', {name: 'Save key'}))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(requests[0].body).toEqual({method: 'apiKey', api_key: 'sk-test'})
  })
})
