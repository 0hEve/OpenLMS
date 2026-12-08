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

import {useProvidersOverview} from '@canvas/ai-providers'
import {View} from '@instructure/ui-view'
import {ModelPicker} from './ModelPicker'
import {OfficeHours} from './officeHours/OfficeHours'
import {useOfficeHours} from './officeHours/useOfficeHours'

/** The Faculty tab: the model the faculty runs on, and office hours with the Dean. */
export function FacultyApp() {
  const state = useProvidersOverview()
  const officeHours = useOfficeHours()
  return (
    <View as="div" padding="small 0" data-testid="faculty-app">
      <View as="div" margin="0 0 small">
        <ModelPicker state={state} />
      </View>
      <OfficeHours hook={officeHours} />
    </View>
  )
}
