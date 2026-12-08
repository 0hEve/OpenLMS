/*
 * OpenLMS Grades page (/grades): term and cumulative GPA, how they evolved,
 * goals, and each course's score over the term with a what-if projection.
 *
 * Course and term names come from the page (users#grades); grades come from
 * the Canvas REST API, so only posted grades show. The GPA scale, credits and
 * honors/AP weights are Better Canvas's GPA settings, shared with the
 * dashboard rail (campus.js). Goals and credit overrides are saved in Canvas
 * user custom data.
 */
;(function () {
  'use strict'

  var DAY = 864e5

  // ---- math (pure; test/openlms/grades_test.mjs) --------------------------

  function counts(assignment) {
    return !assignment.omit_from_final_grade && assignment.grading_type !== 'not_graded'
  }

  function startOfDay(t) {
    var d = new Date(t)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }

  // Canvas's current score from per-group totals: weighted groups scale by
  // the weight of the groups that have graded work, like Canvas does.
  function scoreFromTotals(totals, groups, weighted) {
    var sum = 0
    var weight = 0
    var score = 0
    var possible = 0
    groups.forEach(function (group) {
      var total = totals[group.id]
      if (!total || !total.possible) return
      score += total.score
      possible += total.possible
      var w = group.group_weight || 0
      if (w > 0) {
        sum += (w * total.score) / total.possible
        weight += w
      }
    })
    if (weighted && weight > 0) return (sum / weight) * 100
    return possible ? (score / possible) * 100 : null
  }

  // The course's current score after each day it got a grade.
  function scoreHistory(groups, weighted) {
    var events = []
    groups.forEach(function (group) {
      ;(group.assignments || []).forEach(function (a) {
        var s = a.submission
        if (!counts(a) || !s || s.excused || typeof s.score !== 'number') return
        var t = Date.parse(s.graded_at || s.posted_at || s.submitted_at || a.due_at || '')
        if (!t) return
        events.push({t: t, group: group.id, score: s.score, possible: a.points_possible || 0})
      })
    })
    events.sort(function (a, b) {
      return a.t - b.t
    })
    var totals = {}
    var points = []
    events.forEach(function (event) {
      var total = totals[event.group] || (totals[event.group] = {score: 0, possible: 0})
      total.score += event.score
      total.possible += event.possible
      var score = scoreFromTotals(totals, groups, weighted)
      if (score === null) return
      var day = startOfDay(event.t)
      var last = points[points.length - 1]
      if (last && last.t === day) last.score = score
      else points.push({t: day, score: score})
    })
    return points
  }

  // Score if every assignment still to be graded scores `percent`.
  function projectScore(groups, weighted, percent) {
    var totals = {}
    var remaining = 0
    groups.forEach(function (group) {
      var total = (totals[group.id] = {score: 0, possible: 0})
      ;(group.assignments || []).forEach(function (a) {
        if (!counts(a) || !(a.points_possible > 0)) return
        var s = a.submission
        if (s && s.excused) return
        if (s && typeof s.score === 'number') {
          total.score += s.score
          total.possible += a.points_possible
        } else {
          total.score += (a.points_possible * percent) / 100
          total.possible += a.points_possible
          remaining += a.points_possible
        }
      })
    })
    return {score: scoreFromTotals(totals, groups, weighted), remaining: remaining}
  }

  // Credit-weighted GPA of rows {score, credits, bonus}; null without any.
  function weightedGpa(rows, scale) {
    var points = 0
    var credits = 0
    rows.forEach(function (row) {
      if (typeof row.score !== 'number' || !(row.credits > 0)) return
      points += (scale.pointsFor(row.score) + (row.bonus || 0)) * row.credits
      credits += row.credits
    })
    return credits ? {gpa: points / credits, credits: credits} : null
  }

  // GPA on every day any course's score changed, from each course's history.
  function gpaSeries(series, scale) {
    var days = {}
    series.forEach(function (s) {
      s.history.forEach(function (p) {
        days[p.t] = true
      })
    })
    return Object.keys(days)
      .map(Number)
      .sort(function (a, b) {
        return a - b
      })
      .map(function (day) {
        var rows = series.map(function (s) {
          var score = null
          s.history.forEach(function (p) {
            if (p.t <= day) score = p.score
          })
          return {score: score, credits: s.credits, bonus: s.bonus}
        })
        var result = weightedGpa(rows, scale)
        return result && {t: day, gpa: result.gpa}
      })
      .filter(Boolean)
  }

  window.OpenLMSGrades = {
    scoreHistory: scoreHistory,
    projectScore: projectScore,
    weightedGpa: weightedGpa,
    gpaSeries: gpaSeries,
  }

  var campus = window.OpenLMSCampus
  var page = typeof document !== 'undefined' && document.getElementById('openlms-grades')
  if (!page || !campus) return

  // ---- data ---------------------------------------------------------------

  var h = campus.h
  var api = campus.api
  var meta = (window.ENV && window.ENV.OPENLMS_GRADES) || {courses: [], terms: []}
  var GOALS_URL = campus.gradeSettingsUrl
  var MODE_KEY = 'openlms.grades.mode'
  var COLORS = ['#e8443b', '#2fa36b', '#2f6fde', '#9b51e0', '#e5892a', '#0e9aa7', '#d6447f']

  var state = {
    mode: readMode(),
    whatIf: {},
    goals: {termGoal: null, classGoals: {}, credits: {}},
    options: {},
    scale: campus.gpaScale({}),
    courses: [],
    terms: {},
  }

  function readMode() {
    try {
      return window.localStorage.getItem(MODE_KEY) === 'whatif' ? 'whatif' : 'real'
    } catch (_e) {
      return 'real'
    }
  }

  function saveGoals() {
    return api(GOALS_URL, {method: 'PUT', body: {ns: 'edu.openlms', data: state.goals}}).catch(
      function () {
        toast('Could not save. Try again.')
      },
    )
  }

  function loadGoals() {
    return campus.gradeSettings().then(function (data) {
      return {
        termGoal: data.termGoal != null && data.termGoal !== '' ? Number(data.termGoal) : null,
        classGoals: data.classGoals || {},
        credits: data.credits || {},
      }
    })
  }

  function creditsFor(course) {
    var own = state.goals.credits[course.id]
    if (own != null && own !== '') return Number(own)
    var card = (state.options.custom_cards || {})[course.id]
    if (card && (card.hidden || card.weight === 'dnc')) return 0
    var credits = card ? parseFloat(card.credits) : NaN
    return isNaN(credits) ? 1 : credits
  }

  function bonusFor(course) {
    if (state.options.gpa_calc_weighted === false) return 0
    var card = (state.options.custom_cards || {})[course.id]
    return (card && campus.weightBonus[card.weight]) || 0
  }

  function termFor(course) {
    var term = state.terms[course.term_id] || {}
    var start = Date.parse(term.start_at || course.start_at || '') || null
    var end = Date.parse(term.end_at || course.end_at || '') || null
    return {
      id: course.term_id,
      name: term.default || !term.name ? 'Term' : term.name,
      start: start,
      end: end,
    }
  }

  function load() {
    meta.terms.forEach(function (term) {
      state.terms[term.id] = term
    })
    var enrollmentsUrl =
      '/api/v1/users/self/enrollments?type[]=StudentEnrollment&state[]=active&state[]=completed&per_page=100'
    return Promise.all([campus.gpaOptions(), api(enrollmentsUrl), loadGoals()]).then(
      function (results) {
        state.options = results[0] || {}
        state.scale = campus.gpaScale(state.options)
        state.goals = results[2]
        var grades = {}
        results[1].forEach(function (e) {
          grades[String(e.course_id)] = e
        })
        state.courses = meta.courses
          .filter(function (c) {
            return grades[c.id]
          })
          .map(function (c, i) {
            var e = grades[c.id]
            var past = c.concluded || e.enrollment_state === 'completed'
            var g = e.grades || {}
            var score = past ? g.final_score : g.current_score
            // A grade typed into Better Canvas's GPA calculator wins, as on the dashboard.
            var card = (state.options.custom_cards || {})[c.id]
            if (!past && card && card.gr != null && card.gr !== '') score = parseFloat(card.gr)
            return {
              id: c.id,
              code: c.code || c.name,
              name: c.name,
              term_id: c.term_id,
              start_at: c.start_at,
              end_at: c.end_at,
              weighted: !!c.weighted,
              color: c.color || COLORS[i % COLORS.length],
              past: past,
              score: typeof score === 'number' && !isNaN(score) ? score : null,
              groups: null,
              history: [],
            }
          })
        var current = state.courses.filter(function (c) {
          return !c.past
        })
        return Promise.all(
          current.map(function (course) {
            return api(
              '/api/v1/courses/' +
                course.id +
                '/assignment_groups?include[]=assignments&include[]=submission' +
                '&exclude_response_fields[]=description&exclude_response_fields[]=rubric&per_page=100',
            )
              .then(function (groups) {
                course.groups = groups
                course.history = scoreHistory(groups, course.weighted)
              })
              .catch(function () {
                course.groups = []
              })
          }),
        )
      },
    )
  }

  // ---- derived ------------------------------------------------------------

  function currentCourses() {
    return state.courses.filter(function (c) {
      return !c.past
    })
  }

  function whatIfPercent(course) {
    var value = state.whatIf[course.id]
    if (typeof value === 'number') return value
    return typeof course.score === 'number' ? Math.round(course.score) : 90
  }

  // The score shown for a course: official, or projected in what-if mode.
  function shownScore(course) {
    if (state.mode !== 'whatif' || course.past || !course.groups) return course.score
    var projection = projectScore(course.groups, course.weighted, whatIfPercent(course))
    return projection.remaining ? projection.score : course.score
  }

  function rowFor(course, score) {
    return {score: score, credits: creditsFor(course), bonus: bonusFor(course)}
  }

  function termGpa() {
    return weightedGpa(
      currentCourses().map(function (c) {
        return rowFor(c, shownScore(c))
      }),
      state.scale,
    )
  }

  function cumulativeGpa() {
    return weightedGpa(
      state.courses.map(function (c) {
        return rowFor(c, shownScore(c))
      }),
      state.scale,
    )
  }

  // Past terms, newest first, each with its courses and GPA.
  function pastTerms() {
    var byTerm = {}
    state.courses.forEach(function (course) {
      if (!course.past) return
      var term = termFor(course)
      var key = term.id || 'none'
      if (!byTerm[key]) byTerm[key] = {term: term, courses: []}
      byTerm[key].courses.push(course)
    })
    return Object.keys(byTerm)
      .map(function (key) {
        var entry = byTerm[key]
        var result = weightedGpa(
          entry.courses.map(function (c) {
            return rowFor(c, c.score)
          }),
          state.scale,
        )
        entry.gpa = result && result.gpa
        entry.credits = result ? result.credits : 0
        return entry
      })
      .sort(function (a, b) {
        return (b.term.end || 0) - (a.term.end || 0)
      })
  }

  // Term GPA and cumulative GPA over time: one point per past term, then
  // this term day by day.
  function trendSeries() {
    var past = pastTerms().slice().reverse()
    var termPoints = []
    var cumulative = []
    var carried = []
    past.forEach(function (entry) {
      carried = carried.concat(
        entry.courses.map(function (c) {
          return rowFor(c, c.score)
        }),
      )
      // A past term without dates still counts toward the cumulative line;
      // it just gets no point of its own.
      if (entry.gpa == null || !entry.term.end) return
      termPoints.push({t: entry.term.end, gpa: entry.gpa, label: entry.term.name})
      var cum = weightedGpa(carried, state.scale)
      if (cum) cumulative.push({t: entry.term.end, gpa: cum.gpa, label: entry.term.name})
    })
    var current = currentCourses()
    var daily = gpaSeries(
      current.map(function (c) {
        var history = c.history.slice()
        if (typeof c.score === 'number') history.push({t: startOfDay(Date.now()), score: c.score})
        return {history: history, credits: creditsFor(c), bonus: bonusFor(c)}
      }),
      state.scale,
    )
    daily.forEach(function (point) {
      var rows = carried.concat(
        current.map(function (c) {
          var score = null
          c.history.forEach(function (p) {
            if (p.t <= point.t) score = p.score
          })
          if (point.t >= startOfDay(Date.now())) score = c.score
          return rowFor(c, score)
        }),
      )
      var cum = weightedGpa(rows, state.scale)
      if (cum) cumulative.push({t: point.t, gpa: cum.gpa})
    })
    return {term: termPoints.concat(daily), cumulative: cumulative}
  }

  function goalCutoff(course) {
    var letter = state.goals.classGoals[course.id]
    var bound = letter && state.scale.bounds[letter]
    return bound ? {letter: letter, cutoff: bound.cutoff} : null
  }

  // ---- formatting ---------------------------------------------------------

  function fmtGpa(value) {
    return typeof value === 'number' ? value.toFixed(2) : '–'
  }
  function fmtPct(value) {
    return typeof value === 'number' ? value.toFixed(2) + '%' : '–'
  }
  function fmtDate(t) {
    return new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})
  }
  function fmtMonthYear(t) {
    return new Date(t).toLocaleDateString(undefined, {month: 'short', year: 'numeric'})
  }

  var SVG_NS = 'http://www.w3.org/2000/svg'
  function svg(tag, attrs, children) {
    var el = document.createElementNS(SVG_NS, tag)
    Object.keys(attrs || {}).forEach(function (key) {
      if (attrs[key] != null) el.setAttribute(key, attrs[key])
    })
    ;[].concat(children || []).forEach(function (child) {
      if (child) el.appendChild(child)
    })
    return el
  }
  function pathFrom(points) {
    return points
      .map(function (p, i) {
        return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)
      })
      .join(' ')
  }

  var toastTimer = null
  function toast(text) {
    var el = document.querySelector('.olg-toast')
    if (!el) document.body.appendChild((el = h('div', {class: 'olg-toast', role: 'status'})))
    el.textContent = text
    el.classList.add('is-visible')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () {
      el.classList.remove('is-visible')
    }, 2600)
  }

  // ---- charts -------------------------------------------------------------

  // A course's score over the term, its goal line and the projection.
  function sparkline(course) {
    var W = 260
    var H = 84
    var PAD_L = 16
    var PAD_R = 10
    var PAD_T = 8
    var PAD_B = 8
    var history = course.history.slice()
    var today = startOfDay(Date.now())
    var shown = shownScore(course)
    if (typeof course.score === 'number') {
      var last = history[history.length - 1]
      if (!last || last.t < today) history.push({t: today, score: course.score})
      else last.score = course.score
    }
    if (!history.length) return h('div', {class: 'olg-spark-empty', text: 'No graded work yet'})
    var term = termFor(course)
    var end = term.end && term.end > today ? term.end : today + 7 * DAY
    var start = Math.min(history[0].t, term.start || history[0].t)
    var goal = goalCutoff(course)
    var values = history.map(function (p) {
      return p.score
    })
    if (typeof shown === 'number') values.push(shown)
    if (goal) values.push(goal.cutoff)
    var lo = Math.max(0, Math.min.apply(null, values) - 4)
    var hi = Math.max.apply(null, values) + 3
    var x = function (t) {
      return PAD_L + ((t - start) / Math.max(end - start, DAY)) * (W - PAD_L - PAD_R)
    }
    var y = function (v) {
      return PAD_T + (1 - (v - lo) / Math.max(hi - lo, 1)) * (H - PAD_T - PAD_B)
    }
    var pts = history.map(function (p) {
      return [x(p.t), y(p.score)]
    })
    var children = []
    var area = pts.concat([
      [pts[pts.length - 1][0], H - PAD_B],
      [pts[0][0], H - PAD_B],
    ])
    children.push(
      svg('path', {d: pathFrom(area) + ' Z', class: 'olg-spark-area', fill: course.color}),
    )
    if (goal) {
      children.push(
        svg('line', {
          x1: PAD_L,
          x2: W - PAD_R,
          y1: y(goal.cutoff),
          y2: y(goal.cutoff),
          class: 'olg-spark-goal',
        }),
      )
      var label = svg('text', {x: 0, y: y(goal.cutoff) + 3.5, class: 'olg-spark-goal-label'})
      label.textContent = goal.letter
      children.push(label)
    }
    children.push(svg('path', {d: pathFrom(pts), class: 'olg-spark-line', stroke: course.color}))
    pts.forEach(function (p, i) {
      if (pts.length > 14 && i % 2 && i !== pts.length - 1) return
      children.push(svg('circle', {cx: p[0], cy: p[1], r: 2.6, fill: course.color}))
    })
    var lastPt = pts[pts.length - 1]
    var projected = typeof shown === 'number' ? shown : course.score
    var proj = [x(end), y(projected)]
    children.push(
      svg('path', {d: pathFrom([lastPt, proj]), class: 'olg-spark-proj', stroke: course.color}),
    )
    children.push(
      svg('circle', {
        cx: proj[0],
        cy: proj[1],
        r: 3.6,
        class: 'olg-spark-proj-dot',
        stroke: course.color,
      }),
    )
    var chart = svg(
      'svg',
      {
        viewBox: '0 0 ' + W + ' ' + H,
        class: 'olg-spark',
        role: 'img',
        'aria-label':
          course.code +
          ' score from ' +
          fmtDate(history[0].t) +
          ' to today: ' +
          fmtPct(history[0].score) +
          ' to ' +
          fmtPct(course.score),
      },
      children,
    )
    return h('div', {class: 'olg-spark-wrap'}, [
      chart,
      h('div', {class: 'olg-spark-axis'}, [
        h('span', {text: fmtDate(history[0].t)}),
        h('span', {text: term.end && term.end > today ? 'Today · Projected' : 'Today'}),
      ]),
    ])
  }

  // Term GPA and cumulative GPA over time, with the goal and a hover readout.
  function trendChart() {
    var data = trendSeries()
    var all = data.term.concat(data.cumulative)
    if (all.length < 2) {
      return h('div', {class: 'olg-trend-empty'}, [
        h('p', {text: 'Your trend builds as grades come in.'}),
      ])
    }
    var W = 640
    var H = 210
    var PAD_L = 34
    var PAD_R = 14
    var PAD_T = 14
    var PAD_B = 26
    var goal = state.goals.termGoal
    var values = all.map(function (p) {
      return p.gpa
    })
    if (goal) values.push(goal)
    var lo = Math.max(0, Math.floor((Math.min.apply(null, values) - 0.2) * 2) / 2)
    var hi = Math.min(state.scale.max, Math.ceil((Math.max.apply(null, values) + 0.1) * 2) / 2)
    if (hi <= lo) hi = lo + 0.5
    var t0 = Math.min.apply(
      null,
      all.map(function (p) {
        return p.t
      }),
    )
    var t1 = Math.max(
      startOfDay(Date.now()),
      Math.max.apply(
        null,
        all.map(function (p) {
          return p.t
        }),
      ),
    )
    var x = function (t) {
      return PAD_L + ((t - t0) / Math.max(t1 - t0, DAY)) * (W - PAD_L - PAD_R)
    }
    var y = function (v) {
      return PAD_T + (1 - (v - lo) / (hi - lo)) * (H - PAD_T - PAD_B)
    }
    var children = []
    var step = hi - lo > 1.5 ? 1 : 0.5
    for (var v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
      children.push(svg('line', {x1: PAD_L, x2: W - PAD_R, y1: y(v), y2: y(v), class: 'olg-grid'}))
      var tick = svg('text', {x: PAD_L - 8, y: y(v) + 4, class: 'olg-tick', 'text-anchor': 'end'})
      tick.textContent = v.toFixed(1)
      children.push(tick)
    }
    // Month ticks along the bottom, at most six.
    var months = []
    var m = new Date(t0)
    m.setDate(1)
    m.setHours(0, 0, 0, 0)
    while (m.getTime() <= t1) {
      if (m.getTime() >= t0) months.push(m.getTime())
      m.setMonth(m.getMonth() + 1)
    }
    var every = Math.max(1, Math.ceil(months.length / 6))
    months.forEach(function (t, i) {
      if (i % every) return
      var label = svg('text', {x: x(t), y: H - 6, class: 'olg-tick', 'text-anchor': 'middle'})
      label.textContent = new Date(t).toLocaleDateString(undefined, {
        month: 'short',
        year: months.length > 8 || new Date(t).getMonth() === 0 ? '2-digit' : undefined,
      })
      children.push(label)
    })
    if (goal && goal >= lo && goal <= hi) {
      children.push(
        svg('line', {x1: PAD_L, x2: W - PAD_R, y1: y(goal), y2: y(goal), class: 'olg-goal-line'}),
      )
      var goalLabel = svg('text', {
        x: W - PAD_R,
        y: y(goal) - 6,
        class: 'olg-goal-label',
        'text-anchor': 'end',
      })
      goalLabel.textContent = 'Goal ' + goal.toFixed(2)
      children.push(goalLabel)
    }
    function line(points, cls) {
      if (!points.length) return
      var pts = points.map(function (p) {
        return [x(p.t), y(p.gpa)]
      })
      if (cls === 'olg-trend-term') {
        var area = pts.concat([
          [pts[pts.length - 1][0], H - PAD_B],
          [pts[0][0], H - PAD_B],
        ])
        children.push(svg('path', {d: pathFrom(area) + ' Z', class: 'olg-trend-area'}))
      }
      children.push(svg('path', {d: pathFrom(pts), class: cls}))
      points.forEach(function (p, i) {
        if (p.label || i === points.length - 1)
          children.push(svg('circle', {cx: pts[i][0], cy: pts[i][1], r: 3.5, class: cls + '-dot'}))
      })
    }
    line(data.cumulative, 'olg-trend-cum')
    line(data.term, 'olg-trend-term')
    var cursor = svg('line', {y1: PAD_T, y2: H - PAD_B, class: 'olg-cursor', visibility: 'hidden'})
    children.push(cursor)
    var hit = svg('rect', {
      x: PAD_L,
      y: 0,
      width: W - PAD_L - PAD_R,
      height: H,
      fill: 'transparent',
    })
    children.push(hit)
    var chart = svg(
      'svg',
      {
        viewBox: '0 0 ' + W + ' ' + H,
        class: 'olg-trend-svg',
        role: 'img',
        'aria-label':
          'GPA over time. Term GPA ' +
          fmtGpa(data.term[data.term.length - 1] && data.term[data.term.length - 1].gpa) +
          ', cumulative ' +
          fmtGpa(
            data.cumulative[data.cumulative.length - 1] &&
              data.cumulative[data.cumulative.length - 1].gpa,
          ) +
          '.',
      },
      children,
    )
    var tip = h('div', {class: 'olg-tip', hidden: true})
    function nearest(points, t) {
      var best = null
      points.forEach(function (p) {
        if (p.t <= t + DAY / 2 && (!best || p.t > best.t)) best = p
      })
      return best
    }
    hit.addEventListener('mousemove', function (event) {
      var box = chart.getBoundingClientRect()
      var px = ((event.clientX - box.left) / box.width) * W
      var t = t0 + ((px - PAD_L) / (W - PAD_L - PAD_R)) * (t1 - t0)
      var term = nearest(data.term, t)
      var cum = nearest(data.cumulative, t)
      if (!term && !cum) return
      var at = (term || cum).t
      cursor.setAttribute('x1', x(at))
      cursor.setAttribute('x2', x(at))
      cursor.setAttribute('visibility', 'visible')
      tip.textContent = ''
      tip.appendChild(h('strong', {text: (term && term.label) || fmtDate(at)}))
      if (term) tip.appendChild(h('span', {text: 'Term GPA ' + fmtGpa(term.gpa)}))
      if (cum) tip.appendChild(h('span', {text: 'Cumulative ' + fmtGpa(cum.gpa)}))
      tip.hidden = false
      var left = (x(at) / W) * box.width
      tip.style.left = Math.min(Math.max(left, 60), box.width - 60) + 'px'
    })
    hit.addEventListener('mouseleave', function () {
      cursor.setAttribute('visibility', 'hidden')
      tip.hidden = true
    })
    return h('div', {class: 'olg-trend-chart'}, [
      chart,
      tip,
      h('div', {class: 'olg-legend'}, [
        h('span', {class: 'olg-key olg-key-term', text: 'Term GPA'}),
        h('span', {class: 'olg-key olg-key-cum', text: 'Cumulative'}),
      ]),
    ])
  }

  function ring(progress, color) {
    var r = 15
    var c = 2 * Math.PI * r
    return svg('svg', {viewBox: '0 0 36 36', class: 'olg-ring-svg', 'aria-hidden': 'true'}, [
      svg('circle', {cx: 18, cy: 18, r: r, class: 'olg-ring-track'}),
      progress > 0 &&
        svg('circle', {
          cx: 18,
          cy: 18,
          r: r,
          class: 'olg-ring-value',
          stroke: color,
          'stroke-dasharray':
            (c * Math.max(0, Math.min(progress, 1))).toFixed(2) + ' ' + c.toFixed(2),
          transform: 'rotate(-90 18 18)',
        }),
    ])
  }

  // ---- UI -----------------------------------------------------------------

  var ICON = {
    gear: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M8.6 2.5h2.8l.4 2.1 1.5.9 2-.8 1.4 2.4-1.6 1.4v1.8l1.6 1.4-1.4 2.4-2-.8-1.5.9-.4 2.1H8.6l-.4-2.1-1.5-.9-2 .8-1.4-2.4 1.6-1.4V9.1L3.3 7.7l1.4-2.4 2 .8 1.5-.9Z"/></svg>',
    arrow:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M6.5 13.5 13.5 6.5M7.5 6.5h6v6"/></svg>',
    sliders:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M3 5.5h7m4 0h3M3 14.5h3m4 0h7M3 10h11m3 0h0"/><circle cx="12" cy="5.5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="14.5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="15.5" cy="10" r="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  }

  function iconButton(icon, label, onclick, extra) {
    return h(
      'button',
      {
        type: 'button',
        class: 'olg-icon-btn ' + (extra || ''),
        'aria-label': label,
        title: label,
        onclick: onclick,
      },
      [h('span', {class: 'olg-icon', html: ICON[icon]})],
    )
  }

  var refs = {}

  function termGoalCard() {
    var card = h('section', {
      class: 'olg-card olg-term-goal',
      'aria-labelledby': 'olg-term-goal-title',
    })
    function fill(editing) {
      card.textContent = ''
      var result = termGpa()
      var gpa = result && result.gpa
      var goal = state.goals.termGoal
      var head = h('div', {class: 'olg-card-head'}, [
        h('div', null, [
          h('h2', {id: 'olg-term-goal-title', class: 'olg-card-title', text: 'Term goal'}),
          h('p', {
            class: 'olg-card-sub',
            text: !goal
              ? 'Set the GPA you are aiming for this term.'
              : gpa == null
                ? 'No graded courses yet.'
                : gpa >= goal
                  ? "Great! You've achieved your goal."
                  : (goal - gpa).toFixed(2) + ' below your goal.',
          }),
        ]),
        editing
          ? null
          : iconButton('gear', 'Set term goal', function () {
              fill(true)
            }),
      ])
      card.appendChild(head)
      if (editing) {
        var input = h('input', {
          type: 'number',
          class: 'olg-input',
          min: '0',
          max: String(state.scale.max),
          step: '0.01',
          value: goal != null ? goal.toFixed(2) : '',
          'aria-label': 'Term GPA goal',
          placeholder: (state.scale.max >= 4 ? 4 : state.scale.max).toFixed(2),
        })
        var form = h(
          'form',
          {
            class: 'olg-goal-form',
            onsubmit: function (event) {
              event.preventDefault()
              var value = input.value === '' ? null : Number(input.value)
              if (value != null && (isNaN(value) || value < 0 || value > state.scale.max)) {
                input.setCustomValidity('Enter a GPA from 0 to ' + state.scale.max.toFixed(1))
                input.reportValidity()
                return
              }
              state.goals.termGoal = value
              saveGoals()
              renderAll()
            },
          },
          [
            h('label', {class: 'olg-goal-form-label'}, ['Target GPA', input]),
            h('div', {class: 'olg-goal-form-actions'}, [
              h('button', {type: 'submit', class: 'olg-btn olg-btn-primary', text: 'Save'}),
              h('button', {
                type: 'button',
                class: 'olg-btn',
                text: 'Cancel',
                onclick: function () {
                  fill(false)
                },
              }),
            ]),
          ],
        )
        card.appendChild(form)
        input.focus()
        return
      }
      var progress = goal && gpa != null ? Math.min(gpa / goal, 1) : 0
      card.appendChild(
        h('div', {class: 'olg-term-goal-body'}, [
          h('div', {class: 'olg-big', text: fmtGpa(gpa)}),
          goal
            ? h('div', {class: 'olg-progress-wrap'}, [
                h('div', {class: 'olg-progress-labels'}, [
                  h('span', {class: 'olg-strong', text: Math.round(progress * 100) + '%'}),
                  h('span', {text: 'to target GPA ' + goal.toFixed(2)}),
                ]),
                h(
                  'div',
                  {
                    class: 'olg-progress',
                    role: 'progressbar',
                    'aria-valuemin': '0',
                    'aria-valuemax': '100',
                    'aria-valuenow': String(Math.round(progress * 100)),
                    'aria-label': 'Progress to term goal',
                  },
                  [h('span', {style: 'width:' + (progress * 100).toFixed(1) + '%'})],
                ),
              ])
            : h('button', {
                type: 'button',
                class: 'olg-btn olg-btn-primary',
                text: 'Set a goal',
                onclick: function () {
                  fill(true)
                },
              }),
        ]),
      )
    }
    fill(false)
    refs.termGoal = fill
    return card
  }

  function classGoalsCard() {
    var list = h('ul', {class: 'olg-class-goals'})
    currentCourses().forEach(function (course) {
      var goal = goalCutoff(course)
      var score = shownScore(course)
      var progress = goal && typeof score === 'number' ? score / (goal.cutoff || 1) : 0
      var select = h(
        'select',
        {
          class: 'olg-ring-select',
          'aria-label': 'Goal for ' + course.code,
          onchange: function () {
            if (select.value) state.goals.classGoals[course.id] = select.value
            else delete state.goals.classGoals[course.id]
            saveGoals()
            renderAll()
          },
        },
        [h('option', {value: '', text: 'No goal'})].concat(
          state.scale.letters.map(function (letter) {
            return h('option', {
              value: letter,
              text: letter + ' (' + state.scale.bounds[letter].cutoff + '%+)',
            })
          }),
        ),
      )
      select.value = goal ? goal.letter : ''
      list.appendChild(
        h('li', null, [
          h('span', {class: 'olg-dot', style: 'background:' + course.color}),
          h('span', {class: 'olg-class-code', text: course.code}),
          h(
            'span',
            {
              class: 'olg-ring' + (goal ? '' : ' is-empty') + (progress >= 1 ? ' is-done' : ''),
              title: goal
                ? progress >= 1
                  ? 'Goal reached: ' + goal.letter
                  : (goal.cutoff - score).toFixed(1) + '% to ' + goal.letter
                : 'Choose a goal',
            },
            [
              ring(goal ? progress : 0, course.color),
              h('span', {class: 'olg-ring-letter', text: goal ? goal.letter : '+'}),
              select,
            ],
          ),
        ]),
      )
    })
    if (!list.children.length)
      list.appendChild(h('li', {class: 'olg-muted', text: 'No current courses.'}))
    return h(
      'section',
      {class: 'olg-card olg-class-goals-card', 'aria-labelledby': 'olg-class-goals-title'},
      [
        h('div', {class: 'olg-card-head'}, [
          h('div', null, [
            h('h2', {id: 'olg-class-goals-title', class: 'olg-card-title', text: 'Class goals'}),
            h('p', {
              class: 'olg-card-sub',
              text: 'Pick a target letter; the ring fills as you get there.',
            }),
          ]),
        ]),
        list,
      ],
    )
  }

  function statCard(title, value, sub, change) {
    return h('section', {class: 'olg-card olg-stat'}, [
      h('h3', {class: 'olg-stat-title', text: title}),
      h('div', {class: 'olg-stat-main'}, [
        h('div', {class: 'olg-stat-value', text: value}),
        h('p', {class: 'olg-stat-sub', text: sub}),
      ]),
      change,
    ])
  }

  // "▲ 0.12 vs Spring 2026" under a stat.
  function delta(now, before, label) {
    if (typeof now !== 'number' || typeof before !== 'number') return null
    var diff = now - before
    var dir = Math.abs(diff) < 0.005 ? 'flat' : diff > 0 ? 'up' : 'down'
    return h('p', {class: 'olg-delta is-' + dir}, [
      h('strong', {
        text: (dir === 'up' ? '▲ ' : dir === 'down' ? '▼ ' : '± ') + Math.abs(diff).toFixed(2),
      }),
      ' ' + label,
    ])
  }

  function glance() {
    var term = termGpa()
    var cum = cumulativeGpa()
    var whatIf = state.mode === 'whatif'
    var termCount = currentCourses().filter(function (c) {
      return typeof shownScore(c) === 'number' && creditsFor(c) > 0
    }).length
    var past = pastTerms()
    var lastTerm = past.filter(function (entry) {
      return entry.gpa != null
    })[0]
    var before = weightedGpa(
      state.courses
        .filter(function (c) {
          return c.past
        })
        .map(function (c) {
          return rowFor(c, c.score)
        }),
      state.scale,
    )
    return h('div', {class: 'olg-glance'}, [
      statCard(
        whatIf ? 'What-if term GPA' : 'Current term GPA',
        fmtGpa(term && term.gpa),
        term
          ? termCount + (termCount === 1 ? ' course · ' : ' courses · ') + term.credits + ' credits'
          : 'No graded courses yet',
        lastTerm && term ? delta(term.gpa, lastTerm.gpa, 'vs ' + lastTerm.term.name) : null,
      ),
      statCard(
        whatIf ? 'What-if cumulative GPA' : 'Cumulative GPA',
        fmtGpa(cum && cum.gpa),
        cum
          ? (past.length ? past.length + 1 + ' terms · ' : 'This term · ') +
              cum.credits +
              ' credits'
          : '–',
        before && cum ? delta(cum.gpa, before.gpa, 'this term') : null,
      ),
      h('section', {class: 'olg-card olg-trend', 'aria-labelledby': 'olg-trend-title'}, [
        h('div', {class: 'olg-card-head'}, [
          h('h3', {id: 'olg-trend-title', class: 'olg-stat-title', text: 'GPA trend'}),
        ]),
        trendChart(),
      ]),
    ])
  }

  function classCard(course) {
    var card = h('article', {
      class: 'olg-card olg-class',
      'aria-labelledby': 'olg-class-' + course.id,
    })
    var body = h('div', {class: 'olg-class-body'})
    var foot = h('div', {class: 'olg-class-foot'})
    function fill() {
      var score = shownScore(course)
      var whatIf = state.mode === 'whatif' && score !== course.score
      body.textContent = ''
      body.appendChild(
        h('div', {class: 'olg-class-score'}, [
          h('div', null, [
            h('div', {class: 'olg-class-pct', text: fmtPct(score)}),
            h('div', {
              class: 'olg-class-pct-label',
              text: whatIf ? 'Projected score' : 'Percentage score',
            }),
          ]),
          h('div', {
            class: 'olg-class-letter',
            text: typeof score === 'number' ? state.scale.letterFor(score) : '–',
          }),
        ]),
      )
      body.appendChild(sparkline(course))
      foot.textContent = ''
      var goal = goalCutoff(course)
      var progress = goal && typeof score === 'number' ? Math.min(score / (goal.cutoff || 1), 1) : 0
      foot.appendChild(
        h('div', {class: 'olg-class-goal'}, [
          h('div', {class: 'olg-progress olg-progress-sm', 'aria-hidden': 'true'}, [
            h('span', {
              style: 'width:' + (progress * 100).toFixed(1) + '%;background:' + course.color,
            }),
          ]),
          h('span', {
            class: 'olg-class-goal-text',
            text: !goal
              ? 'No goal set'
              : typeof score !== 'number'
                ? 'Goal: ' + goal.letter
                : score >= goal.cutoff
                  ? 'Achieved your goal: ' + goal.letter
                  : (goal.cutoff - score).toFixed(1) + '% to your goal: ' + goal.letter,
          }),
        ]),
      )
      foot.appendChild(
        h('a', {
          class: 'olg-icon-btn',
          href: '/courses/' + course.id + '/grades',
          'aria-label': course.code + ' grades',
          title: 'Open ' + course.code + ' grades',
          html: '<span class="olg-icon">' + ICON.arrow + '</span>',
        }),
      )
    }
    card.appendChild(
      h('div', {class: 'olg-class-head'}, [
        h('span', {class: 'olg-dot', style: 'background:' + course.color}),
        h('h3', {id: 'olg-class-' + course.id, class: 'olg-class-code', text: course.code}),
        h('span', {class: 'olg-class-name', text: course.name}),
      ]),
    )
    card.appendChild(body)
    if (state.mode === 'whatif') {
      var projection = course.groups
        ? projectScore(course.groups, course.weighted, 0)
        : {remaining: 0}
      if (projection.remaining) {
        var value = whatIfPercent(course)
        var out = h('output', {class: 'olg-whatif-value', text: value + '%'})
        var slider = h('input', {
          type: 'range',
          min: '0',
          max: '100',
          step: '1',
          value: String(value),
          class: 'olg-range',
          'aria-label': 'Average on remaining ' + course.code + ' work',
          style: '--olg-c:' + course.color,
          oninput: function () {
            state.whatIf[course.id] = Number(slider.value)
            out.textContent = slider.value + '%'
            fill()
            refreshSummary()
          },
        })
        card.appendChild(
          h('div', {class: 'olg-whatif'}, [
            h('div', {class: 'olg-whatif-label'}, [
              h('span', {text: 'If you average'}),
              out,
              h('span', {text: 'on ' + Math.round(projection.remaining) + ' pts left'}),
            ]),
            slider,
          ]),
        )
      } else {
        card.appendChild(h('div', {class: 'olg-whatif olg-muted', text: 'Nothing left to grade.'}))
      }
    }
    card.appendChild(foot)
    fill()
    return card
  }

  function modeToggle() {
    function button(mode, label) {
      return h('button', {
        type: 'button',
        class: 'olg-seg-btn',
        'aria-pressed': String(state.mode === mode),
        text: label,
        onclick: function () {
          if (state.mode === mode) return
          state.mode = mode
          try {
            window.localStorage.setItem(MODE_KEY, mode)
          } catch (_e) {}
          renderAll()
        },
      })
    }
    return h('div', {class: 'olg-seg', role: 'group', 'aria-label': 'Grade view'}, [
      button('real', 'Real grade'),
      button('whatif', 'What if'),
    ])
  }

  function termHistory() {
    var rows = pastTerms()
    var current = currentCourses()
    var term = termGpa()
    var items = []
    if (current.length) {
      var t = termFor(current[0])
      items.push({
        name: t.name,
        start: t.start,
        end: t.end,
        gpa: term && term.gpa,
        credits: term ? term.credits : 0,
        courses: current,
        live: true,
      })
    }
    rows.forEach(function (row) {
      items.push({
        name: row.term.name,
        start: row.term.start,
        end: row.term.end,
        gpa: row.gpa,
        credits: row.credits,
        courses: row.courses,
      })
    })
    if (!items.length) return null
    return h('section', {class: 'olg-card olg-history', 'aria-labelledby': 'olg-history-title'}, [
      h(
        'ul',
        {class: 'olg-history-list'},
        items.map(function (item) {
          return h('li', {class: 'olg-history-row'}, [
            h('div', {class: 'olg-history-term'}, [
              h('strong', {text: item.name}),
              item.live ? h('span', {class: 'olg-pill', text: 'In progress'}) : null,
              h('span', {
                class: 'olg-muted',
                text:
                  item.start && item.end
                    ? fmtMonthYear(item.start) + ' – ' + fmtMonthYear(item.end)
                    : '',
              }),
            ]),
            h(
              'div',
              {class: 'olg-history-courses'},
              item.courses.map(function (course) {
                var score = item.live ? shownScore(course) : course.score
                return h(
                  'span',
                  {
                    class: 'olg-chip',
                    title: course.name + (typeof score === 'number' ? ' · ' + fmtPct(score) : ''),
                  },
                  [
                    h('span', {class: 'olg-dot', style: 'background:' + course.color}),
                    course.code,
                    h('b', {text: typeof score === 'number' ? state.scale.letterFor(score) : '–'}),
                  ],
                )
              }),
            ),
            h('div', {class: 'olg-history-gpa'}, [
              h('strong', {text: fmtGpa(item.gpa)}),
              h('span', {class: 'olg-muted', text: item.credits + ' cr'}),
            ]),
          ])
        }),
      ),
    ])
  }

  function settingsDialog() {
    var dialog = h('dialog', {class: 'olg-dialog', 'aria-labelledby': 'olg-settings-title'})
    var inputs = {}
    var rows = state.courses
      .slice()
      .sort(function (a, b) {
        return (a.past ? 1 : 0) - (b.past ? 1 : 0)
      })
      .map(function (course) {
        var input = h('input', {
          type: 'number',
          min: '0',
          step: '0.5',
          class: 'olg-input olg-input-sm',
          value: String(creditsFor(course)),
          'aria-label': 'Credits for ' + course.code,
        })
        inputs[course.id] = input
        return h('tr', null, [
          h('td', null, [
            h('span', {class: 'olg-dot', style: 'background:' + course.color}),
            ' ',
            course.code,
          ]),
          h('td', {class: 'olg-muted', text: course.past ? termFor(course).name : 'Current'}),
          h('td', null, [input]),
        ])
      })
    var openCustomize =
      window.OpenLMSExtensions && window.OpenLMSExtensions.openSettings
        ? h('button', {
            type: 'button',
            class: 'olg-btn',
            text: 'Edit GPA scale',
            onclick: function () {
              dialog.close()
              window.OpenLMSExtensions.openSettings('bettercanvas')
            },
          })
        : null
    dialog.appendChild(
      h(
        'form',
        {
          method: 'dialog',
          class: 'olg-dialog-body',
          onsubmit: function (event) {
            Object.keys(inputs).forEach(function (id) {
              var value = inputs[id].value
              if (value === '') delete state.goals.credits[id]
              else state.goals.credits[id] = Number(value)
            })
            saveGoals()
            syncBetterCanvasCredits()
            renderAll()
          },
        },
        [
          h('h2', {id: 'olg-settings-title', class: 'olg-card-title', text: 'Grade settings'}),
          h('p', {
            class: 'olg-card-sub',
            text: 'Credits weight each course in your GPA; 0 leaves it out. Letter bounds and honors/AP weights come from the GPA settings in Customize.',
          }),
          h('div', {class: 'olg-table-wrap'}, [
            h('table', {class: 'olg-table'}, [
              h('thead', null, [
                h('tr', null, [
                  h('th', {text: 'Course'}),
                  h('th', {text: 'Term'}),
                  h('th', {text: 'Credits'}),
                ]),
              ]),
              h('tbody', null, rows),
            ]),
          ]),
          h('div', {class: 'olg-dialog-actions'}, [
            openCustomize,
            h('span', {class: 'olg-spacer'}),
            h('button', {
              type: 'button',
              class: 'olg-btn',
              text: 'Cancel',
              onclick: function () {
                dialog.close()
              },
            }),
            h('button', {value: 'save', class: 'olg-btn olg-btn-primary', text: 'Save'}),
          ]),
        ],
      ),
    )
    dialog.addEventListener('close', function () {
      dialog.remove()
    })
    return dialog
  }

  // Keep the dashboard rail's GPA (Better Canvas credits) in step.
  function syncBetterCanvasCredits() {
    var chrome = campus.bettercanvas()
    var cards = state.options.custom_cards
    if (!chrome || !cards) return
    var changed = false
    Object.keys(state.goals.credits).forEach(function (id) {
      if (cards[id] && String(cards[id].credits) !== String(state.goals.credits[id])) {
        cards[id].credits = state.goals.credits[id]
        changed = true
      }
    })
    if (changed) chrome.storage.sync.set({custom_cards: cards})
  }

  function refreshSummary() {
    if (refs.termGoal) refs.termGoal(false)
    if (refs.glance) {
      var next = glance()
      refs.glance.replaceWith(next)
      refs.glance = next
    }
  }

  function renderAll() {
    var focusLabel = document.activeElement && document.activeElement.getAttribute('aria-label')
    page.textContent = ''
    var current = currentCourses()
    page.appendChild(
      h('div', {class: 'olg-head'}, [
        h('h1', {class: 'olg-title', text: 'Grades'}),
        h(
          'button',
          {
            type: 'button',
            class: 'olg-btn olg-settings',
            onclick: function () {
              var dialog = settingsDialog()
              document.body.appendChild(dialog)
              dialog.showModal()
            },
          },
          ['Settings', h('span', {class: 'olg-icon', html: ICON.sliders})],
        ),
      ]),
    )
    if (!state.courses.length) {
      page.appendChild(
        h('div', {class: 'olg-card olg-empty'}, [
          h('h2', {class: 'olg-card-title', text: 'No grades yet'}),
          h('p', {
            class: 'olg-card-sub',
            text: 'Once your AI faculty grades your work, your GPA, goals and trends show up here.',
          }),
        ]),
      )
      return
    }
    page.appendChild(h('div', {class: 'olg-goals'}, [termGoalCard(), classGoalsCard()]))
    page.appendChild(
      h('div', {class: 'olg-section-head'}, [
        h('h2', {class: 'olg-section-title', text: 'GPA at a glance'}),
      ]),
    )
    refs.glance = glance()
    page.appendChild(refs.glance)
    if (current.length) {
      page.appendChild(
        h('div', {class: 'olg-section-head'}, [
          h('h2', {class: 'olg-section-title', text: 'Class at a glance'}),
          modeToggle(),
          state.mode === 'whatif'
            ? h('span', {
                class: 'olg-muted olg-section-note',
                text: 'Drag a slider to see where a course and your GPA would land.',
              })
            : null,
        ]),
      )
      page.appendChild(h('div', {class: 'olg-classes'}, current.map(classCard)))
    }
    var history = termHistory()
    if (history) {
      page.appendChild(
        h('div', {class: 'olg-section-head'}, [
          h('h2', {id: 'olg-history-title', class: 'olg-section-title', text: 'Term history'}),
        ]),
      )
      page.appendChild(history)
    }
    if (focusLabel) {
      var again = page.querySelector('[aria-label="' + focusLabel.replace(/"/g, '\\"') + '"]')
      if (again) again.focus()
    }
  }

  page.appendChild(h('div', {class: 'olg-loading', role: 'status', text: 'Loading grades…'}))
  load()
    .then(renderAll)
    .catch(function () {
      page.textContent = ''
      page.appendChild(
        h('div', {class: 'olg-card olg-empty'}, [
          h('h2', {class: 'olg-card-title', text: 'Could not load grades'}),
          h('p', {class: 'olg-card-sub', text: 'Reload the page to try again.'}),
        ]),
      )
    })
})()
