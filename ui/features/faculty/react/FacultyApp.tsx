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

/** The Faculty tab. For now: the current model, top left. */
export function FacultyApp() {
  const state = useProvidersOverview()
  return (
    <View as="div" padding="small 0" data-testid="faculty-app">
      <ModelPicker state={state} />
    </View>
  )
}
