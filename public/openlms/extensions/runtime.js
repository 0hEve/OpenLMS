/*
 * OpenLMS extension runtime.
 *
 * Runs the unmodified Better Canvas content script as a built-in page script.
 * Each extension gets its own `chrome` object with the part of the extension
 * API it uses:
 *
 *   storage.sync / storage.local / storage.onChanged  -> localStorage, per extension
 *   runtime.onInstalled / onMessage / lastError
 *   i18n.getMessage                                   -> English
 *
 * Its settings live in OpenLMS Settings (campus.js), not its own popup.
 * Built files live next to this one; see script/openlms/build-extensions.
 */
;(function () {
  'use strict'
  if (window.OpenLMSExtensions) return

  var PREFIX = 'openlms.ext.'
  var extensions = {}

  // First-run settings, saved before the extension's own install defaults
  // (which only fill in missing keys): this server as the Canvas domain so
  // Better Canvas doesn't ask for it, no settings popup, card grades on, and
  // its GPA calculator off (the dashboard rail shows the OpenLMS GPA).
  var INSTALL_DEFAULTS = {
    bettercanvas: function () {
      return {
        custom_domain: [location.origin],
        new_install: false,
        dashboard_grades: true,
        gpa_calc: false,
      }
    },
  }

  // Settings OpenLMS owns, written on every page load before the extension
  // reads them: Better Canvas dark mode follows OpenLMS dark mode (campus.js),
  // never its own schedule or the system theme.
  var OVERRIDES = {
    bettercanvas: function () {
      var root = window.document && window.document.documentElement
      return {
        dark_mode: !!(root && root.classList.contains('openlms-campus-dark')),
        auto_dark: false,
        device_dark: false,
      }
    },
  }

  function ext(ns) {
    if (!extensions[ns]) {
      extensions[ns] = {ns: ns, version: '0', changed: [], message: [], installed: []}
    }
    return extensions[ns]
  }

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  }

  function readArea(ns, area) {
    try {
      var data = JSON.parse(window.localStorage.getItem(PREFIX + ns + '.' + area) || '{}')
      return data && typeof data === 'object' ? data : {}
    } catch (_e) {
      return {}
    }
  }

  function writeArea(ns, area, data) {
    try {
      window.localStorage.setItem(PREFIX + ns + '.' + area, JSON.stringify(data))
    } catch (e) {
      console.warn('[openlms] could not save ' + ns + ' settings', e)
    }
  }

  function merge(ns, area, items, onlyMissing) {
    var data = readArea(ns, area)
    var changes = {}
    Object.keys(items).forEach(function (key) {
      if (onlyMissing && key in data) return
      var next = clone(items[key])
      if (JSON.stringify(data[key]) !== JSON.stringify(next)) {
        changes[key] = {oldValue: clone(data[key]), newValue: next}
      }
      data[key] = next
    })
    writeArea(ns, area, data)
    return changes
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
        } else if (typeof keys === 'string' || Array.isArray(keys)) {
          ;[].concat(keys).forEach(function (key) {
            if (key in data) out[key] = clone(data[key])
          })
        } else {
          Object.keys(keys).forEach(function (key) {
            out[key] = key in data ? clone(data[key]) : clone(keys[key])
          })
        }
        return settle(out, callback)
      },
      set: function (items, callback) {
        var changes = merge(ns, area, items || {})
        if (Object.keys(changes).length) {
          ext(ns)
            .changed.slice()
            .forEach(function (listener) {
              later(function () {
                listener(clone(changes), area)
              })
            })
        }
        return settle(undefined, callback)
      },
    }
  }

  function listenerList(list) {
    return {
      addListener: function (fn) {
        if (list.indexOf(fn) === -1) list.push(fn)
      },
      removeListener: function (fn) {
        var i = list.indexOf(fn)
        if (i !== -1) list.splice(i, 1)
      },
    }
  }

  // Deliver a message to an extension's runtime.onMessage listeners, resolving
  // with the first sendResponse value.
  function deliver(ns, message) {
    var listeners = ext(ns).message.slice()
    return new Promise(function (resolve) {
      var waiting = false
      listeners.forEach(function (listener) {
        try {
          if (listener(message, {id: ns}, resolve) === true) waiting = true
        } catch (e) {
          console.error(e)
        }
      })
      if (!waiting) later(resolve)
    })
  }

  function runInstallHooks(ns) {
    var info = ext(ns)
    var marker = readArea(ns, 'openlms')
    if (marker.version === info.version) return
    var reason = marker.version ? 'update' : 'install'
    if (reason === 'install' && INSTALL_DEFAULTS[ns]) {
      merge(ns, 'sync', INSTALL_DEFAULTS[ns](), true)
    }
    writeArea(ns, 'openlms', {version: info.version})
    info.installed.slice().forEach(function (hook) {
      try {
        hook({reason: reason, previousVersion: marker.version})
      } catch (e) {
        console.error(e)
      }
    })
  }

  function makeChrome(ns) {
    var info = ext(ns)
    return {
      storage: {
        sync: storageArea(ns, 'sync'),
        local: storageArea(ns, 'local'),
        onChanged: listenerList(info.changed),
      },
      runtime: {
        id: ns,
        lastError: undefined,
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
        },
        // Its own settings popup and uninstall page are not used in OpenLMS.
        openOptionsPage: function () {},
        setUninstallURL: function () {},
      },
      // Better Canvas only translates the card "Due" heading.
      i18n: {
        getMessage: function (name) {
          return name === 'due' ? 'Due' : ''
        },
      },
    }
  }

  var chromes = {}
  window.OpenLMSExtensions = {
    register: function (ns, options) {
      ext(ns).version = options.version || '0'
      if (OVERRIDES[ns]) merge(ns, 'sync', OVERRIDES[ns]())
    },
    chrome: function (ns) {
      if (!chromes[ns]) chromes[ns] = makeChrome(ns)
      return chromes[ns]
    },
    deliver: deliver,
  }

  // Better Canvas builds its course list (used by its card features) when its
  // popup opens. OpenLMS has no popup, so ask its content script for the same
  // refresh while the list is empty, once per session.
  if (window.top === window && window.document && window.document.addEventListener) {
    window.document.addEventListener('DOMContentLoaded', function () {
      if (!extensions.bettercanvas) return
      var cards = readArea('bettercanvas', 'sync').custom_cards
      if (cards && Object.keys(cards).length) return
      try {
        if (window.sessionStorage.getItem('openlms.bcCardsSeeded')) return
        window.sessionStorage.setItem('openlms.bcCardsSeeded', '1')
      } catch (_e) {}
      deliver('bettercanvas', {message: 'getCards'})
    })
  }
})()
