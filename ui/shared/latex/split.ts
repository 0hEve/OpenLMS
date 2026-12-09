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

// Finds LaTeX: \[…\] and $$…$$ for display maths, \(…\) and $…$ inline. A single
// $ only opens maths before a non-space and closes before a non-digit, so prices
// like "$5 and $10" stay text. Code spans in backticks are left alone. No KaTeX
// import here, so pages can check for maths without loading it.

export type MathPart = {tex: string; display: boolean}
export type Segment = string | MathPart

const MATH =
  /(`[^`\n]*`)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=\S)\$(?!\d)/g

export function splitMath(text: string): Segment[] {
  const out: Segment[] = []
  let last = 0
  for (const m of text.matchAll(MATH)) {
    const [match, code, bracket, dollars, paren, dollar] = m
    if (code) continue
    if (m.index > last) out.push(text.slice(last, m.index))
    out.push({tex: (bracket ?? dollars ?? paren ?? dollar).trim(), display: !!(bracket ?? dollars)})
    last = m.index + match.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export const hasMath = (text: string) => splitMath(text).some(s => typeof s !== 'string')
