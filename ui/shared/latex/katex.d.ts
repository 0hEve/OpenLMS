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

// The part of KaTeX's API we use (the package ships no types).
declare module 'katex' {
  type KatexOptions = {
    displayMode?: boolean
    throwOnError?: boolean
    trust?: boolean
    strict?: boolean | 'ignore' | 'warn' | 'error'
    output?: 'html' | 'mathml' | 'htmlAndMathml'
  }
  const katex: {renderToString(tex: string, options?: KatexOptions): string}
  export default katex
}
