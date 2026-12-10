/*
 * Copyright (C) 2026 - present Instructure, Inc.
 *
 * This file is part of Canvas.
 *
 * Canvas is free software: you can redistribute it and/or modify it under
 * the terms of the GNU Affero General Public License as published by the Free
 * Software Foundation, version 3 of the License.
 *
 * Canvas is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR
 * A PARTICULAR PURPOSE. See the GNU Affero General Public License for more
 * details.
 *
 * You should have received a copy of the GNU Affero General Public License along
 * with this program. If not, see <http://www.gnu.org/licenses/>.
 */

import {useScope as createI18nScope} from '@canvas/i18n'
import {Link} from '@instructure/ui-link'
import {Pill} from '@instructure/ui-pill'
import {Text} from '@instructure/ui-text'
import {
  DAY_KEYS,
  type FacultyAssignment,
  type FacultyRoster,
  type PathCourse,
  type Plan,
} from './types'
import {dayLabel, formatHours, StatusPill} from './Widgets'

const I18n = createI18nScope('faculty')

function formatDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

function CourseBadge({course}: {course: PathCourse}) {
  if (course.runtime_state === 'working' || course.runtime_state === 'queued') {
    return <Pill color="primary">{I18n.t('Building…')}</Pill>
  }
  if (course.course_id) {
    return <Pill color="success">{I18n.t('Ready')}</Pill>
  }
  return <StatusPill status={course.status} />
}

/** Work in flight; the Dean's own instructions open as threads in the professor's chat. */
function AssignmentLine({assignment: a}: {assignment: FacultyAssignment}) {
  const text = (
    <Text size="x-small" color="secondary">
      {a.mode === 'work'
        ? I18n.t('%{who} is working on an assignment…', {who: a.bot_label})
        : I18n.t('Consulting %{who}…', {who: a.bot_label})}
    </Text>
  )
  const course = a.requester === 'dean' ? /^course-(\d+)$/.exec(a.bot)?.[1] : undefined
  if (!course) return text
  return (
    <Link href={`/courses/${course}/professor?thread=${a.id}`} isWithinText={false}>
      {text}
    </Link>
  )
}

/**
 * Side panel beside office hours: three focused sections —
 * 1. Goals & paths (with live course status badges)
 * 2. Weekly time & derived projected finish
 * 3. Faculty departments, professors, and active assignments
 */
export function PlanPanel({plan, faculty}: {plan: Plan; faculty?: FacultyRoster}) {
  const {goals, availability, projection} = plan
  const days = availability
    ? DAY_KEYS.filter(d => availability.days[d]).map(
        d => `${dayLabel(d)} ${formatHours(availability.days[d] || 0)}`,
      )
    : []
  const departments = (faculty?.departments ?? []).filter(d => d.courses.length > 0)
  const activeAssignments = (faculty?.assignments ?? []).filter(
    a => a.status === 'queued' || a.status === 'running',
  )

  return (
    <aside className="oh-panel" aria-label={I18n.t('Learning plan')} data-testid="plan-panel">
      <div className="oh-panel-head">
        <h2>{I18n.t('Learning plan')}</h2>
      </div>

      {/* Section 1: Goals & Paths */}
      <section className="oh-section" aria-label={I18n.t('Goals')}>
        <div className="oh-section-head">
          <span>{I18n.t('Goals')}</span>
          {goals.length > 0 && (
            <span>{I18n.t({one: '1 goal', other: '%{count} goals'}, {count: goals.length})}</span>
          )}
        </div>
        {goals.length ? (
          <div className="oh-goals">
            {goals.map(g => (
              <div key={g.id} className="oh-goal">
                <div className="oh-goal-title">
                  <strong>{g.text}</strong>
                  {g.summary && (
                    <div>
                      <Text size="small" color="secondary">
                        {g.summary}
                      </Text>
                    </div>
                  )}
                </div>
                {g.path.length > 0 && (
                  <ol className="oh-path-list">
                    {g.path.map((c, idx) => (
                      <li key={`${c.code}-${idx}`} className={`is-${c.status}`}>
                        <div className="oh-path-row">
                          <span className="oh-path-code">
                            {c.course_id ? (
                              <Link href={`/courses/${c.course_id}`}>{c.code}</Link>
                            ) : (
                              c.code
                            )}
                          </span>
                          <CourseBadge course={c} />
                        </div>
                        <div className="oh-path-title">{c.title}</div>
                        {c.syllabus_hours ? (
                          <Text size="x-small" color="secondary">
                            {I18n.t('%{hours} from syllabus', {
                              hours: formatHours(c.syllabus_hours),
                            })}
                          </Text>
                        ) : null}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Text size="small" color="secondary">
            {I18n.t('Tell the Dean what you want to learn, or ask about your current courses.')}
          </Text>
        )}
      </section>

      {/* Section 2: Weekly time & Projected finish */}
      <section
        className={`oh-section oh-finish${projection.finish_on ? ' is-set' : ''}`}
        aria-label={I18n.t('Weekly time')}
        data-testid="plan-finish"
      >
        <div className="oh-section-head">
          <span>{I18n.t('Weekly time')}</span>
          {availability && (
            <span>{I18n.t('%{hours}/wk', {hours: formatHours(availability.weekly_hours)})}</span>
          )}
        </div>
        {days.length > 0 && (
          <div className="oh-muted-line">
            <Text size="x-small" color="secondary">
              {days.join(' · ')}
            </Text>
          </div>
        )}
        <div className="oh-finish-date">
          <Text size="x-small" color="secondary">
            {I18n.t('Projected finish')}
          </Text>
          {projection.finish_on ? (
            <>
              <strong>{formatDate(projection.finish_on)}</strong>
              <Text size="x-small" color="secondary">
                {I18n.t('%{hours} from drafted syllabi', {
                  hours: formatHours(projection.effective_hours ?? projection.total_hours),
                })}
                {projection.pace !== 1
                  ? ` · ${I18n.t('%{pace}× study hours', {pace: projection.pace})}`
                  : ''}
              </Text>
            </>
          ) : (
            <Text size="small" color="secondary">
              {projection.pending_reason ||
                I18n.t('Appears once the faculty has drafted your syllabi.')}
            </Text>
          )}
        </div>
      </section>

      {/* Section 3: Faculty network */}
      <section className="oh-section" aria-label={I18n.t('Faculty')} data-testid="faculty-roster">
        <div className="oh-section-head">
          <span>{I18n.t('Faculty')}</span>
          {departments.length > 0 && (
            <span>
              {I18n.t(
                {one: '1 department', other: '%{count} departments'},
                {count: departments.length},
              )}
            </span>
          )}
        </div>
        {departments.length ? (
          <div className="oh-depts">
            {departments.map(dept => (
              <div key={dept.slug} className="oh-dept">
                <Text size="x-small" weight="bold" color="secondary">
                  {I18n.t('Department of %{name}', {name: dept.name})}
                </Text>
                <ul className="oh-dept-list">
                  {dept.courses.map(c => (
                    <li key={c.bot}>
                      {/* Opens the professor's thread with the Dean in flight, else its main chat. */}
                      <Link href={`/courses/${c.course_id}/professor?thread=dean`}>
                        {c.code} {I18n.t('Professor')}
                      </Link>
                      {c.state !== 'idle' && (
                        <Pill color="primary">
                          {c.state === 'working' ? I18n.t('Working') : I18n.t('Queued')}
                        </Pill>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        ) : (
          <Text size="small" color="secondary">
            {I18n.t('Course professors appear here as courses open.')}
          </Text>
        )}
        {activeAssignments.length > 0 && (
          <ul className="oh-assignments" data-testid="active-assignments">
            {activeAssignments.map(a => (
              <li key={a.id}>
                <AssignmentLine assignment={a} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  )
}
