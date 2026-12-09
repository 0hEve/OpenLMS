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

import {splitMath} from '../split'
import {typesetElement} from '../index'

describe('splitMath', () => {
  it('finds inline and display maths', () => {
    expect(splitMath('f(x) = \\(\\frac{1}{1+e^{-x}}\\) and \\[x^2\\]')).toEqual([
      'f(x) = ',
      {tex: '\\frac{1}{1+e^{-x}}', display: false},
      ' and ',
      {tex: 'x^2', display: true},
    ])
    expect(splitMath('$$a+b$$ then $x_1$')).toEqual([
      {tex: 'a+b', display: true},
      ' then ',
      {tex: 'x_1', display: false},
    ])
  })

  it('leaves prices, escaped dollars and code spans as text', () => {
    expect(splitMath('It costs $5 and $10, or $5-$10.')).toEqual([
      'It costs $5 and $10, or $5-$10.',
    ])
    expect(splitMath('a \\$x\\$ b')).toEqual(['a \\$x\\$ b'])
    expect(splitMath('run `echo $HOME $PATH` now', {skipCode: true})).toEqual([
      'run `echo $HOME $PATH` now',
    ])
  })
})

describe('typesetElement', () => {
  it('renders maths in text but not in code', () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>Is \\(\\sigma(0) = \\tfrac12\\)?</p><code>\\(raw\\)</code>'
    document.body.appendChild(root)
    typesetElement(root)
    expect(root.querySelectorAll('.katex')).toHaveLength(1)
    expect(root.querySelector('annotation')?.textContent).toBe('\\sigma(0) = \\tfrac12')
    expect(root.querySelector('code')?.textContent).toBe('\\(raw\\)')
    typesetElement(root)
    expect(root.querySelectorAll('.katex')).toHaveLength(1)
    root.remove()
  })

  it('never turns agent text into HTML', () => {
    const root = document.createElement('div')
    root.textContent = '\\(<img src=x onerror=alert(1)>\\) \\(\\href{javascript:alert(1)}{x}\\)'
    typesetElement(root)
    expect(root.querySelector('img')).toBeNull()
    expect(root.querySelector('a')).toBeNull()
  })
})

describe('equation images', () => {
  it('renders editor equation images as KaTeX', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<p><img class="equation_image" data-equation-content="x^2 + 1" src="/equation_images/x"></p>'
    typesetElement(root)
    expect(root.querySelector('img')).toBeNull()
    expect(root.querySelector('annotation')?.textContent).toBe('x^2 + 1')
  })
})
