/*
 * OpenLMS glue between the built-in extensions and Canvas's widget dashboard.
 * Loaded deferred, before the Tasks for Canvas content script.
 *
 * - Tasks for Canvas mounts next to Canvas's classic To Do sidebar. The widget
 *   dashboard has none, so give it the same anchor in the right column.
 * - Tasks for Canvas follows whichever dark theme the page has.
 * - Better Canvas dark mode restyles classic Canvas pages; the widget dashboard
 *   has its own dark theme. Whenever Better Canvas dark mode changes (on any
 *   page), switch that theme to match. The dashboard's own theme toggle still
 *   works: it is only overridden by a later Better Canvas change.
 */
;(function () {
  'use strict'
  var env = window.ENV || {}
  var isWidgetDashboard = !!(env.PREFERENCES && 'widget_dashboard_config' in env.PREFERENCES)
  if (window.top !== window || !window.OpenLMSExtensions) return

  // Tasks for Canvas has its own dark mode setting. Turn it on while the page
  // around it is dark (the widget dashboard theme or Better Canvas dark mode)
  // so its text stays readable, and back off only if OpenLMS turned it on, so
  // the learner's own choice sticks. Runs before its content script reads it.
  var tasks = window.OpenLMSExtensions.chrome('tasks-for-canvas')
  var FORCED_KEY = 'openlms.tasksDarkForced'
  function matchTasksTheme(dark) {
    tasks.storage.sync.get(['dark_mode'], function (result) {
      var forced = false
      try {
        forced = window.localStorage.getItem(FORCED_KEY) === '1'
      } catch (_e) {}
      if (dark && !result.dark_mode) {
        tasks.storage.sync.set({dark_mode: true})
        try {
          window.localStorage.setItem(FORCED_KEY, '1')
        } catch (_e) {}
      } else if (!dark && result.dark_mode && forced) {
        tasks.storage.sync.set({dark_mode: false})
      }
      if (!dark && forced) {
        try {
          window.localStorage.removeItem(FORCED_KEY)
        } catch (_e) {}
      }
    })
  }

  // Better Canvas builds its course list (used by the GPA calculator and card
  // settings) when its settings popup opens. OpenLMS doesn't pop that open on
  // first launch, so ask its content script for the same refresh while the
  // list is empty.
  var bettercanvas = window.OpenLMSExtensions.chrome('bettercanvas')
  bettercanvas.storage.sync.get(['custom_cards'], function (result) {
    var cards = result.custom_cards
    if (cards && Object.keys(cards).length) return
    try {
      // once per session, in case there are no courses to find yet
      if (window.sessionStorage.getItem('openlms.bcCardsSeeded')) return
      window.sessionStorage.setItem('openlms.bcCardsSeeded', '1')
    } catch (_e) {}
    window.OpenLMSExtensions.deliver('bettercanvas', {message: 'getCards'})
  })

  if (isWidgetDashboard) {
    matchTasksTheme(!!env.WIDGET_DASHBOARD_DARK_MODE)
  } else {
    bettercanvas.storage.sync.get(['dark_mode'], function (result) {
      matchTasksTheme(!!result.dark_mode)
    })
  }

  // Tasks for Canvas reads its options once, on load ("Reload Canvas to see
  // changes"). Reload for it when the Customize drawer closes after a change.
  // `storage` events only fire for writes from other documents, i.e. the
  // settings page in the drawer, not Tasks for Canvas saving its own state here.
  var tasksChanged = false
  window.addEventListener('storage', function (event) {
    if (
      event.key === 'openlms.ext.tasks-for-canvas.sync' &&
      window.OpenLMSExtensions.isSettingsOpen()
    ) {
      tasksChanged = true
    }
  })
  document.addEventListener('openlms-ext-settings-closed', function () {
    if (tasksChanged && document.querySelector('[id^="tfc-wall"]')) window.location.reload()
  })

  if (!isWidgetDashboard) return

  var rightSide = document.getElementById('right-side')
  if (rightSide && !rightSide.querySelector('.Sidebar__TodoListContainer')) {
    var anchor = document.createElement('div')
    anchor.className = 'Sidebar__TodoListContainer openlms-tasks-anchor'
    rightSide.appendChild(anchor)
    document.body.classList.add('with-right-side')
  }

  var darkModeAvailable = !!(
    env.DASHBOARD_FEATURES && env.DASHBOARD_FEATURES.widget_dashboard_dark_mode
  )
  if (!darkModeAvailable) return
  var chrome = window.OpenLMSExtensions.chrome('bettercanvas')
  var widgetDark = !!env.WIDGET_DASHBOARD_DARK_MODE

  function csrfToken() {
    var match = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/)
    return match ? decodeURIComponent(match[1]) : ''
  }

  function reloadWhenSettingsClosed() {
    var runtime = window.OpenLMSExtensions
    if (!runtime.isSettingsOpen()) {
      window.location.reload()
      return
    }
    document.addEventListener('openlms-ext-settings-closed', function () {
      window.location.reload()
    })
  }

  // Better Canvas dark_mode value the widget theme was last matched to.
  var SYNCED_KEY = 'openlms.widgetDarkSyncedTo'
  function lastSynced() {
    try {
      return window.localStorage.getItem(SYNCED_KEY)
    } catch (_e) {
      return null
    }
  }
  function rememberSynced(dark) {
    try {
      window.localStorage.setItem(SYNCED_KEY, String(dark))
    } catch (_e) {}
  }

  function syncWidgetTheme(dark) {
    dark = !!dark
    rememberSynced(dark)
    if (dark === widgetDark) return
    widgetDark = dark
    fetch('/api/v1/users/self/settings', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken(),
      },
      body: JSON.stringify({widget_dashboard_dark_mode: dark}),
    })
      .then(function (response) {
        if (response.ok) reloadWhenSettingsClosed()
      })
      .catch(function (e) {
        console.warn('[openlms] could not update dashboard theme', e)
      })
  }

  chrome.storage.sync.get(['dark_mode'], function (result) {
    var dark = !!result.dark_mode
    if (lastSynced() === null) {
      // first run: adopt the theme the dashboard already has
      rememberSynced(dark)
    } else if (lastSynced() !== String(dark)) {
      syncWidgetTheme(dark) // Better Canvas changed since the last match
    }
  })
  chrome.storage.onChanged.addListener(function (changes) {
    if (changes.dark_mode) syncWidgetTheme(changes.dark_mode.newValue)
  })
})()
