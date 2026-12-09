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

import {accountLine, findModel, pickEffort, resolveSelection} from '../labels'
import {model, overviewFixture} from '../__fixtures__/overview'

describe('resolveSelection', () => {
  it('keeps a saved selection that is still enabled', () => {
    const r = resolveSelection(overviewFixture())
    expect(r.provider?.id).toBe('anthropic')
    expect(r.model?.id).toBe('claude-opus-5-5')
    expect(r.effort).toBe('max')
  })

  it('falls back to the first enabled model and a supported effort', () => {
    const r = resolveSelection(overviewFixture(), {
      provider: 'openai',
      model: 'gpt-a',
      effort: 'max',
    })
    expect(r.model?.id).toBe('gpt-b')
    expect(r.effort).toBe('high')
  })

  it('has no effort for a model without effort levels', () => {
    const r = resolveSelection(overviewFixture(), {
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      effort: 'high',
    })
    expect(r.effort).toBeNull()
  })
})

describe('pickEffort', () => {
  it('uses the default effort when high is not offered', () => {
    expect(pickEffort(model('m', ['minimal', 'low']), 'max')).toBe('minimal')
  })
})

describe('accountLine', () => {
  it('describes a subscription sign-in', () => {
    const anthropic = overviewFixture().providers[1]
    expect(accountLine(anthropic)).toBe('Claude Pro · learner@example.com')
  })

  it('describes an API key', () => {
    const anthropic = overviewFixture().providers[1]
    anthropic.auth = {status: 'authenticated', method: 'apiKey', keyHint: '…abcd'}
    expect(accountLine(anthropic)).toBe('API key ending abcd')
  })

  it('is empty when signed out', () => {
    expect(accountLine(overviewFixture().providers[0])).toBeNull()
  })
})

describe('findModel', () => {
  const aliases = [
    {...model('opus'), displayName: 'Opus 5.5'},
    {...model('haiku'), displayName: 'Haiku 5.5'},
  ]

  it('finds the same id, else the listed model of its family', () => {
    expect(findModel(aliases, 'haiku')?.id).toBe('haiku')
    expect(findModel(aliases, 'claude-opus-5-5')?.id).toBe('opus')
    expect(findModel(aliases, 'claude-sonnet-5-5')).toBeUndefined()
    expect(findModel(aliases, null)).toBeUndefined()
  })
})
