/*
 * OpenLMS extension runtime.
 *
 * Runs unmodified Chrome extensions (Better Canvas, Tasks for Canvas) as
 * built-in page scripts. Each extension gets its own `chrome` object with the
 * small part of the extension API they use:
 *
 *   storage.sync / storage.local / storage.onChanged  -> localStorage, per extension
 *   runtime.onInstalled / onMessage / getURL / lastError
 *   i18n.getMessage                                     -> bundled _locales/en
 *   tabs.query / tabs.sendMessage                       -> settings page <-> Canvas page
 *
 * Settings pages open in the Customize drawer (OpenLMS sidebar, campus.js).
 * Built files live next to this one; see script/openlms/build-extensions.
 */
;(function () {
  'use strict'
  if (window.OpenLMSExtensions) return

  var PREFIX = 'openlms.ext.'
  var extensions = {}

  var SETTINGS = {
    bettercanvas: {label: 'Better Canvas', page: 'html/popup.html'},
    'tasks-for-canvas': {label: 'Tasks for Canvas', page: 'options.html'},
  }

  // OpenLMS first-run settings, saved before the extension's own install
  // defaults (which only fill in missing keys). Light theme like stock Canvas,
  // this server as the Canvas domain so Better Canvas doesn't ask for it, and
  // the grade and GPA features on. Tasks for Canvas plans by month, in the
  // OpenLMS accent color.
  var INSTALL_DEFAULTS = {
    bettercanvas: function () {
      return {
        sync: {
          dark_mode: false,
          custom_domain: [location.origin],
          new_install: false, // no settings popup on first launch; see Customize
          dashboard_grades: true,
          gpa_calc: true,
        },
      }
    },
    'tasks-for-canvas': function () {
      return {sync: {period: 'Month', theme_color: '#2f6fde'}}
    },
  }

  function ext(ns) {
    if (!extensions[ns]) {
      extensions[ns] = {
        ns: ns,
        version: '0',
        base: '/openlms/extensions/' + ns + '/',
        messages: {},
        changed: [],
        message: [],
        installed: [],
      }
    }
    return extensions[ns]
  }

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  }

  function storageKey(ns, area) {
    return PREFIX + ns + '.' + area
  }

  function readArea(ns, area) {
    try {
      var raw = window.localStorage.getItem(storageKey(ns, area))
      var data = raw ? JSON.parse(raw) : {}
      return data && typeof data === 'object' ? data : {}
    } catch (_e) {
      return {}
    }
  }

  function writeArea(ns, area, data) {
    try {
      window.localStorage.setItem(storageKey(ns, area), JSON.stringify(data))
    } catch (e) {
      console.warn('[openlms] could not save ' + ns + ' settings', e)
    }
  }

  function later(fn) {
    Promise.resolve().then(fn)
  }

  // Chrome APIs take an optional callback and also return a promise.
  function settle(value, callback) {
    return new Promise(function (resolve) {
      later(function () {
        if (typeof callback === 'function') {
          try {
            callback(value)
          } catch (e) {
            console.error(e)
          }
        }
        resolve(value)
      })
    })
  }

  function emitChanged(ns, changes, area) {
    if (!Object.keys(changes).length) return
    ext(ns)
      .changed.slice()
      .forEach(function (listener) {
        later(function () {
          listener(clone(changes), area)
        })
      })
  }

  function storageArea(ns, area) {
    return {
      get: function (keys, callback) {
        if (typeof keys === 'function') {
          callback = keys
          keys = null
        }
        var data = readArea(ns, area)
        var out = {}
        if (keys == null) {
          out = clone(data)
        } else if (typeof keys === 'string') {
          if (keys in data) out[keys] = clone(data[keys])
        } else if (Array.isArray(keys)) {
          keys.forEach(function (key) {
            if (key in data) out[key] = clone(data[key])
          })
        } else if (typeof keys === 'object') {
          Object.keys(keys).forEach(function (key) {
            out[key] = key in data ? clone(data[key]) : clone(keys[key])
          })
        }
        return settle(out, callback)
      },
      set: function (items, callback) {
        var data = readArea(ns, area)
        var changes = {}
        Object.keys(items || {}).forEach(function (key) {
          var next = clone(items[key])
          if (JSON.stringify(data[key]) !== JSON.stringify(next)) {
            changes[key] = {oldValue: clone(data[key]), newValue: next}
          }
          data[key] = next
        })
        writeArea(ns, area, data)
        emitChanged(ns, changes, area)
        return settle(undefined, callback)
      },
      remove: function (keys, callback) {
        var data = readArea(ns, area)
        var changes = {}
        ;[].concat(keys).forEach(function (key) {
          if (key in data) {
            changes[key] = {oldValue: data[key]}
            delete data[key]
          }
        })
        writeArea(ns, area, data)
        emitChanged(ns, changes, area)
        return settle(undefined, callback)
      },
      clear: function (callback) {
        var data = readArea(ns, area)
        var changes = {}
        Object.keys(data).forEach(function (key) {
          changes[key] = {oldValue: data[key]}
        })
        writeArea(ns, area, {})
        emitChanged(ns, changes, area)
        return settle(undefined, callback)
      },
      getBytesInUse: function (_keys, callback) {
        var raw = ''
        try {
          raw = window.localStorage.getItem(storageKey(ns, area)) || ''
        } catch (_e) {}
        return settle(raw.length, callback)
      },
    }
  }

  // A settings page in the overlay iframe and the Canvas page share
  // localStorage; the `storage` event tells the other one what changed.
  window.addEventListener('storage', function (event) {
    if (!event.key || event.key.indexOf(PREFIX) !== 0) return
    var rest = event.key.slice(PREFIX.length)
    var dot = rest.lastIndexOf('.')
    var ns = rest.slice(0, dot)
    var area = rest.slice(dot + 1)
    if (!extensions[ns] || (area !== 'sync' && area !== 'local')) return
    var before = {}
    var after = {}
    try {
      before = JSON.parse(event.oldValue || '{}') || {}
      after = JSON.parse(event.newValue || '{}') || {}
    } catch (_e) {
      return
    }
    var changes = {}
    Object.keys(before)
      .concat(Object.keys(after))
      .forEach(function (key) {
        if (JSON.stringify(before[key]) === JSON.stringify(after[key])) return
        changes[key] = {oldValue: before[key], newValue: after[key]}
        if (!(key in after)) delete changes[key].newValue
      })
    emitChanged(ns, changes, area)
  })

  function listenerList(list) {
    return {
      addListener: function (fn) {
        if (list.indexOf(fn) === -1) list.push(fn)
      },
      removeListener: function (fn) {
        var i = list.indexOf(fn)
        if (i !== -1) list.splice(i, 1)
      },
      hasListener: function (fn) {
        return list.indexOf(fn) !== -1
      },
    }
  }

  // Deliver a message to an extension's runtime.onMessage listeners in this
  // window, resolving with the first sendResponse value.
  function deliver(ns, message) {
    var listeners = ext(ns).message.slice()
    return new Promise(function (resolve) {
      var done = false
      var waiting = false
      function respond(value) {
        if (done) return
        done = true
        resolve(value)
      }
      listeners.forEach(function (listener) {
        try {
          if (listener(message, {id: ns, tab: {id: 1, url: location.href}}, respond) === true) {
            waiting = true
          }
        } catch (e) {
          console.error(e)
        }
      })
      if (!waiting)
        later(function () {
          respond(undefined)
        })
    })
  }

  function canvasWindow() {
    try {
      if (window.parent !== window && window.parent.OpenLMSExtensions) return window.parent
    } catch (_e) {}
    return window
  }

  function runInstallHooks(ns) {
    var info = ext(ns)
    var marker = readArea(ns, 'openlms')
    if (marker.version === info.version) return
    var reason = marker.version ? 'update' : 'install'
    if (reason === 'install' && INSTALL_DEFAULTS[ns]) {
      var defaults = INSTALL_DEFAULTS[ns]()
      Object.keys(defaults).forEach(function (area) {
        var current = readArea(ns, area)
        Object.keys(defaults[area]).forEach(function (key) {
          if (!(key in current)) current[key] = defaults[area][key]
        })
        writeArea(ns, area, current)
      })
    }
    var hooks = info.installed.slice()
    var data = readArea(ns, 'openlms')
    data.version = info.version
    writeArea(ns, 'openlms', data)
    hooks.forEach(function (hook) {
      try {
        hook({reason: reason, previousVersion: marker.version})
      } catch (e) {
        console.error(e)
      }
    })
  }

  function makeChrome(ns) {
    var info = ext(ns)
    var api = {
      storage: {
        sync: storageArea(ns, 'sync'),
        local: storageArea(ns, 'local'),
        onChanged: listenerList(info.changed),
      },
      runtime: {
        id: ns,
        lastError: undefined,
        getURL: function (path) {
          return info.base + String(path || '').replace(/^\//, '')
        },
        getManifest: function () {
          return {
            name: (SETTINGS[ns] || {}).label || ns,
            version: info.version,
          }
        },
        onMessage: listenerList(info.message),
        onInstalled: {
          addListener: function (fn) {
            info.installed.push(fn)
            // Run every listener the background script registers, once, as soon
            // as it finishes (microtasks run before the next <script>), so the
            // install defaults exist before the content script reads them.
            if (!info.installScheduled) {
              info.installScheduled = true
              later(function () {
                runInstallHooks(ns)
              })
            }
          },
          removeListener: function () {},
        },
        sendMessage: function (message, callback) {
          var target = canvasWindow().OpenLMSExtensions || OpenLMSExtensions
          var p = target.deliver(ns, message)
          if (typeof callback === 'function') p.then(callback)
          return p
        },
        openOptionsPage: function () {
          canvasWindow().OpenLMSExtensions.openSettings(ns)
        },
        setUninstallURL: function () {},
      },
      i18n: {
        getMessage: function (name, substitutions) {
          var entry = info.messages[name]
          if (!entry) return ''
          var subs = [].concat(substitutions == null ? [] : substitutions)
          return String(entry.message).replace(/\$(\d)/g, function (_m, n) {
            return subs[n - 1] == null ? '' : subs[n - 1]
          })
        },
        getUILanguage: function () {
          return navigator.language || 'en'
        },
      },
      tabs: {
        query: function (_query, callback) {
          var win = canvasWindow()
          return settle([{id: 1, active: true, url: win.location.href}], callback)
        },
        sendMessage: function (_tabId, message, callback) {
          var win = canvasWindow()
          var p =
            win === window ? Promise.resolve(undefined) : win.OpenLMSExtensions.deliver(ns, message)
          if (typeof callback === 'function') p.then(callback)
          return p
        },
        // Install/uninstall pages point at the extension authors' websites.
        create: function (_props, callback) {
          return settle(undefined, callback)
        },
      },
    }
    return api
  }

  var chromes = {}

  // ---- settings drawer ----------------------------------------------------
  // One drawer with a tab per extension, opened from the OpenLMS sidebar's
  // Customize button (or an extension's own link to its settings page).

  var overlay = null

  function closeSettings() {
    if (!overlay) return
    overlay.remove()
    overlay = null
    document.removeEventListener('keydown', onKeydown, true)
    document.dispatchEvent(new CustomEvent('openlms-ext-settings-closed'))
  }

  function onKeydown(event) {
    if (event.key === 'Escape') closeSettings()
  }

  function available() {
    return Object.keys(SETTINGS).filter(function (ns) {
      return !!extensions[ns]
    })
  }

  function showTab(ns) {
    if (!overlay) return
    var settings = SETTINGS[ns]
    overlay.querySelectorAll('.openlms-ext-tab').forEach(function (tab) {
      var on = tab.getAttribute('data-openlms-extension') === ns
      tab.setAttribute('aria-selected', on ? 'true' : 'false')
      tab.tabIndex = on ? 0 : -1
    })
    var frame = overlay.querySelector('.openlms-ext-frame')
    frame.title = settings.label + ' settings'
    frame.className = 'openlms-ext-frame openlms-ext-frame--' + ns
    frame.src = ext(ns).base + settings.page
  }

  function openSettings(ns) {
    var tabs = available()
    if (!ns || !SETTINGS[ns]) ns = tabs[0]
    if (!ns) return
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () {
        openSettings(ns)
      })
      return
    }
    if (overlay) {
      showTab(ns)
      return
    }
    overlay = document.createElement('div')
    overlay.className = 'openlms-ext-overlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', 'Customize')

    var panel = document.createElement('div')
    panel.className = 'openlms-ext-panel'

    var bar = document.createElement('div')
    bar.className = 'openlms-ext-bar'
    var title = document.createElement('div')
    title.className = 'openlms-ext-title'
    title.textContent = 'Customize'
    var close = document.createElement('button')
    close.type = 'button'
    close.className = 'openlms-ext-close'
    close.setAttribute('aria-label', 'Close')
    close.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/></svg>'
    close.addEventListener('click', closeSettings)
    bar.appendChild(title)
    bar.appendChild(close)

    var tablist = document.createElement('div')
    tablist.className = 'openlms-ext-tabs'
    tablist.setAttribute('role', 'tablist')
    tabs.forEach(function (id) {
      var tab = document.createElement('button')
      tab.type = 'button'
      tab.className = 'openlms-ext-tab'
      tab.setAttribute('role', 'tab')
      tab.setAttribute('data-openlms-extension', id)
      tab.textContent = SETTINGS[id].label
      tab.addEventListener('click', function () {
        showTab(id)
      })
      tablist.appendChild(tab)
    })
    tablist.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
      var buttons = [].slice.call(tablist.children)
      var i = buttons.indexOf(document.activeElement)
      if (i < 0) return
      var next =
        buttons[(i + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length]
      next.focus()
      next.click()
    })

    var frame = document.createElement('iframe')
    frame.className = 'openlms-ext-frame'

    panel.appendChild(bar)
    panel.appendChild(tablist)
    panel.appendChild(frame)
    overlay.appendChild(panel)
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) closeSettings()
    })
    document.addEventListener('keydown', onKeydown, true)
    document.body.appendChild(overlay)
    showTab(ns)
    close.focus()
  }

  // Fallback entry point in Canvas's own navigation. The OpenLMS sidebar
  // (campus.js) replaces that navigation on wide screens and has its own
  // Customize button, so this one only shows on narrow windows.
  function addNavigationButton() {
    var menu = document.getElementById('menu')
    if (!menu || menu.querySelector('.openlms-ext-nav') || !available().length) return
    var item = document.createElement('li')
    item.className = 'ic-app-header__menu-list-item openlms-ext-nav'
    var button = document.createElement('button')
    button.type = 'button'
    button.className = 'ic-app-header__menu-list-link'
    button.setAttribute('data-openlms-customize', '')
    button.innerHTML =
      '<div class="menu-item-icon-container" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 2.5 2.5 0 0 0 1.8-4.2 1 1 0 0 1 .7-1.7H17a5 5 0 0 0 5-5C22 6.1 17.5 2 12 2Zm-5.5 10a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z"/></svg></div><div class="menu-item__text">Customize</div>'
    button.addEventListener('click', function () {
      openSettings()
    })
    item.appendChild(button)
    menu.appendChild(item)
  }

  var OpenLMSExtensions = {
    register: function (ns, options) {
      var info = ext(ns)
      info.version = options.version || info.version
      info.base = options.base || info.base
      info.messages = options.messages || info.messages
      return info
    },
    chrome: function (ns) {
      if (!chromes[ns]) chromes[ns] = makeChrome(ns)
      return chromes[ns]
    },
    deliver: deliver,
    openSettings: openSettings,
    isSettingsOpen: function () {
      return !!overlay
    },
    closeSettings: closeSettings,
  }
  window.OpenLMSExtensions = OpenLMSExtensions

  if (window.top === window) {
    // Extensions link to their settings page (e.g. the Tasks for Canvas gear);
    // open it in the overlay instead of leaving Canvas.
    document.addEventListener(
      'click',
      function (event) {
        var link = event.target && event.target.closest && event.target.closest('a[href]')
        if (!link) return
        var path = link.pathname
        Object.keys(SETTINGS).forEach(function (ns) {
          if (extensions[ns] && path === extensions[ns].base + SETTINGS[ns].page) {
            event.preventDefault()
            openSettings(ns)
          }
        })
      },
      true,
    )
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', addNavigationButton)
    } else {
      addNavigationButton()
    }
  }
})()
