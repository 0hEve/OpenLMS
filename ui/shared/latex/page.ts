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

import {hasMath} from './split'

// Rich content and Classic Quiz question, answer and comment text. KaTeX only
// loads on pages where one of these holds LaTeX or an editor equation image.
const CONTENT = [
  '.user_content',
  '.question_text',
  '.answer_text',
  '.answer_html',
  '.answer_match_left_html',
  '.answer_comment_html',
  '.question_comment_html',
  '.quiz_comment',
].join(',')

export function typesetPageMath() {
  const pending = new Set<Element>()
  let scheduled = false

  const flush = async () => {
    scheduled = false
    const elements = [...pending].filter(
      el =>
        el.isConnected &&
        (hasMath(el.textContent || '') || el.querySelector('img.equation_image') !== null),
    )
    pending.clear()
    if (!elements.length) return
    const {typesetElement} = await import('./index')
    elements.forEach(typesetElement)
  }

  const queue = (el: Element) => {
    pending.add(el)
    if (scheduled) return
    scheduled = true
    setTimeout(flush, 0)
  }

  document.querySelectorAll(CONTENT).forEach(queue)
  new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const el = node instanceof Element ? node : node.parentElement
        if (!el) continue
        if (el.closest(CONTENT)) queue(el)
        else el.querySelectorAll(CONTENT).forEach(queue)
      }
    }
  }).observe(document.body, {childList: true, subtree: true})
}
