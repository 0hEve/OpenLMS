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

import {type ReactNode, useEffect, useMemo, useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {View} from '@instructure/ui-view'
import {type ChatAgent, OfficeHours} from './officeHours/OfficeHours'
import type {OfficeHoursState} from './officeHours/types'
import {useOfficeHours} from './officeHours/useOfficeHours'
import {UsageLimitBanner} from './UsageLimitBanner'

const I18n = createI18nScope('faculty')

export type ProfessorChatEnv = {course_id: number | string; name: string; thread: string}

type ThreadView = {thread: string | null; seed?: OfficeHoursState}

/** A course's Professor tab: the learner's chat with its professor, and the Dean's threads with it. */
export function ProfessorApp({env}: {env: ProfessorChatEnv}) {
  const [view, setView] = useState<ThreadView>({thread: env.thread || 'main'})
  const agent = useMemo<ChatAgent>(
    () => ({
      role: 'professor',
      name: env.name,
      heading: env.name,
      chatLabel: I18n.t('Chat with %{name}', {name: env.name}),
      inputLabel: I18n.t('Message %{name}', {name: env.name}),
      welcome: I18n.t(
        'Ask me anything about this course: a concept you are stuck on, how you are doing, or what to study next.',
      ),
      placeholder: I18n.t('Ask your professor anything'),
      firstPlaceholder: I18n.t('Ask your professor anything'),
      examples: [],
    }),
    [env.name],
  )

  // Keep the open thread in the address, so a reload or a shared link opens it again.
  useEffect(() => {
    if (!view.thread) return
    const url = new URL(window.location.href)
    if (view.thread === 'main') url.searchParams.delete('thread')
    else url.searchParams.set('thread', view.thread)
    window.history.replaceState(window.history.state, '', url)
  }, [view.thread])

  return (
    <View as="div" padding="small 0" data-testid="professor-chat">
      <ProfessorThread
        key={view.thread ?? 'new'}
        {...view}
        base={`/courses/${env.course_id}/professor/chat`}
        agent={agent}
        onThread={setView}
        notice={<UsageLimitBanner />}
      />
    </View>
  )
}

/** One thread's chat, remounted per thread; `seed` keeps the page filled until it loads. */
function ProfessorThread(
  props: ThreadView & {
    base: string
    agent: ChatAgent
    onThread: (view: ThreadView) => void
    notice: ReactNode
  },
) {
  const {thread, seed, base, agent, onThread, notice} = props
  return (
    <OfficeHours
      hook={useOfficeHours(thread, onThread, seed, base)}
      agent={agent}
      notice={notice}
    />
  )
}
