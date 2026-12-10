// OpenLMS campus shell (public/openlms/extensions/campus.js): GPA and streak math.
//   node --test test/openlms/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {loadCampus} from './load_campus.mjs'

const plain = v => JSON.parse(JSON.stringify(v))

test('reserves the sidebar and sets the theme before first paint', () => {
  const {classes} = loadCampus()
  assert.ok(classes.has('openlms-campus'))
  assert.ok(!classes.has('openlms-campus-dark'))
  assert.ok(loadCampus({dark: true}).classes.has('openlms-campus-dark'))
})

test('GPA is credit weighted on the default or a custom scale', () => {
  const {campus} = loadCampus()
  const scale = campus.gpaScale()
  assert.equal(scale.letterFor(91), 'A-')
  assert.equal(scale.pointsFor(84), 3)
  assert.equal(scale.max, 4.3)
  // 3.7 * 3 + 3.0 * 1 over 4 credits; 0 credits and ungraded rows are skipped, a real 0% counts
  const rows = [
    {score: 91, credits: 3},
    {score: 84, credits: 1},
    {score: 50, credits: 0},
    {score: null, credits: 4},
  ]
  const result = campus.weightedGpa(rows, scale)
  assert.equal(result.gpa.toFixed(3), '3.525')
  assert.equal(result.credits, 4)
  assert.equal(campus.weightedGpa([{score: 0, credits: 1}], scale).gpa, 0)
  assert.equal(campus.weightedGpa([{score: null, credits: 1}], scale), null)

  const custom = campus.gpaScale({
    A: {cutoff: 90, gpa: 4},
    B: {cutoff: 80, gpa: 3},
    F: {cutoff: 0, gpa: 0},
  })
  assert.deepEqual(plain(custom.letters), ['A', 'B', 'F'])
  assert.equal(custom.letterFor(91), 'A')
  assert.equal(custom.max, 4)

  // credits default to 1; 0 leaves a course out
  assert.equal(campus.creditsFor({credits: {1: 4, 2: 0}}, '1'), 4)
  assert.equal(campus.creditsFor({credits: {1: 4, 2: 0}}, '2'), 0)
  assert.equal(campus.creditsFor({}, '3'), 1)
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

test('notifications: unread first, each group newest first by arrival', () => {
  const {campus} = loadCampus()
  const items = [
    {id: 1, read_state: true, created_at: '2026-12-01T00:00:00Z'},
    {id: 2, read_state: false, created_at: '2026-12-02T00:00:00Z'},
    {id: 3, read_state: true, created_at: '2026-12-05T00:00:00Z'},
    {id: 4, read_state: false, created_at: '2026-12-04T00:00:00Z'},
  ]
  assert.deepEqual(
    campus.sortActivity(items).map(item => item.id),
    [4, 2, 3, 1],
  )
})

test('a course keeps its first color when others are added, renamed or removed', () => {
  const {campus} = loadCampus()
  const course = id => ({id})
  // First run: each course keeps the color it already showed (its place in the list).
  const first = plain(campus.newCourseColors([course(7), course(3), course(9)], {}))
  assert.deepEqual(first, {course_7: '#e8443b', course_3: '#2fa36b', course_9: '#2f6fde'})
  // Saved colors stay, whatever the order: nothing new to save.
  assert.deepEqual(plain(campus.newCourseColors([course(9), course(3)], first)), {})
  // A new course whose place color is taken gets the first free color.
  const saved = {course_7: '#E8443B', course_3: '#2fa36b'}
  assert.deepEqual(plain(campus.newCourseColors([course(12), course(3), course(7)], saved)), {
    course_12: '#2f6fde',
  })
})
