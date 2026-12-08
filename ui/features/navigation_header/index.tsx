/*
 * Copyright (C) 2015 - present Instructure, Inc.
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

import React from 'react'
import {render} from '@canvas/react'
import MobileNavigation from './react/MobileNavigation'
import ready from '@instructure/ready'
import NewTabIndicator from './react/NewTabIndicator'
import {QueryClientProvider} from '@tanstack/react-query'
import {AlertManager} from '@instructure/platform-alerts'
import {queryClient} from '@instructure/platform-query'

// OpenLMS: the desktop global nav is the campus sidebar
// (public/openlms/extensions/campus.js); only Canvas's mobile menu is left here.
ready(() => {
  const mobileContextNavContainer = document.getElementById('mobileContextNavContainer')
  if (mobileContextNavContainer) {
    render(
      <QueryClientProvider client={queryClient}>
        <AlertManager>
          <MobileNavigation />
        </AlertManager>
      </QueryClientProvider>,
      mobileContextNavContainer,
    )
  }

  const newTabContainers = document.getElementsByClassName('new-tab-indicator')
  Array.from(newTabContainers).forEach(newTabContainer => {
    if (newTabContainer instanceof HTMLElement && newTabContainer.dataset.tabname) {
      render(<NewTabIndicator tabName={newTabContainer.dataset.tabname} />, newTabContainer)
    }
  })
})
