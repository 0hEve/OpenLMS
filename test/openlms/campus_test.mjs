// OpenLMS campus shell (public/openlms/extensions/campus.js): GPA and streak math.
//   node --test test/openlms/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(
  new URL('../../public/openlms/extensions/campus.js', import.meta.url),
  'utf8',
)

function loadCampus() {
  const classes = new Set()
  const win = {
    document: {
      readyState: 'loading',
      documentElement: {
        classList: {
          add: c => classes.add(c),
          remove: c => classes.delete(c),
          toggle() {},
          contains: c => classes.has(c),
        },
      },
      addEventListener() {},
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
  return {campus: win.OpenLMSCampus, classes}
}

const plain = v => JSON.parse(JSON.stringify(v))

test('reserves the sidebar before first paint', () => {
  const {classes} = loadCampus()
  assert.ok(classes.has('openlms-campus'))
})

test('GPA uses Better Canvas bounds, credits, weights and custom grades', () => {
  const {campus} = loadCampus()
  const courses = [
    {id: '1', code: 'CHEM 110', score: 91},
    {id: '2', code: 'MATH 242', score: 84},
    {id: '3', code: 'ENGR 120', score: 77},
    {id: '4', code: 'UNIV 101', score: null},
  ]
  // default bounds: 91 -> A- 3.7, 84 -> B 3.0, 77 -> C+ 2.3
  let result = campus.computeGpa(courses, {})
  assert.equal(result.gpa.toFixed(2), '3.00')
  assert.deepEqual(plain(result.rows.map(r => r.letter)), ['A-', 'B', 'C+'])

  result = campus.computeGpa(courses, {
    custom_cards: {
      1: {credits: 4, weight: 'honors'},
      2: {credits: '3', gr: '95'},
      3: {credits: 1, weight: 'dnc'},
      4: {credits: 1, weight: 'regular'},
    },
  })
  // (3.7 + 0.5) * 4 + 4.0 * 3 = 28.8 over 7 credits; dnc and no grade skipped
  assert.equal(result.gpa.toFixed(2), (28.8 / 7).toFixed(2))
  assert.equal(result.rows.length, 2)

  // like Better Canvas: once it has a course list only listed courses count,
  // and 0 credits are skipped; a real 0% counts, as on the Grades page
  result = campus.computeGpa(courses, {
    gpa_calc_weighted: false,
    custom_cards: {1: {credits: 1, weight: 'ap'}, 2: {credits: 0}, 3: {credits: 1, gr: '0'}},
  })
  assert.equal(result.weighted, false)
  assert.equal(result.gpa.toFixed(2), '1.85')
  assert.equal(result.rows.length, 2)

  // credits set on the Grades page also count a course Better Canvas hides
  result = campus.computeGpa(courses, {custom_cards: {1: {credits: 1, hidden: true}}}, {1: 2})
  assert.equal(result.gpa.toFixed(2), '3.70')

  // credits set on the Grades page win over Better Canvas's
  result = campus.computeGpa(courses, {custom_cards: {1: {credits: 1}}}, {1: 1, 2: '3'})
  // 3.7 * 1 + 3.0 * 3 = 12.7 over 4 credits; course 2 counts though Better Canvas lacks it
  assert.equal(result.gpa.toFixed(2), (12.7 / 4).toFixed(2))

  assert.equal(campus.computeGpa([], {}).gpa, null)
})

test('streak counts days since the last missed due date', () => {
  const {campus} = loadCampus()
  const day = 864e5
  const ago = d => new Date(Date.now() - d * day - 1000).toISOString()
  const items = [
    {plannable_date: ago(20), submissions: {submitted: true}},
    {plannable_date: ago(9), submissions: {missing: true}},
    {
      plannable_date: ago(5),
      submissions: {missing: true},
      planner_override: {marked_complete: true},
    },
    {plannable_date: ago(4), submissions: {missing: true, excused: true}},
    {plannable_date: new Date(Date.now() + day).toISOString(), submissions: {missing: true}},
  ]
  assert.deepEqual(plain(campus.streakFrom(items)), {days: 9, tracked: true, missed: true})
  assert.deepEqual(plain(campus.streakFrom(items.slice(0, 1))), {
    days: 20,
    tracked: true,
    missed: false,
  })
  assert.deepEqual(plain(campus.streakFrom([])), {days: 0, tracked: false})
})
