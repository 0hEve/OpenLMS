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

import {type DragEvent, type RefObject, useEffect, useRef, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import type {Attachment} from './types'

const I18n = createI18nScope('faculty')

/**
 * The Mac app sends this when files land on the page: their paths, kinds and
 * QuickLook thumbnails, plus where they were dropped (CSS pixels). Browsers
 * never reveal a dropped file's path, so only the app can attach files.
 */
export const FILES_DROPPED = 'openlms:files-dropped'

export type FilesDropped = {x: number; y: number; files: Attachment[]}

declare global {
  interface Window {
    openlmsFileDrop?: boolean
  }
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

/** Files dropped anywhere on `zone` join the draft. Returns the zone's drag handlers. */
export function useFileDrop(zone: RefObject<HTMLElement | null>) {
  const [files, setFiles] = useState<Attachment[]>([])
  const [over, setOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const depth = useRef(0)

  useEffect(() => {
    const onDropped = (e: Event) => {
      const {x, y, files: dropped} = (e as CustomEvent<FilesDropped>).detail ?? {}
      const target = document.elementFromPoint?.(x, y)
      if (!dropped?.length || !target || !zone.current?.contains(target)) return
      setError(null)
      setFiles(current => [
        ...current,
        ...dropped.filter(f => !current.some(c => c.path === f.path)),
      ])
    }
    window.addEventListener(FILES_DROPPED, onDropped)
    return () => window.removeEventListener(FILES_DROPPED, onDropped)
  }, [zone])

  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth.current += 1
      setOver(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setOver(false)
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return
      // Keep the browser from opening the file; the app sends its path separately.
      e.preventDefault()
      depth.current = 0
      setOver(false)
      if (!window.openlmsFileDrop) setError(I18n.t('Attach files from the OpenLMS app.'))
    },
  }

  return {
    files,
    setFiles,
    over,
    error,
    remove: (path: string) => setFiles(current => current.filter(f => f.path !== path)),
    handlers,
  }
}

const extension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1, dot + 5).toUpperCase() : ''
}

function Thumb({file}: {file: Attachment}) {
  if (file.thumbnail) return <img className="oh-file-thumb" src={file.thumbnail} alt="" />
  return (
    <span className="oh-file-thumb is-blank" aria-hidden="true">
      {file.kind === 'folder' ? I18n.t('Folder') : extension(file.name) || I18n.t('File')}
    </span>
  )
}

/** The draft's files above the composer. Hover a tile to show its remove button. */
export function AttachmentTray({
  files,
  onRemove,
}: {
  files: Attachment[]
  onRemove: (path: string) => void
}) {
  if (!files.length) return null
  return (
    <ul className="oh-files" aria-label={I18n.t('Attachments')} data-testid="attachment-tray">
      {files.map(f => (
        <li key={f.path} className="oh-file" title={f.path}>
          <Thumb file={f} />
          <span className="oh-file-name">{f.name}</span>
          <button
            type="button"
            className="oh-file-remove"
            aria-label={I18n.t('Remove %{name}', {name: f.name})}
            onClick={() => onRemove(f.path)}
          >
            <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
              <path d="M1 1l8 8M9 1l-8 8" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Names of the files a sent message carried. */
export function SentAttachments({files}: {files: Attachment[]}) {
  return (
    <ul className="oh-sent-files">
      {files.map(f => (
        <li
          key={f.path}
          className={`oh-sent-file${f.refused ? ' is-refused' : ''}`}
          title={f.refused || f.path}
        >
          {f.name}
        </li>
      ))}
    </ul>
  )
}
