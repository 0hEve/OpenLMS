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

import katex from 'katex'
import 'katex/dist/katex.min.css'
import {hasMath, type MathPart, splitMath} from './split'

export {splitMath, hasMath, type MathPart, type Segment} from './split'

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

const mathSpan = (part: MathPart) => {
  const el = document.createElement('span')
  el.className = 'latex'
  el.innerHTML = renderTex(part)
  return el
}

/** Replaces LaTeX in the text nodes and equation images under root with KaTeX output. */
export function typesetElement(root: Element) {
  root.querySelectorAll('img.equation_image[data-equation-content]').forEach(img => {
    if (img.closest(SKIP)) return
    img.replaceWith(
      mathSpan({tex: img.getAttribute('data-equation-content') || '', display: false}),
    )
  })
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const found: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text
    if (text.parentElement?.closest(SKIP)) continue
    if (hasMath(text.data)) found.push(text)
  }
  for (const text of found) {
    const frag = document.createDocumentFragment()
    for (const s of splitMath(text.data)) {
      if (typeof s === 'string') {
        frag.appendChild(document.createTextNode(s))
        continue
      }
      frag.appendChild(mathSpan(s))
    }
    text.replaceWith(frag)
  }
}
