/*
 * OpenLMS: give an extension's own page (Better Canvas popup, Tasks for
 * Canvas options) its `chrome` object as a page global, the way a browser
 * does for extension pages. Load after runtime.js and the extension's
 * openlms-register.js, with data-extension="<name>".
 */
;(function () {
  'use strict'
  var script = document.currentScript
  var ns = script && script.getAttribute('data-extension')
  if (!ns || !window.OpenLMSExtensions) return
  Object.defineProperty(window, 'chrome', {
    value: window.OpenLMSExtensions.chrome(ns),
    configurable: true,
    writable: true,
  })
  document.documentElement.classList.add('openlms-extension-page')
  // Escape closes the settings overlay even while focus is inside this page.
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return
    try {
      if (window.parent !== window && window.parent.OpenLMSExtensions) {
        window.parent.OpenLMSExtensions.closeSettings()
      }
    } catch (_e) {}
  })
})()
