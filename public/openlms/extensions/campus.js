/*
 * OpenLMS campus shell: the student-facing chrome around Canvas.
 *
 *   - The global navigation: Search, the pages, a course list with each
 *     course's color and its pages one click away, and Settings. A fixed
 *     sidebar on desktop widths, a drawer behind the mobile header's menu button.
 *   - Search (Cmd/Ctrl+K) over pages, courses and upcoming or recent work.
 *   - Dashboard right rail: streak, notifications and GPA.
 *   - Settings: dark mode and the GPA grade scale.
 *
 * Everything reads the learner's own data from the Canvas REST API. Loaded
 * synchronously in <head> so the layout and theme are set before first paint;
 * the DOM work waits for DOMContentLoaded.
 */
;(function () {
  'use strict'
  if (window.top !== window || window.OpenLMSCampus) return

  var root = document.documentElement
  var COLLAPSED_KEY = 'openlms.campus.collapsed'
  var SECTIONS_KEY = 'openlms.campus.sections'
  var COURSES_KEY = 'openlms.campus.courses.v2'

  function load(key, storage) {
    try {
      var raw = (storage || window.localStorage).getItem(key)
      return raw ? JSON.parse(raw) : null
    } catch (_e) {
      return null
    }
  }
  function save(key, value, storage) {
    try {
      ;(storage || window.localStorage).setItem(key, JSON.stringify(value))
    } catch (_e) {}
  }

  root.classList.add('openlms-campus')
  if (load(COLLAPSED_KEY)) root.classList.add('openlms-campus-collapsed')
  // Dark mode is the learner's dashboard theme preference (the <script> tag's
  // data-dark, from the server). Better Canvas follows it (runtime.js).
  var script = document.currentScript
  var dark = !!(script && script.getAttribute('data-dark') === 'true')
  root.classList.toggle('openlms-campus-dark', dark)

  var env = window.ENV || {}
  var isWidgetDashboard = !!(env.PREFERENCES && 'widget_dashboard_config' in env.PREFERENCES)

  // ---- helpers ------------------------------------------------------------

  function h(tag, attrs, children) {
    var el = document.createElement(tag)
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key]
      if (value == null || value === false) return
      if (key === 'text') el.textContent = value
      else if (key === 'html')
        el.innerHTML = value // trusted static markup only
      else if (key === 'class') el.className = value
      else if (key.slice(0, 2) === 'on') el.addEventListener(key.slice(2), value)
      else el.setAttribute(key, value === true ? '' : value)
    })
    ;[].concat(children || []).forEach(function (child) {
      if (child == null || child === false) return
      el.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
    })
    return el
  }

  var ICON = {
    chevronDown:
      '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="m4 6 4 4 4-4"/></svg>',
    chevronRight:
      '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="m6 4 4 4-4 4"/></svg>',
    search:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="m13.2 13.2 3.8 3.8"/></svg>',
    settings:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M3 5.5h7m4 0h3M3 14.5h3m4 0h7M3 10h11m3 0h0"/><circle cx="12" cy="5.5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="14.5" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="15.5" cy="10" r="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
    close:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="m5 5 10 10M15 5 5 15"/></svg>',
    dashboard:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M3.5 3.5h5v6h-5Zm8 0h5v3.5h-5Zm0 6.5h5v6.5h-5Zm-8 2.5h5v4h-5Z"/></svg>',
    courses:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M4 4.5A1.5 1.5 0 0 1 5.5 3H16v11.5H5.5A1.5 1.5 0 0 0 4 16Zm0 11.5A1.5 1.5 0 0 0 5.5 17.5H16v-3"/></svg>',
    calendar:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="4.5" width="14" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M3 8.5h14M7 2.8v3.4m6-3.4v3.4"/></svg>',
    inbox:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M3 11.5 5 4.5h10l2 7v4.5H3Zm0 0h4.2l1 2h3.6l1-2H17"/></svg>',
    mentor:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M4 7h7.5A1.5 1.5 0 0 1 13 8.5v4A1.5 1.5 0 0 1 11.5 14H7.5L4.5 16.5V14H4a1.5 1.5 0 0 1-1.5-1.5v-4A1.5 1.5 0 0 1 4 7Z"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M6.5 7V5A1.5 1.5 0 0 1 8 3.5h8A1.5 1.5 0 0 1 17.5 5v4A1.5 1.5 0 0 1 16 10.5h-.5v2.3L13 10.5"/></svg>',
    grades:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M3.5 16.5V9m4.5 7.5V4m4.5 12.5v-5m4.5 5V7"/></svg>',
    collapse:
      '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M3.5 3.5v13M15.5 6 11.5 10l4 4M11.5 10h6"/></svg>',
    flame:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ff8a1f" d="M12.6 2.2c.4 3-1.3 4.6-2.9 6.2C8.1 10 6.5 11.7 6.5 14.6A5.6 5.6 0 0 0 12 20.4a5.7 5.7 0 0 0 5.6-5.8c0-2.6-1.2-4-2.3-5.2-.2 1.3-.8 2.2-1.8 2.7.6-3.4-.2-6.9-.9-9.9Z"/><path fill="#ffc94d" d="M12.2 20.4a3 3 0 0 1-3-3c0-1.7 1-2.6 2-3.6.6-.6 1.2-1.3 1.4-2.3 1.4 1.2 2.6 2.9 2.6 5 0 2.2-1.3 3.9-3 3.9Z"/></svg>',
    flameOff:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#b8c0cc" d="M12.6 2.2c.4 3-1.3 4.6-2.9 6.2C8.1 10 6.5 11.7 6.5 14.6A5.6 5.6 0 0 0 12 20.4a5.7 5.7 0 0 0 5.6-5.8c0-2.6-1.2-4-2.3-5.2-.2 1.3-.8 2.2-1.8 2.7.6-3.4-.2-6.9-.9-9.9Z"/></svg>',
    bell: '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M5 8.5a5 5 0 0 1 10 0v3.2l1.5 2.3h-13L5 11.7Z"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M8.2 16.5a2 2 0 0 0 3.6 0"/></svg>',
    cap: '<svg viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="m10 4 8 4-8 4-8-4Z"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M5.5 9.8v3.6c1.2 1.2 2.7 1.8 4.5 1.8s3.3-.6 4.5-1.8V9.8M18 8v4.5"/></svg>',
  }

  var FALLBACK_COLORS = [
    '#e8443b',
    '#2fa36b',
    '#2f6fde',
    '#9b51e0',
    '#e5892a',
    '#0e9aa7',
    '#d6447f',
    '#64748b',
  ]

  function csrfToken() {
    var match = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/)
    return match ? decodeURIComponent(match[1]) : ''
  }

  function api(path, options) {
    var body = options && options.body
    var headers = {Accept: 'application/json', 'X-CSRF-Token': csrfToken()}
    if (body) headers['Content-Type'] = 'application/json'
    return fetch(path, {
      method: (options && options.method) || 'GET',
      credentials: 'same-origin',
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (response) {
      if (!response.ok) throw new Error(path + ' ' + response.status)
      return response.json()
    })
  }

  function isoDaysFromNow(days) {
    return new Date(Date.now() + days * 864e5).toISOString()
  }

  function initials(name) {
    var parts = String(name || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
    if (!parts.length) return '?'
    var first = parts[0][0]
    var last = parts.length > 1 ? parts[parts.length - 1][0] : ''
    return (first + last).toUpperCase()
  }

  function samePath(href) {
    try {
      var url = new URL(href, location.origin)
      if (url.origin !== location.origin) return false
      var here = location.pathname.replace(/\/$/, '') || '/'
      var there = url.pathname.replace(/\/$/, '') || '/'
      if (there === '/') return here === '/'
      return here === there || here.indexOf(there + '/') === 0
    } catch (_e) {
      return false
    }
  }

  // ---- courses ------------------------------------------------------------

  var coursesPromise = null

  // A course keeps the color it is first shown in. It is saved with the
  // learner's Canvas course colors, so adding, renaming or removing a course
  // never recolors another one; only the learner's own color pick changes it.
  // A new course takes the color its place in the list gives it, or the first
  // color no other course has.
  function newCourseColors(courses, saved) {
    var used = {}
    courses.forEach(function (course) {
      var color = saved['course_' + course.id]
      if (color) used[color.toLowerCase()] = true
    })
    var fresh = {}
    courses.forEach(function (course, index) {
      if (saved['course_' + course.id]) return
      var color = FALLBACK_COLORS[index % FALLBACK_COLORS.length]
      if (used[color]) {
        color =
          FALLBACK_COLORS.filter(function (c) {
            return !used[c]
          })[0] || color
      }
      used[color] = true
      fresh['course_' + course.id] = color
    })
    return fresh
  }

  function fetchCourses() {
    if (coursesPromise) return coursesPromise
    coursesPromise = Promise.all([
      api(
        '/api/v1/courses?enrollment_state=active&include[]=total_scores&include[]=current_grading_period_scores&include[]=favorites&per_page=100',
      ),
      api('/api/v1/users/self/colors').catch(function () {
        return null
      }),
    ]).then(function (results) {
      // Without the saved colors, color by place in the list but save nothing over them.
      var saved = results[1] && results[1].custom_colors
      var colors = saved || {}
      var listed = results[0]
        .filter(function (course) {
          return course && course.id && !course.access_restricted_by_date
        })
        .sort(function (a, b) {
          return String(a.course_code || a.name).localeCompare(String(b.course_code || b.name))
        })
      var fresh = newCourseColors(listed, colors)
      Object.keys(fresh).forEach(function (key) {
        colors[key] = fresh[key]
        if (saved) {
          api('/api/v1/users/self/colors/' + key, {method: 'PUT', body: {hexcode: fresh[key]}}).catch(
            function () {},
          )
        }
      })
      var courses = listed.map(function (course) {
        var enrollment = (course.enrollments || []).filter(function (e) {
          return e.type === 'student' || e.type === 'StudentEnrollment'
        })[0]
        var score = null
        if (enrollment) {
          score = enrollment.has_grading_periods
            ? enrollment.current_period_computed_current_score
            : enrollment.computed_current_score
        }
        return {
          id: String(course.id),
          name: course.name,
          code: course.course_code || course.name,
          color: colors['course_' + course.id],
          score: typeof score === 'number' ? score : null,
          grade: enrollment ? enrollment.computed_current_grade : null,
          credits: course.credit_hours,
          student: !!enrollment,
        }
      })
      save(COURSES_KEY, courses, window.sessionStorage)
      return courses
    })
    return coursesPromise
  }

  // ---- sidebar ------------------------------------------------------------

  var sidebar = null
  var sectionsState = load(SECTIONS_KEY) || {}

  // The global pages; the inbox id is what refreshInboxBadge() looks for.
  var PAGES = [
    {id: 'dashboard', label: 'Dashboard', href: '/', icon: 'dashboard'},
    {id: 'courses', label: 'Courses', href: '/courses', icon: 'courses'},
    {id: 'grades', label: 'Grades', href: '/grades', icon: 'grades'},
    {id: 'calendar', label: 'Calendar', href: '/calendar', icon: 'calendar'},
    {id: 'inbox', label: 'Inbox', href: '/conversations', icon: 'inbox'},
    {id: 'mentor', label: 'Mentor', href: '/mentor', icon: 'mentor'},
    {id: 'faculty', label: 'Faculty', href: '/faculty', icon: 'cap'},
  ]

  function sectionToggle(name, label, extra) {
    var open = sectionsState[name] !== false
    var button = h(
      'button',
      {
        type: 'button',
        class: 'olc-section-head',
        'aria-expanded': String(open),
        onclick: function () {
          var section = button.closest('.olc-section')
          var next = button.getAttribute('aria-expanded') !== 'true'
          button.setAttribute('aria-expanded', String(next))
          section.classList.toggle('is-closed', !next)
          sectionsState[name] = next
          save(SECTIONS_KEY, sectionsState)
        },
      },
      [h('span', {class: 'olc-chevron', html: ICON.chevronDown}), h('span', {text: label})],
    )
    var section = h(
      'div',
      {
        class: 'olc-section' + (open ? '' : ' is-closed'),
        'data-section': name,
      },
      [h('div', {class: 'olc-section-bar'}, [button, extra])],
    )
    return section
  }

  function pageLink(page) {
    var icon = h('span', {class: 'olc-icon', 'aria-hidden': 'true', html: ICON[page.icon]})
    var active = samePath(page.href)
    return h('li', null, [
      h(
        'a',
        {
          class: 'olc-link' + (active ? ' is-active' : ''),
          href: page.href,
          'aria-current': active ? 'page' : null,
          title: page.label,
          'data-olc-page': page.id,
        },
        [icon, h('span', {class: 'olc-label', text: page.label})],
      ),
    ])
  }

  function renderCourses(list, courses) {
    list.textContent = ''
    if (!courses.length) {
      list.appendChild(h('li', {class: 'olc-empty', text: 'No courses yet'}))
      return
    }
    courses.forEach(function (course) {
      var href = '/courses/' + course.id
      var active = samePath(href)
      var tabs = h('ul', {class: 'olc-course-tabs', hidden: true})
      var expand = h('button', {
        type: 'button',
        class: 'olc-expand',
        'aria-expanded': 'false',
        'aria-label': 'Show ' + course.code + ' pages',
        html: ICON.chevronRight,
        onclick: function () {
          var open = expand.getAttribute('aria-expanded') !== 'true'
          expand.setAttribute('aria-expanded', String(open))
          tabs.hidden = !open
          if (open && !tabs.childElementCount) loadCourseTabs(course, tabs)
        },
      })
      var item = h('li', {class: 'olc-course' + (active ? ' is-current' : '')}, [
        h('div', {class: 'olc-course-row'}, [
          h(
            'a',
            {
              class: 'olc-link olc-course-link' + (active ? ' is-active' : ''),
              href: href,
              title: course.name,
              'aria-current':
                active && location.pathname.replace(/\/$/, '') === href ? 'page' : null,
            },
            [
              h('span', {
                class: 'olc-dot',
                style: 'background:' + course.color,
                'aria-hidden': 'true',
              }),
              h('span', {class: 'olc-label', text: course.code}),
            ],
          ),
          expand,
        ]),
        tabs,
      ])
      list.appendChild(item)
    })
  }

  // The faculty add, rename and remove courses while a page stays open. The
  // agent runtime pushes an event when that happens, and only then does the
  // sidebar reload the list. It redraws only when the list changed, so an
  // expanded course stays open.
  var courseList = null
  var shownCourses = null
  var courseRequest = 0

  function showCourses(courses) {
    var mine = myCourses(courses)
    var key = JSON.stringify(
      mine.map(function (c) {
        return [c.id, c.code, c.name, c.color]
      }),
    )
    if (key === shownCourses) return
    shownCourses = key
    renderCourses(courseList, mine)
  }

  function refreshCourses() {
    if (!courseList) return
    var request = ++courseRequest
    coursesPromise = null
    fetchCourses()
      .then(function (courses) {
        if (request === courseRequest) showCourses(courses)
      })
      .catch(function () {
        if (request === courseRequest && shownCourses === null) showCourses([])
      })
  }

  // A dropped stream (the runtime restarted or is off) reconnects with backoff
  // and reloads once, since it may have missed a change.
  function listenForCourseChanges(url) {
    if (!url || !window.EventSource) return
    var wait = 2000
    var pending = null
    function connect(reconnect) {
      var source = new EventSource(url)
      source.onopen = function () {
        wait = 2000
        if (reconnect) refreshCourses()
      }
      // One change can save several rows: reload once.
      source.addEventListener('courses', function () {
        clearTimeout(pending)
        pending = setTimeout(refreshCourses, 250)
      })
      source.onerror = function () {
        source.close()
        setTimeout(function () {
          connect(true)
        }, wait)
        wait = Math.min(wait * 2, 300000)
      }
    }
    connect(false)
  }

  // Courses the learner is a student in (all of them if none are).
  function myCourses(courses) {
    var students = courses.filter(function (c) {
      return c.student
    })
    return students.length ? students : courses
  }

  function loadCourseTabs(course, list) {
    list.appendChild(h('li', {class: 'olc-empty', text: 'Loading…'}))
    api('/api/v1/courses/' + course.id + '/tabs')
      .then(function (tabs) {
        list.textContent = ''
        tabs
          .filter(function (tab) {
            return !tab.hidden && tab.visibility !== 'admins' && tab.html_url
          })
          .forEach(function (tab) {
            var active = location.pathname === tab.html_url
            list.appendChild(
              h('li', null, [
                h('a', {
                  class: 'olc-sublink' + (active ? ' is-active' : ''),
                  href: tab.html_url,
                  text: tab.label,
                }),
              ]),
            )
          })
      })
      .catch(function () {
        list.textContent = ''
        list.appendChild(h('li', {class: 'olc-empty', text: 'Could not load pages'}))
      })
  }

  function buildSidebar() {
    // Pages without Canvas navigation (no-headers, content-only) have no
    // mobile header either.
    if (!document.getElementById('mobile-header')) {
      root.classList.remove('openlms-campus')
      return
    }
    var user = env.current_user || {}
    var avatarUrl = user.avatar_image_url
    var hasPhoto = avatarUrl && !avatarUrl.endsWith('avatar-50.png')

    var pagesSection = sectionToggle('pages', 'Pages')
    var pageList = h('ul', {class: 'olc-list'})
    PAGES.forEach(function (page) {
      pageList.appendChild(pageLink(page))
    })
    pagesSection.appendChild(pageList)

    var coursesSection = sectionToggle(
      'courses',
      'Courses',
      h('a', {class: 'olc-section-link', href: '/courses', text: 'All'}),
    )
    courseList = h('ul', {class: 'olc-list olc-courses'})
    coursesSection.appendChild(courseList)
    var cached = load(COURSES_KEY, window.sessionStorage)
    if (cached) showCourses(cached)
    refreshCourses()
    listenForCourseChanges(script && script.getAttribute('data-course-events'))

    sidebar = h('nav', {id: 'openlms-campus', 'aria-label': 'OpenLMS'}, [
      h('div', {class: 'olc-top'}, [
        h('a', {class: 'olc-brand', href: '/', title: 'Dashboard'}, [
          h('span', {
            class: 'olc-logo',
            'aria-hidden': 'true',
            html: '<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#2f6fde"/><path fill="#fff" d="M16 7.5 26 12l-10 4.5L6 12Z"/><path fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" d="M10.5 14.6v4.6c1.4 1.5 3.2 2.3 5.5 2.3s4.1-.8 5.5-2.3v-4.6M26 12v6"/></svg>',
          }),
          h('span', {class: 'olc-brand-name', text: 'OpenLMS'}),
        ]),
        h(
          'a',
          {
            class: 'olc-avatar',
            href: '/profile/settings',
            title: (user.display_name || 'Account') + ' — account',
          },
          hasPhoto
            ? h('img', {src: avatarUrl, alt: ''})
            : h('span', {text: initials(user.display_name)}),
        ),
      ]),
      h(
        'button',
        {
          type: 'button',
          class: 'olc-search',
          title: 'Search (⌘K)',
          onclick: function () {
            openPalette()
          },
        },
        [
          h('span', {class: 'olc-icon', html: ICON.search}),
          h('span', {class: 'olc-label', text: 'Search'}),
          h('kbd', {class: 'olc-kbd', text: isMac() ? '⌘K' : 'Ctrl K'}),
        ],
      ),
      h('div', {class: 'olc-scroll'}, [pagesSection, coursesSection]),
      h('div', {class: 'olc-foot'}, [
        h(
          'button',
          {type: 'button', class: 'olc-settings', title: 'Settings', onclick: openSettings},
          [
            h('span', {class: 'olc-icon', html: ICON.settings}),
            h('span', {class: 'olc-label', text: 'Settings'}),
          ],
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'olc-collapse',
            title: 'Collapse sidebar',
            onclick: function () {
              var collapsed = root.classList.toggle('openlms-campus-collapsed')
              save(COLLAPSED_KEY, collapsed)
            },
          },
          [
            h('span', {class: 'olc-icon', html: ICON.collapse}),
            h('span', {class: 'olc-label', text: 'Collapse'}),
          ],
        ),
      ]),
    ])
    document.body.appendChild(sidebar)
    root.classList.add('openlms-campus-ready')
    bindDrawer()
    refreshInboxBadge()
  }

  // Narrow windows: the mobile header's hamburger opens the sidebar as a drawer.
  function bindDrawer() {
    var burger = document.querySelector('.mobile-header-hamburger')
    if (!burger) return
    var backdrop = h('div', {class: 'olc-backdrop'})
    document.body.appendChild(backdrop)
    burger.setAttribute('aria-controls', 'openlms-campus')
    burger.setAttribute('aria-expanded', 'false')

    function setOpen(open, returnFocus) {
      root.classList.toggle('openlms-campus-open', open)
      burger.setAttribute('aria-expanded', String(open))
      if (open) sidebar.querySelector('a, button').focus()
      else if (returnFocus) burger.focus()
    }
    burger.addEventListener('click', function (event) {
      event.preventDefault()
      setOpen(!root.classList.contains('openlms-campus-open'))
    })
    backdrop.addEventListener('click', function () {
      setOpen(false, true)
    })
    // Search and Settings open over the page; close the drawer behind them.
    sidebar.addEventListener('click', function (event) {
      if (event.target.closest('.olc-settings, .olc-search')) setOpen(false)
    })
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && root.classList.contains('openlms-campus-open')) {
        setOpen(false, true)
      }
    })
    var wide = window.matchMedia('(min-width: 768px)')
    wide.addEventListener('change', function () {
      if (wide.matches) setOpen(false)
    })
  }

  function refreshInboxBadge() {
    var inbox = sidebar && sidebar.querySelector('[data-olc-page="inbox"]')
    if (!inbox) return
    api('/api/v1/conversations/unread_count')
      .then(function (data) {
        var count = parseInt(data && data.unread_count, 10) || 0
        var badge = inbox.querySelector('.olc-badge')
        if (!count) {
          if (badge) badge.remove()
          return
        }
        if (!badge) inbox.appendChild((badge = h('span', {class: 'olc-badge'})))
        badge.textContent = count > 99 ? '99+' : String(count)
      })
      .catch(function () {})
  }

  function isMac() {
    return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  }

  // ---- search palette -----------------------------------------------------

  var palette = null
  var paletteItems = null
  var plannerPromise = null

  var TYPE_LABELS = {
    assignment: 'Assignment',
    quiz: 'Quiz',
    discussion_topic: 'Discussion',
    wiki_page: 'Page',
    announcement: 'Announcement',
    calendar_event: 'Event',
    planner_note: 'To-do',
    assessment_request: 'Peer review',
  }

  function fetchPlanner() {
    if (!plannerPromise) {
      plannerPromise = api(
        '/api/v1/planner/items?per_page=100&start_date=' +
          encodeURIComponent(isoDaysFromNow(-45)) +
          '&end_date=' +
          encodeURIComponent(isoDaysFromNow(60)),
      ).catch(function () {
        return []
      })
    }
    return plannerPromise
  }

  function paletteSources() {
    var items = []
    PAGES.forEach(function (page) {
      items.push({group: 'Pages', title: page.label, href: page.href})
    })
    return Promise.all([
      fetchCourses().catch(function () {
        return []
      }),
      fetchPlanner(),
    ]).then(function (results) {
      results[0].forEach(function (course) {
        items.push({
          group: 'Courses',
          title: course.code,
          detail: course.name,
          href: '/courses/' + course.id,
          color: course.color,
        })
        ;[
          ['Assignments', '/assignments'],
          ['Modules', '/modules'],
          ['Grades', '/grades'],
          ['Announcements', '/announcements'],
        ].forEach(function (tab) {
          items.push({
            group: 'Course pages',
            title: course.code + ' · ' + tab[0],
            href: '/courses/' + course.id + tab[1],
            color: course.color,
            secondary: true,
          })
        })
      })
      var colors = {}
      results[0].forEach(function (course) {
        colors[course.id] = course.color
      })
      results[1].forEach(function (item) {
        var plannable = item.plannable || {}
        var title = plannable.title || plannable.name
        if (!title || !item.html_url) return
        var date = item.plannable_date ? new Date(item.plannable_date) : null
        items.push({
          group: 'Work',
          title: title,
          detail:
            (TYPE_LABELS[item.plannable_type] || 'Item') +
            (item.context_name ? ' · ' + item.context_name : '') +
            (date
              ? ' · ' +
                date.toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })
              : ''),
          href: item.html_url,
          color: colors[String(item.course_id)],
        })
      })
      return items
    })
  }

  function score(item, terms) {
    var hay = (item.title + ' ' + (item.detail || '') + ' ' + item.group).toLowerCase()
    var title = item.title.toLowerCase()
    var total = 0
    for (var i = 0; i < terms.length; i++) {
      var at = hay.indexOf(terms[i])
      if (at < 0) return -1
      total += title.indexOf(terms[i]) === 0 ? 3 : title.indexOf(terms[i]) >= 0 ? 2 : 1
    }
    return total
  }

  function openPalette() {
    if (palette) {
      palette.querySelector('input').focus()
      return
    }
    var input = h('input', {
      type: 'search',
      class: 'olc-palette-input',
      placeholder: 'Search courses, pages and assignments',
      'aria-label': 'Search',
      autocomplete: 'off',
      spellcheck: 'false',
    })
    var results = h('ul', {
      id: 'olc-palette-results',
      class: 'olc-palette-results',
      role: 'listbox',
      'aria-label': 'Results',
    })
    input.setAttribute('role', 'combobox')
    input.setAttribute('aria-controls', 'olc-palette-results')
    input.setAttribute('aria-expanded', 'true')
    input.setAttribute('aria-autocomplete', 'list')
    var dialog = h(
      'div',
      {
        class: 'olc-palette',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'Search',
      },
      [
        h('div', {class: 'olc-palette-field'}, [
          h('span', {class: 'olc-icon', html: ICON.search}),
          input,
          h('kbd', {class: 'olc-kbd', text: 'esc'}),
        ]),
        results,
        h('div', {class: 'olc-palette-hint'}, [h('span', {text: '↑↓ to move · ↵ to open'})]),
      ],
    )
    palette = h('div', {class: 'olc-palette-backdrop'}, [dialog])
    palette.addEventListener('mousedown', function (event) {
      if (event.target === palette) closePalette()
    })
    // Keep focus in the search field; Escape closes from anywhere in it.
    palette.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closePalette()
      } else if (event.key === 'Tab') {
        event.preventDefault()
        input.focus()
      }
    })
    var active = 0
    var shown = []

    function render() {
      var terms = input.value.toLowerCase().split(/\s+/).filter(Boolean)
      results.textContent = ''
      if (!paletteItems) {
        results.appendChild(h('li', {class: 'olc-palette-empty', text: 'Loading…'}))
        return
      }
      var ranked = paletteItems
        .map(function (item, i) {
          return {
            item: item,
            s: terms.length ? score(item, terms) : item.secondary ? -1 : 1,
            i: i,
          }
        })
        .filter(function (r) {
          return r.s >= 0
        })
      if (terms.length)
        ranked.sort(function (a, b) {
          return b.s - a.s || a.i - b.i
        })
      var perGroup = {}
      shown = []
      ranked.forEach(function (r) {
        var g = r.item.group
        perGroup[g] = (perGroup[g] || 0) + 1
        if (perGroup[g] <= (terms.length ? 6 : 5)) shown.push(r.item)
      })
      var order = ['Pages', 'Courses', 'Course pages', 'Work']
      shown.sort(function (a, b) {
        return order.indexOf(a.group) - order.indexOf(b.group)
      })
      if (!shown.length) {
        results.appendChild(h('li', {class: 'olc-palette-empty', text: 'No matches'}))
        return
      }
      active = Math.min(active, shown.length - 1)
      var lastGroup = null
      shown.forEach(function (item, index) {
        if (item.group !== lastGroup) {
          results.appendChild(
            h('li', {
              class: 'olc-palette-group',
              role: 'presentation',
              text: item.group,
            }),
          )
          lastGroup = item.group
        }
        results.appendChild(
          h(
            'li',
            {
              id: 'olc-palette-item-' + index,
              class: 'olc-palette-item' + (index === active ? ' is-active' : ''),
              role: 'option',
              'aria-selected': String(index === active),
              onmousemove: function () {
                if (active !== index) setActive(index, false)
              },
              onclick: function () {
                go(item)
              },
            },
            [
              h('span', {
                class: 'olc-dot',
                style: item.color ? 'background:' + item.color : null,
              }),
              h('span', {class: 'olc-palette-text'}, [
                h('span', {class: 'olc-palette-title', text: item.title}),
                item.detail
                  ? h('span', {
                      class: 'olc-palette-detail',
                      text: item.detail,
                    })
                  : null,
              ]),
            ],
          ),
        )
      })
      setActive(active, true)
    }

    // Moves the highlight without rebuilding the list, so a resting pointer
    // can't steal it back after keyboard scrolling.
    function setActive(index, scroll) {
      active = index
      results.querySelectorAll('.olc-palette-item').forEach(function (el) {
        var on = el.id === 'olc-palette-item-' + index
        el.classList.toggle('is-active', on)
        el.setAttribute('aria-selected', String(on))
      })
      input.setAttribute('aria-activedescendant', 'olc-palette-item-' + index)
      var current = document.getElementById('olc-palette-item-' + index)
      if (scroll && current && current.scrollIntoView) current.scrollIntoView({block: 'nearest'})
    }

    function go(item) {
      closePalette()
      window.location.href = item.href
    }

    input.addEventListener('input', function () {
      active = 0
      render()
    })
    input.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (!shown.length) return
        setActive(
          (active + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length,
          true,
        )
      } else if (event.key === 'Enter') {
        event.preventDefault()
        if (shown[active]) go(shown[active])
      }
    })
    returnFocus = document.activeElement
    document.body.appendChild(palette)
    input.focus()
    render()
    if (!paletteItems) {
      paletteSources().then(function (items) {
        paletteItems = items
        if (palette) render()
      })
    }
  }

  var returnFocus = null

  function closePalette() {
    if (!palette) return
    palette.remove()
    palette = null
    if (returnFocus && returnFocus.focus && document.contains(returnFocus)) returnFocus.focus()
    returnFocus = null
  }

  document.addEventListener('keydown', function (event) {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'k' || event.key === 'K')
    ) {
      if (!root.classList.contains('openlms-campus')) return
      if (settingsPanel) return
      event.preventDefault()
      if (palette) closePalette()
      else openPalette()
    }
  })

  function addDashboardSearch() {
    var tabs = document.querySelector('[data-testid="dashboard-tabs"]')
    var host = tabs || document.querySelector('.ic-Dashboard-header__actions')
    if (!host || host.querySelector('.olc-search-pill')) return !!host
    var pill = h(
      'button',
      {
        type: 'button',
        class: 'olc-search-pill',
        onclick: function () {
          openPalette()
        },
      },
      [
        h('span', {class: 'olc-icon', html: ICON.search}),
        h('span', {class: 'olc-search-pill-label', text: 'Search'}),
        h('kbd', {class: 'olc-kbd', text: isMac() ? '⌘K' : 'Ctrl K'}),
      ],
    )
    if (tabs) {
      tabs.classList.add('olc-has-search')
      tabs.appendChild(pill)
    } else {
      host.insertBefore(pill, host.firstChild)
    }
    return true
  }

  // ---- dashboard right rail -----------------------------------------------

  function streakFrom(items) {
    var now = Date.now()
    var lastMiss = null
    var first = null
    items.forEach(function (item) {
      if (!item.plannable_date) return
      var due = new Date(item.plannable_date).getTime()
      if (due > now) return
      if (first === null || due < first) first = due
      var subs = item.submissions
      var done = item.planner_override && item.planner_override.marked_complete
      if (subs && subs.missing && !subs.excused && !done) {
        if (lastMiss === null || due > lastMiss) lastMiss = due
      }
    })
    if (first === null) return {days: 0}
    var since = lastMiss === null ? first : lastMiss
    return {
      days: Math.max(0, Math.floor((now - since) / 864e5)),
      missed: lastMiss !== null,
    }
  }

  function streakCard(extra) {
    var value = h('span', {
      class: 'olc-streak-value',
      text: '–',
      title: 'Days since you last missed a due date',
    })
    var icon = h('span', {class: 'olc-streak-icon', html: ICON.flameOff})
    var card = h('div', {class: 'olc-card olc-streak'}, [
      icon,
      h('div', {class: 'olc-streak-text'}, [
        h('span', {class: 'olc-card-label', text: 'Streak'}),
        value,
      ]),
      extra,
    ])
    api(
      '/api/v1/planner/items?per_page=100&start_date=' +
        encodeURIComponent(isoDaysFromNow(-60)) +
        '&end_date=' +
        encodeURIComponent(new Date().toISOString()),
    )
      .then(function (items) {
        var streak = streakFrom(items)
        value.textContent = streak.days === 1 ? '1 day' : streak.days + ' days'
        if (streak.days > 0) icon.innerHTML = ICON.flame
        card.classList.toggle('is-lit', streak.days > 0)
      })
      .catch(function () {
        value.textContent = '–'
      })
    return card
  }

  var ACTIVITY_LABELS = {
    Announcement: 'Announcement',
    Conversation: 'Message',
    Submission: 'Feedback',
    DiscussionTopic: 'Discussion',
    DiscussionEntry: 'Discussion',
    AssessmentRequest: 'Peer review',
  }

  // The bell's count is the unread total of the learner's activity stream.
  // Each notification's circle marks it read (or unread again); Clear all
  // hides the whole stream.
  function notificationsButton() {
    var count = h('span', {class: 'olc-count', text: '0'})
    var popover = h('div', {
      class: 'olc-popover',
      hidden: true,
      role: 'dialog',
      'aria-label': 'Notifications',
    })
    var button = h(
      'button',
      {
        type: 'button',
        class: 'olc-bell',
        title: 'Notifications',
        'aria-expanded': 'false',
        'aria-haspopup': 'dialog',
        onclick: function () {
          var open = popover.hidden
          popover.hidden = !open
          button.setAttribute('aria-expanded', String(open))
          if (open && !popover.childElementCount) loadActivity(popover, refreshCount)
        },
      },
      [
        h('span', {class: 'olc-icon', html: ICON.bell}),
        h('span', {class: 'olc-bell-label', text: 'Notifications'}),
        count,
      ],
    )
    document.addEventListener('click', function (event) {
      if (!popover.hidden && !popover.contains(event.target) && !button.contains(event.target)) {
        popover.hidden = true
        button.setAttribute('aria-expanded', 'false')
      }
    })
    function refreshCount() {
      api('/api/v1/users/self/activity_stream/summary')
        .then(function (summary) {
          var unread = summary.reduce(function (sum, row) {
            return sum + (row.unread_count || 0)
          }, 0)
          count.textContent = unread > 99 ? '99+' : String(unread)
          button.classList.toggle('has-unread', unread > 0)
        })
        .catch(function () {})
    }
    refreshCount()
    return h('div', {class: 'olc-bell-wrap'}, [button, popover])
  }

  // Unread notifications first, then read ones; each group newest first by
  // when the notification arrived, not when it was marked read.
  function sortActivity(items) {
    function newestFirst(a, b) {
      return new Date(b.created_at) - new Date(a.created_at)
    }
    var unread = items.filter(function (item) {
      return item.read_state === false
    })
    var read = items.filter(function (item) {
      return item.read_state !== false
    })
    return unread.sort(newestFirst).concat(read.sort(newestFirst))
  }

  // Every page of the stream: the bell counts unread items of any age, so
  // the list has to hold them all or some could never be marked read.
  function loadAllActivity(page, items) {
    return api('/api/v1/users/self/activity_stream?per_page=100&page=' + page).then(
      function (batch) {
        items = items.concat(batch)
        return batch.length < 100 || page >= 10 ? items : loadAllActivity(page + 1, items)
      },
    )
  }

  function loadActivity(popover, onChange) {
    popover.textContent = ''
    var items = []
    var list = h('ul', {class: 'olc-activity'}, [h('li', {class: 'olc-empty', text: 'Loading…'})])
    var clearAll = h('button', {
      type: 'button',
      class: 'olc-clear-all',
      text: 'Clear all',
      hidden: true,
      onclick: function () {
        clearAll.disabled = true
        api('/api/v1/users/self/activity_stream', {method: 'DELETE'})
          .then(function () {
            loadActivity(popover, onChange)
            onChange()
          })
          .catch(function () {
            clearAll.disabled = false
          })
      },
    })
    popover.appendChild(
      h('div', {class: 'olc-popover-head'}, [h('span', {text: 'Notifications'}), clearAll]),
    )
    popover.appendChild(list)

    function toggleRead(item, control) {
      var read = item.read_state === false
      control.disabled = true
      api('/api/v1/users/self/activity_stream/' + encodeURIComponent(item.id) + '/read', {
        method: read ? 'PUT' : 'DELETE',
      })
        .then(function () {
          item.read_state = read
          render()
          onChange()
        })
        .catch(function () {
          control.disabled = false
        })
    }

    function row(item) {
      var when = item.created_at
      var title = item.title || item.message || 'Update'
      var unread = item.read_state === false
      var circle = h('button', {
        type: 'button',
        class: 'olc-read',
        title: unread ? 'Mark as read' : 'Mark as unread',
        'aria-label': (unread ? 'Mark as read: ' : 'Mark as unread: ') + title,
        'aria-pressed': String(!unread),
        onclick: function () {
          toggleRead(item, circle)
        },
      })
      return h('li', {class: unread ? 'is-unread' : 'is-read'}, [
        h('a', {href: item.html_url || '#'}, [
          // Plain notifications need no label; feedback, announcements etc. do.
          item.type === 'Message'
            ? null
            : h('span', {
                class: 'olc-activity-type',
                text: ACTIVITY_LABELS[item.type] || item.type,
              }),
          h('span', {class: 'olc-activity-title', text: title}),
          when
            ? h('span', {
                class: 'olc-activity-when',
                text: new Date(when).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                }),
              })
            : null,
        ]),
        circle,
      ])
    }

    function render() {
      list.textContent = ''
      clearAll.hidden = !items.length
      if (!items.length) {
        list.appendChild(h('li', {class: 'olc-empty', text: "You're all caught up"}))
        return
      }
      sortActivity(items).forEach(function (item) {
        list.appendChild(row(item))
      })
    }

    loadAllActivity(1, [])
      .then(function (data) {
        items = data
        render()
      })
      .catch(function () {
        list.textContent = ''
        list.appendChild(h('li', {class: 'olc-empty', text: 'Could not load notifications'}))
      })
  }

  // Letter -> lowest percentage and grade points. The learner can change it
  // in Settings; a letter without a cutoff is left out.
  var DEFAULT_SCALE = {
    'A+': {cutoff: 97, gpa: 4.3},
    A: {cutoff: 93, gpa: 4},
    'A-': {cutoff: 90, gpa: 3.7},
    'B+': {cutoff: 87, gpa: 3.3},
    B: {cutoff: 83, gpa: 3},
    'B-': {cutoff: 80, gpa: 2.7},
    'C+': {cutoff: 77, gpa: 2.3},
    C: {cutoff: 73, gpa: 2},
    'C-': {cutoff: 70, gpa: 1.7},
    'D+': {cutoff: 67, gpa: 1.3},
    D: {cutoff: 63, gpa: 1},
    'D-': {cutoff: 60, gpa: 0.7},
    F: {cutoff: 0, gpa: 0},
  }

  function gpaScale(bounds) {
    if (!bounds || !Object.keys(bounds).length) bounds = DEFAULT_SCALE
    var letters = Object.keys(bounds).sort(function (a, b) {
      return bounds[b].cutoff - bounds[a].cutoff
    })
    function letterFor(score) {
      return (
        letters.filter(function (l) {
          return score >= bounds[l].cutoff
        })[0] || letters[letters.length - 1]
      )
    }
    return {
      bounds: bounds,
      letters: letters,
      letterFor: letterFor,
      pointsFor: function (score) {
        return bounds[letterFor(score)].gpa
      },
      max: Math.max.apply(
        null,
        letters.map(function (l) {
          return bounds[l].gpa
        }),
      ),
    }
  }

  // Credit-weighted GPA of rows {score, credits}, skipping ungraded rows and
  // 0 credits; null without any.
  function weightedGpa(rows, scale) {
    var points = 0
    var credits = 0
    rows.forEach(function (row) {
      if (typeof row.score !== 'number' || !(row.credits > 0)) return
      points += scale.pointsFor(row.score) * row.credits
      credits += row.credits
    })
    return credits ? {gpa: points / credits, credits: credits} : null
  }

  // Grade settings in Canvas user custom data: {goals, scale}. Each
  // part is saved under its own scope so the Grades page and Settings never
  // overwrite each other.
  var GRADE_DATA = '/api/v1/users/self/custom_data/grades'
  function gradeSettings() {
    return api(GRADE_DATA + '?ns=edu.openlms')
      .then(function (response) {
        return (response && response.data) || {}
      })
      .catch(function () {
        return {}
      })
  }
  function saveGradeSettings(part, data) {
    return api(GRADE_DATA + '/' + part, {method: 'PUT', body: {ns: 'edu.openlms', data: data}})
  }
  // US credit hours the AI faculty set on the course (0 keeps it out of the
  // GPA); a standard 3 until it has.
  function creditsFor(course) {
    var value = course && course.credits
    return value == null || value === '' || !(Number(value) >= 0) ? 3 : Number(value)
  }

  function gpaCard() {
    var value = h('span', {class: 'olc-gpa-value', text: '–'})
    var meta = h('span', {class: 'olc-gpa-meta'})
    var list = h('ul', {class: 'olc-gpa-list'})
    var card = h('div', {class: 'olc-card olc-gpa'}, [
      h('div', {class: 'olc-gpa-head'}, [
        h('span', {class: 'olc-icon', html: ICON.cap}),
        h('span', {class: 'olc-card-label', text: 'GPA'}),
        h('a', {class: 'olc-card-link', href: '/grades', text: 'Grades'}),
      ]),
      h('div', {class: 'olc-gpa-main'}, [value, meta]),
      list,
    ])
    function fill() {
      Promise.all([fetchCourses(), gradeSettings()])
        .then(function (results) {
          var settings = results[1]
          var scale = gpaScale(settings.scale)
          var courses = results[0].filter(function (c) {
            return c.student && typeof c.score === 'number' && creditsFor(c) > 0
          })
          var result = weightedGpa(
            courses.map(function (c) {
              return {score: c.score, credits: creditsFor(c)}
            }),
            scale,
          )
          value.textContent = result ? result.gpa.toFixed(2) : '–'
          meta.textContent = result ? '' : 'No graded courses yet'
          list.textContent = ''
          courses.forEach(function (course) {
            list.appendChild(
              h('li', null, [
                h('a', {href: '/courses/' + course.id + '/grades'}, [
                  h('span', {class: 'olc-dot', style: 'background:' + course.color}),
                  h('span', {class: 'olc-gpa-code', text: course.code}),
                  h('span', {class: 'olc-gpa-letter', text: scale.letterFor(course.score)}),
                  h('span', {
                    class: 'olc-gpa-pct',
                    text: Math.round(course.score * 10) / 10 + '%',
                  }),
                ]),
              ]),
            )
          })
        })
        .catch(function () {
          meta.textContent = 'Grades unavailable'
        })
    }
    fill()
    document.addEventListener('openlms-settings-changed', fill)
    return card
  }

  function buildRail() {
    var wrapper = document.getElementById('right-side-wrapper')
    if (!wrapper || document.getElementById('openlms-rail')) return
    var isDashboard = location.pathname === '/' || location.pathname === ''
    if (!isDashboard) return
    var rail = h('section', {id: 'openlms-rail', 'aria-label': 'Your progress'}, [
      streakCard(notificationsButton()),
      gpaCard(),
    ])
    wrapper.insertBefore(rail, wrapper.firstChild)
    // The widget dashboard has no right column of its own; show Canvas's.
    document.body.classList.add('with-right-side')
  }

  // ---- settings -----------------------------------------------------------

  // The one place for OpenLMS settings: dark mode (the dashboard theme
  // preference, used on every page), and the grade scale for GPA (the
  // dashboard rail and the Grades page). Changes save as they are made.
  var settingsPanel = null

  function closeSettings() {
    if (!settingsPanel) return
    settingsPanel.remove()
    settingsPanel = null
    document.removeEventListener('keydown', onSettingsKey, true)
    var opener = sidebar && sidebar.querySelector('.olc-settings')
    if (opener && opener.offsetParent) opener.focus()
  }

  function onSettingsKey(event) {
    if (event.key === 'Escape' && !palette) closeSettings()
  }

  function settingsRow(label, control) {
    return h('label', {class: 'olc-set-row'}, [
      h('span', {class: 'olc-set-label', text: label}),
      control,
    ])
  }

  function numberInput(value, label, step, max) {
    return h('input', {
      type: 'number',
      class: 'olc-set-input',
      value: value == null ? '' : String(value),
      'aria-label': label,
      min: '0',
      max: max,
      step: step,
    })
  }

  function openSettings() {
    if (settingsPanel) return
    var status = h('span', {class: 'olc-set-status', role: 'status'})
    function persist(promise) {
      status.textContent = 'Saving…'
      return promise
        .then(function () {
          status.textContent = 'Saved'
          document.dispatchEvent(new CustomEvent('openlms-settings-changed'))
        })
        .catch(function () {
          status.textContent = 'Could not save. Try again.'
        })
    }

    var darkToggle = h('button', {
      type: 'button',
      role: 'switch',
      class: 'olc-switch',
      'aria-checked': String(dark),
      onclick: function () {
        darkToggle.disabled = true
        status.textContent = 'Saving…'
        api('/api/v1/users/self/settings', {
          method: 'PUT',
          body: {widget_dashboard_dark_mode: !dark},
        })
          .then(function () {
            window.location.reload()
          })
          .catch(function () {
            darkToggle.disabled = false
            status.textContent = 'Could not save. Try again.'
          })
      },
    })

    var scale = h('div', {class: 'olc-set-list'})

    var panel = h(
      'div',
      {
        class: 'olc-set-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'olc-set-title',
      },
      [
        h('div', {class: 'olc-set-head'}, [
          h('h2', {id: 'olc-set-title', text: 'Settings'}),
          status,
          h('button', {
            type: 'button',
            class: 'olc-set-close',
            'aria-label': 'Close settings',
            html: ICON.close,
            onclick: closeSettings,
          }),
        ]),
        h('div', {class: 'olc-set-body'}, [
          h('section', {class: 'olc-set-section'}, [
            h('h3', {text: 'Appearance'}),
            settingsRow('Dark mode', darkToggle),
          ]),
          h('section', {class: 'olc-set-section'}, [h('h3', {text: 'Grade scale'}), scale]),
        ]),
      ],
    )
    settingsPanel = h('div', {class: 'olc-set-backdrop'}, [panel])
    settingsPanel.addEventListener('mousedown', function (event) {
      if (event.target === settingsPanel) closeSettings()
    })
    document.addEventListener('keydown', onSettingsKey, true)
    document.body.appendChild(settingsPanel)
    darkToggle.focus()

    gradeSettings()
      .then(function (settings) {
        var bounds = gpaScale(settings.scale).bounds
        var scaleInputs = {}
        scale.appendChild(
          h('div', {class: 'olc-set-row olc-set-cols olc-set-muted', 'aria-hidden': 'true'}, [
            h('span', {class: 'olc-set-label', text: 'Letter'}),
            h('span', {text: 'Min %'}),
            h('span', {text: 'Points'}),
          ]),
        )
        Object.keys(DEFAULT_SCALE).forEach(function (letter) {
          var bound = bounds[letter]
          var cutoff = numberInput(
            bound && bound.cutoff,
            letter + ' lowest percentage',
            '0.1',
            '100',
          )
          var points = numberInput(
            bound ? bound.gpa : DEFAULT_SCALE[letter].gpa,
            letter + ' grade points',
            '0.1',
          )
          scaleInputs[letter] = [cutoff, points]
          scale.appendChild(
            h('div', {class: 'olc-set-row olc-set-cols'}, [
              h('span', {class: 'olc-set-label', text: letter}),
              cutoff,
              points,
            ]),
          )
        })
        // A letter with no lowest percentage is left out of the scale.
        scale.addEventListener('change', function () {
          var data = {}
          Object.keys(scaleInputs).forEach(function (letter) {
            var cutoff = scaleInputs[letter][0].value
            var points = scaleInputs[letter][1].value
            if (cutoff === '' || points === '') return
            data[letter] = {cutoff: Number(cutoff), gpa: Number(points)}
          })
          if (!Object.keys(data).length) {
            status.textContent = 'Keep at least one letter.'
            return
          }
          persist(saveGradeSettings('scale', data))
        })
      })
      .catch(function () {
        credits.textContent = ''
        credits.appendChild(h('p', {class: 'olc-set-muted', text: 'Could not load your courses.'}))
      })
  }

  // ---- boot ---------------------------------------------------------------

  function boot() {
    buildSidebar()
    if (!root.classList.contains('openlms-campus')) return
    root.classList.toggle('openlms-widget-dashboard', isWidgetDashboard)
    buildRail()
    // The widget dashboard renders its tabs with React after load.
    if (!addDashboardSearch() && (location.pathname === '/' || location.pathname === '')) {
      var observer = new MutationObserver(function () {
        if (addDashboardSearch()) observer.disconnect()
      })
      observer.observe(document.body, {childList: true, subtree: true})
      setTimeout(function () {
        observer.disconnect()
      }, 15000)
    }
  }

  window.OpenLMSCampus = {
    streakFrom: streakFrom,
    sortActivity: sortActivity,
    // Shared with the Grades page (grades.js).
    h: h,
    api: api,
    gpaScale: gpaScale,
    weightedGpa: weightedGpa,
    gradeSettings: gradeSettings,
    saveGradeSettings: saveGradeSettings,
    creditsFor: creditsFor,
    newCourseColors: newCourseColors,
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
