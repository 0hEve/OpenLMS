// OpenLMS extension runtime (public/openlms/extensions/runtime.js).
//   node --test test/openlms/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import vm from 'node:vm'

const root = new URL('../../public/openlms/extensions/', import.meta.url)
const runtimeSource = readFileSync(new URL('runtime.js', root), 'utf8')

function makeWindow() {
  const store = new Map()
  const listeners = {}
  const win = {
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    dispatch: (type, event) => (listeners[type] || []).forEach(fn => fn(event)),
    location: {origin: 'http://127.0.0.1:3939', href: 'http://127.0.0.1:3939/'},
    navigator: {language: 'en-US'},
    document: {
      readyState: 'complete',
      addEventListener() {},
      documentElement: {classList: {contains: c => win.htmlClasses.includes(c)}},
    },
    htmlClasses: [],
    console,
    Promise,
    JSON,
    store,
  }
  win.window = win
  win.top = win
  win.parent = win
  return win
}

function load(win, source, name) {
  vm.runInNewContext(source, win, {filename: name})
}

// values created inside the vm context have that context's prototypes
const plain = v => (v === undefined ? v : JSON.parse(JSON.stringify(v)))
const same = (actual, expected, message) =>
  assert.deepEqual(plain(actual), plain(expected), message)

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

test('storage get supports null, string, array and defaults; set emits onChanged', async () => {
  const win = makeWindow()
  load(win, runtimeSource, 'runtime.js')
  const chrome = win.OpenLMSExtensions.chrome('demo')
  const changes = []
  chrome.storage.onChanged.addListener((c, area) => changes.push([area, c]))

  await chrome.storage.sync.set({a: 1, b: {x: [1, 2]}})
  same(await chrome.storage.sync.get(null), {a: 1, b: {x: [1, 2]}})
  same(await chrome.storage.sync.get('a'), {a: 1})
  same(await chrome.storage.sync.get(['a', 'missing']), {a: 1})
  same(await chrome.storage.sync.get({a: 0, c: 'dflt'}), {a: 1, c: 'dflt'})
  await new Promise(resolve => chrome.storage.sync.get('a', r => resolve(same(r, {a: 1}))))

  // returned values are copies
  const got = await chrome.storage.sync.get('b')
  got.b.x.push(3)
  same((await chrome.storage.sync.get('b')).b, {x: [1, 2]})

  await chrome.storage.sync.set({a: 2})
  await tick()
  same(changes[0], ['sync', {a: {newValue: 1}, b: {newValue: {x: [1, 2]}}}])
  same(changes.at(-1), ['sync', {a: {oldValue: 1, newValue: 2}}])
  // sync and local are separate
  same(await chrome.storage.local.get(null), {})
})

test('each extension has its own storage', async () => {
  const win = makeWindow()
  load(win, runtimeSource, 'runtime.js')
  await win.OpenLMSExtensions.chrome('one').storage.sync.set({k: 1})
  same(await win.OpenLMSExtensions.chrome('two').storage.sync.get(null), {})
})

test('install hooks run once per version, after OpenLMS defaults, before content reads', async () => {
  const win = makeWindow()
  win.htmlClasses.push('openlms-campus-dark')
  load(win, runtimeSource, 'runtime.js')
  win.OpenLMSExtensions.register('bettercanvas', {version: '5.12.6'})
  const chrome = win.OpenLMSExtensions.chrome('bettercanvas')
  const reasons = []
  win.reasons = reasons
  // like Better Canvas's background.js: only fill keys that are missing
  load(
    win,
    `OpenLMSExtensions.chrome('bettercanvas').runtime.onInstalled.addListener(function (d) {
       globalThis.reasons.push(d.reason)
       var c = OpenLMSExtensions.chrome('bettercanvas')
       c.storage.sync.get(null, function (sync) {
         var add = {}
         var defs = {dark_mode: false, custom_domain: [''], gpa_calc: true, remind: true}
         Object.keys(defs).forEach(function (k) { if (sync[k] === undefined) add[k] = defs[k] })
         c.storage.sync.set(add)
       })
     })`,
    'background.js',
  )
  await tick()
  same(reasons, ['install'])
  const sync = await chrome.storage.sync.get(null)
  assert.equal(sync.dark_mode, true, 'dark mode follows OpenLMS')
  assert.equal(sync.auto_dark, false, 'not its own dark schedule')
  same(sync.custom_domain, ['http://127.0.0.1:3939'])
  assert.equal(sync.gpa_calc, false, 'OpenLMS shows its own GPA')
  assert.equal(sync.new_install, false, 'no settings popup on first launch')
  assert.equal(sync.remind, true, 'extension defaults fill the rest')
  // registering again (next page load) with the same version does not re-run
  chrome.runtime.onInstalled.addListener(d => reasons.push(d.reason))
  same(reasons, ['install'])
  // every page load sets dark mode from OpenLMS again
  win.htmlClasses.length = 0
  win.OpenLMSExtensions.register('bettercanvas', {version: '5.12.6'})
  assert.equal((await chrome.storage.sync.get('dark_mode')).dark_mode, false)
})

test('messages reach the extension listeners', async () => {
  const win = makeWindow()
  load(win, runtimeSource, 'runtime.js')
  win.OpenLMSExtensions.chrome('bettercanvas').runtime.onMessage.addListener(
    (msg, _sender, send) => {
      if (msg.message === 'getcolors') send(['#fff'])
    },
  )
  same(await win.OpenLMSExtensions.deliver('bettercanvas', {message: 'getcolors'}), ['#fff'])
  assert.equal(await win.OpenLMSExtensions.deliver('bettercanvas', {message: 'x'}), undefined)
})

test('generated wrappers give each extension its own chrome object', t => {
  if (!existsSync(new URL('VERSIONS', root)))
    return t.skip('run script/openlms/build-extensions first')
  for (const file of [
    'bettercanvas/js/openlms-content.js',
    'bettercanvas/js/openlms-background.js',
  ]) {
    const source = readFileSync(new URL(file, root), 'utf8')
    assert.match(source, /^\(function \(chrome, browser\) \{$/m, file)
    assert.match(
      source,
      /\}\)\.call\(window, window\.OpenLMSExtensions\.chrome\("[a-z-]+"\), undefined\);\s*$/,
      file,
    )
  }
})

test('every onInstalled listener runs', async () => {
  const win = makeWindow()
  load(win, runtimeSource, 'runtime.js')
  win.OpenLMSExtensions.register('demo', {version: '1'})
  const chrome = win.OpenLMSExtensions.chrome('demo')
  const ran = []
  chrome.runtime.onInstalled.addListener(d => ran.push(`a:${d.reason}`))
  chrome.runtime.onInstalled.addListener(d => ran.push(`b:${d.reason}`))
  await tick()
  same(ran, ['a:install', 'b:install'])
})
