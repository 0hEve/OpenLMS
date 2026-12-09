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

it('splits inline and display maths, leaving prices and code as text', () => {
  expect(splitMath('f = \\(\\frac{1}{x}\\), \\[x^2\\] $$a$$ $x_1$')).toEqual([
    'f = ',
    {tex: '\\frac{1}{x}', display: false},
    ', ',
    {tex: 'x^2', display: true},
    ' ',
    {tex: 'a', display: true},
    ' ',
    {tex: 'x_1', display: false},
  ])
  for (const text of ['It costs $5 and $10, or $5-$10.', 'a \\$x\\$ b', 'run `echo $HOME $PATH`'])
    expect(splitMath(text)).toEqual([text])
})

it('typesets text nodes once, skips code, and never injects HTML', () => {
  const root = document.createElement('div')
  root.innerHTML =
    '<p>Is \\(\\sigma(0) = \\tfrac12\\)?</p><code>\\(raw\\)</code>' +
    '<p>\\(&lt;img src=x onerror=alert(1)&gt;\\) \\(\\href{javascript:alert(1)}{x}\\)</p>'
  typesetElement(root)
  typesetElement(root)
  expect(root.querySelectorAll('.katex')).toHaveLength(3)
  expect(root.querySelector('code')?.textContent).toBe('\\(raw\\)')
  expect(root.querySelector('img, a')).toBeNull()
})
