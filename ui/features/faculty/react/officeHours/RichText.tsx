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

import type {ReactNode} from 'react'
import {type MathPart, MathTex, splitMath} from '@canvas/latex'

// The light Markdown agents write (paragraphs, lists, **bold**, *italic*,
// `code`) and LaTeX maths, rendered as React elements. No HTML from the agent
// reaches the page; KaTeX builds the maths markup from the escaped source.

// Maths is swapped for placeholders first, so Markdown never reads its _ or *
// and display maths can span lines.
const SLOT = /\u0000(\d+)\u0000/

function protectMath(text: string, maths: MathPart[]): string {
  return splitMath(text, {skipCode: true})
    .map(s => {
      if (typeof s === 'string') return s
      maths.push(s)
      return `\u0000${maths.length - 1}\u0000`
    })
    .join('')
}

function inline(source: string, key: string, maths: MathPart[]): ReactNode[] {
  return source
    .split(SLOT)
    .flatMap<ReactNode>((piece, p) =>
      p % 2
        ? [<MathTex key={`${key}-m${p}`} part={maths[Number(piece)]} />]
        : markdown(piece, `${key}-${p}`),
    )
}

function markdown(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g
  let last = 0
  let i = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const token = match[0]
    const k = `${key}-${i++}`
    if (token.startsWith('**')) out.push(<strong key={k}>{token.slice(2, -2)}</strong>)
    else if (token.startsWith('`')) out.push(<code key={k}>{token.slice(1, -1)}</code>)
    else out.push(<em key={k}>{token.slice(1, -1)}</em>)
    last = at + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function RichText({text}: {text: string}) {
  const maths: MathPart[] = []
  const blocks = protectMath(text.replace(/\r\n/g, '\n'), maths).split(/\n{2,}/)
  return (
    <>
      {blocks.map((block, b) => {
        const lines = block.split('\n').filter(l => l.trim())
        if (!lines.length) return null
        const bullet = lines.every(l => /^\s*[-*•]\s+/.test(l))
        const numbered = lines.every(l => /^\s*\d+[.)]\s+/.test(l))
        if (bullet || numbered) {
          const items = lines.map((l, i) => (
            <li key={i}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''), `${b}-${i}`, maths)}</li>
          ))
          return numbered ? <ol key={b}>{items}</ol> : <ul key={b}>{items}</ul>
        }
        const heading = /^#{1,4}\s+(.*)$/.exec(lines[0])
        if (heading && lines.length === 1)
          return (
            <p key={b}>
              <strong>{inline(heading[1], `${b}`, maths)}</strong>
            </p>
          )
        return (
          <p key={b}>
            {lines.map((l, i) => (
              <span key={i}>
                {i > 0 && <br />}
                {inline(l.replace(/^#{1,4}\s+/, ''), `${b}-${i}`, maths)}
              </span>
            ))}
          </p>
        )
      })}
    </>
  )
}
