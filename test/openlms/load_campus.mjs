// Loads public/openlms/extensions/campus.js into a fake window for tests.
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(
  new URL('../../public/openlms/extensions/campus.js', import.meta.url),
  'utf8',
)

export function loadCampus({dark = false} = {}) {
  const classes = new Set()
  const win = {
    document: {
      readyState: 'loading',
      currentScript: {getAttribute: name => (name === 'data-dark' ? String(dark) : null)},
      documentElement: {
        classList: {
          add: c => classes.add(c),
          remove: c => classes.delete(c),
          toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
          contains: c => classes.has(c),
        },
      },
      addEventListener() {},
      getElementById: () => null,
      cookie: '',
    },
    localStorage: {getItem: () => null, setItem() {}},
    sessionStorage: {getItem: () => null, setItem() {}},
    navigator: {platform: 'MacIntel'},
    location: {pathname: '/', origin: 'http://127.0.0.1:3939'},
    Date,
    JSON,
    Math,
    Promise,
    console,
  }
  win.window = win
  win.top = win
  vm.runInNewContext(source, win, {filename: 'campus.js'})
  return {campus: win.OpenLMSCampus, classes, win}
}
