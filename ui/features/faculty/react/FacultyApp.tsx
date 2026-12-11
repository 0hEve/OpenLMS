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

import {type ReactNode, useState} from 'react'
import {useProvidersOverview} from '@canvas/ai-providers'
import {View} from '@instructure/ui-view'
import {ModelPicker} from './ModelPicker'
import {OfficeHours} from './officeHours/OfficeHours'
import {UsageLimitBanner} from './UsageLimitBanner'
import type {OfficeHoursState} from './officeHours/types'
import {useOfficeHours} from './officeHours/useOfficeHours'

/** The Faculty tab: the model the faculty runs on, and office hours with the Dean. */
export function FacultyApp() {
  const state = useProvidersOverview()
  const [view, setView] = useState<{thread: string | null; seed?: OfficeHoursState}>({
    thread: 'main',
  })
  return (
    <View as="div" padding="small 0" data-testid="faculty-app">
      <View as="div" margin="0 0 small">
        <ModelPicker state={state} />
      </View>
      <OfficeHoursThread
        key={view.thread ?? 'new'}
        {...view}
        onThread={setView}
        notice={<UsageLimitBanner onSwitched={state.applySettings} />}
      />
    </View>
  )
}

type ThreadView = {thread: string | null; seed?: OfficeHoursState}

/** One thread's chat, remounted per thread; `seed` keeps the page filled until it loads. */
function OfficeHoursThread(
  props: ThreadView & {onThread: (view: ThreadView) => void; notice: ReactNode},
) {
  const {thread, seed, onThread, notice} = props
  return <OfficeHours hook={useOfficeHours(thread, onThread, seed)} notice={notice} />
}
