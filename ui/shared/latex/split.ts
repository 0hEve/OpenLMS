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

// Finds LaTeX in text: \[…\] and $$…$$ for display maths, \(…\) and $…$ inline.
// A single $ only opens maths when a non-space follows it and closes before a
// non-digit, so prices like "$5 and $10" stay text. This file has no KaTeX
// import, so pages can check for maths without loading it.

export type MathPart = {tex: string; display: boolean}
export type Segment = string | MathPart

const MATH =
  /\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=\S)\$(?!\d)/g

// Code spans are matched first and kept as text, so `$HOME` is never maths.
const MATH_OR_CODE = new RegExp(`(\`[^\`\\n]*\`)|${MATH.source}`, 'g')

export const MAY_HAVE_MATH = /\\\(|\\\[|\$/

export function splitMath(text: string, {skipCode = false} = {}): Segment[] {
  if (!MAY_HAVE_MATH.test(text)) return [text]
  const out: Segment[] = []
  let last = 0
  for (const match of text.matchAll(skipCode ? MATH_OR_CODE : MATH)) {
    const groups = skipCode ? match.slice(2) : match.slice(1)
    if (skipCode && match[1]) continue
    const at = match.index ?? 0
    const [bracket, dollars, paren, dollar] = groups
    const tex = (bracket ?? dollars ?? paren ?? dollar ?? '').trim()
    if (!tex) continue
    if (at > last) out.push(text.slice(last, at))
    out.push({tex, display: bracket !== undefined || dollars !== undefined})
    last = at + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export const hasMath = (text: string) => splitMath(text).some(s => typeof s !== 'string')
