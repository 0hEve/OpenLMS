// OpenLMS Grades page (public/openlms/extensions/grades.js): score history,
// what-if projection and GPA series math.
//   node --test test/openlms/
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(
  new URL('../../public/openlms/extensions/grades.js', import.meta.url),
  'utf8',
)

function loadGrades() {
  const win = {Date, JSON, Math, Promise, console}
  win.window = win
  vm.runInNewContext(source, win, {filename: 'grades.js'})
  return win.OpenLMSGrades
}

const plain = v => JSON.parse(JSON.stringify(v))
const day = d => new Date(2026, 8, d, 10).toISOString()
const midnight = d => new Date(2026, 8, d).getTime()

// A+ 97, A 93, A- 90, B+ 87, B 83, ... like Better Canvas's default bounds.
const scale = {
  pointsFor: score => (score >= 93 ? 4 : score >= 90 ? 3.7 : score >= 83 ? 3 : score >= 70 ? 2 : 0),
}

function assignment(points, score, gradedDay, extra = {}) {
  return {
    points_possible: points,
    grading_type: 'points',
    submission: score == null ? {score: null} : {score, graded_at: day(gradedDay)},
    ...extra,
  }
}

test('score history is the running score per day, unweighted', () => {
  const {scoreHistory} = loadGrades()
  const groups = [
    {
      id: 1,
      group_weight: 0,
      assignments: [
        assignment(10, 8, 2),
        assignment(10, 10, 2),
        assignment(20, 10, 5),
        assignment(10, null, 0),
        assignment(10, 0, 6, {omit_from_final_grade: true}),
        {...assignment(10, 0, 7), submission: {excused: true, score: 0, graded_at: day(7)}},
      ],
    },
  ]
  assert.deepEqual(plain(scoreHistory(groups, false)), [
    {t: midnight(2), score: 90},
    {t: midnight(5), score: 70},
  ])
})

test('weighted score history only counts groups with graded work', () => {
  const {scoreHistory} = loadGrades()
  const groups = [
    {id: 'hw', group_weight: 40, assignments: [assignment(10, 5, 1)]},
    {id: 'exam', group_weight: 60, assignments: [assignment(100, 90, 3)]},
  ]
  assert.deepEqual(plain(scoreHistory(groups, true)), [
    {t: midnight(1), score: 50},
    {t: midnight(3), score: 0.4 * 50 + 0.6 * 90},
  ])
})

test('what-if fills ungraded work with the chosen percent', () => {
  const {projectScore} = loadGrades()
  const groups = [
    {
      id: 1,
      group_weight: 0,
      assignments: [assignment(50, 40, 1), assignment(50, null, 0), assignment(0, null, 0)],
    },
  ]
  assert.deepEqual(plain(projectScore(groups, false, 100)), {score: 90, remaining: 50})
  assert.deepEqual(plain(projectScore(groups, false, 0)), {score: 40, remaining: 50})
})

test('GPA is credit weighted, adds honors/AP bonus and skips 0-credit or ungraded rows', () => {
  const {weightedGpa} = loadGrades()
  const result = weightedGpa(
    [
      {score: 95, credits: 3, bonus: 0},
      {score: 85, credits: 1, bonus: 1},
      {score: 50, credits: 0},
      {score: null, credits: 4},
    ],
    scale,
  )
  assert.deepEqual(plain(result), {gpa: (4 * 3 + 4 * 1) / 4, credits: 4})
  assert.equal(weightedGpa([{score: null, credits: 3}], scale), null)
})

test('GPA series carries each course forward to every day any score changed', () => {
  const {gpaSeries} = loadGrades()
  const series = gpaSeries(
    [
      {
        history: [
          {t: 1, score: 95},
          {t: 3, score: 85},
        ],
        credits: 1,
        bonus: 0,
      },
      {history: [{t: 2, score: 75}], credits: 1, bonus: 0},
    ],
    scale,
  )
  assert.deepEqual(plain(series), [
    {t: 1, gpa: 4},
    {t: 2, gpa: 3},
    {t: 3, gpa: 2.5},
  ])
})
