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

// LaTeX maths rendered locally with KaTeX (bundled fonts, no CDN).

// @ts-expect-error katex ships no types
import katex from 'katex'
import 'katex/dist/katex.min.css'
import {hasMath, type MathPart, splitMath} from './split'

export {splitMath, type MathPart} from './split'

// KaTeX escapes the source and, with trust off, refuses \href, \url and raw
// HTML, so its output is safe to insert. Bad LaTeX shows as red source text.
export function renderTex({tex, display}: MathPart): string {
  return katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    output: 'htmlAndMathml',
  })
}

// A span either way, so maths can sit inside <p>; KaTeX's display output is
// itself a block.
export function MathTex({part}: {part: MathPart}) {
  return <span className="latex" dangerouslySetInnerHTML={{__html: renderTex(part)}} />
}

/** Plain text with any LaTeX in it rendered as maths. */
export function MathText({text}: {text: string}) {
  return (
    <>
      {splitMath(text).map((s, i) =>
        typeof s === 'string' ? s : <MathTex key={i} part={{...s, display: false}} />,
      )}
    </>
  )
}

const SKIP =
  'script,style,textarea,pre,code,kbd,samp,.katex,.mathjax_ignore,[contenteditable="true"],.RceHtmlEditor'

/** Replaces LaTeX in the text nodes under root with KaTeX output. */
export function typesetElement(root: Element) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.parentElement?.closest(SKIP) && hasMath(n.textContent || '')) found.push(n as Text)
  }
  for (const text of found) {
    const parts = splitMath(text.data).map(s => {
      if (typeof s === 'string') return s
      const el = document.createElement('span')
      el.className = 'latex'
      el.innerHTML = renderTex(s)
      return el
    })
    text.replaceWith(...parts)
  }
}
