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

import {render} from '@testing-library/react'
import {RichText} from '../RichText'

describe('RichText', () => {
  it('renders LaTeX without reading its underscores as Markdown', () => {
    const {container} = render(
      <RichText
        text={
          '**Q3.** Which is true of \\(f(x) = \\frac{1}{1+e^{-x}}\\) for x_1 and \\(x_1 * y_2\\)?\n\n\\[\n\\sum_{i=1}^n i\n\\]'
        }
      />,
    )
    const tex = [...container.querySelectorAll('annotation')].map(a => a.textContent)
    expect(tex).toEqual(['f(x) = \\frac{1}{1+e^{-x}}', 'x_1 * y_2', '\\sum_{i=1}^n i'])
    expect(container.querySelector('strong')?.textContent).toBe('Q3.')
    expect(container.querySelector('em')).toBeNull()
    expect(container.querySelector('.katex-display')).not.toBeNull()
  })
})
