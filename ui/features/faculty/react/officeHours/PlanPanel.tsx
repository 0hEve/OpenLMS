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

import type {ReactNode} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {DAY_KEYS, type Plan} from './types'
import {dayLabel, formatHours, StatusPill} from './Widgets'

const I18n = createI18nScope('faculty')

function Fact({
  label,
  value,
  detail,
  filled,
}: {
  label: string
  value: ReactNode
  detail?: ReactNode
  filled: boolean
}) {
  return (
    <div className={`oh-fact${filled ? ' is-filled' : ''}`}>
      <span className="oh-fact-label">{label}</span>
      <strong>{value}</strong>
      {detail && <em>{detail}</em>}
    </div>
  )
}

function breadthLabel(breadth?: string) {
  if (breadth === 'broad') return I18n.t('Broad goal')
  if (breadth === 'focused') return I18n.t('Focused goal')
  if (breadth === 'specific') return I18n.t('Specific course')
  return undefined
}

function formatDate(iso: string) {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

/**
 * The learning plan beside the chat. Everything here is written by the Dean
 * (office_hours_update_plan) or entered by the learner; nothing is estimated
 * in the browser. The finish date only appears once the faculty has drafted a
 * syllabus for every course still to take.
 */
export function PlanPanel({plan}: {plan: Plan}) {
  const {goal, knowledge, availability, materials, path, projection} = plan
  const openCourses = path.filter(c => c.status !== 'placed')
  const drafted = openCourses.filter(c => (c.syllabus_hours ?? 0) > 0).length
  const days = availability
    ? DAY_KEYS.filter(d => availability.days[d]).map(
        d => `${dayLabel(d)} ${formatHours(availability.days[d] || 0)}`,
      )
    : []
  const material = materials.filter(m => m.status !== 'refused')
  const refused = materials.filter(m => m.status === 'refused')

  return (
    <aside className="oh-panel" aria-label={I18n.t('Learning plan')} data-testid="plan-panel">
      <div className="oh-panel-head">
        <h2>{I18n.t('Learning plan')}</h2>
        <span className="oh-muted">{I18n.t('Written by the Dean as you talk')}</span>
      </div>
      <div className="oh-facts">
        <Fact
          label={I18n.t('Goal')}
          filled={!!goal}
          value={goal ? goal.text : I18n.t('Waiting for you')}
          detail={goal && [breadthLabel(goal.breadth), goal.summary].filter(Boolean).join(' · ')}
        />
        <Fact
          label={I18n.t('What you know')}
          filled={!!knowledge}
          value={knowledge?.summary || '—'}
          detail={
            knowledge &&
            [
              knowledge.strengths?.length
                ? I18n.t('Strong: %{list}', {list: knowledge.strengths.join(', ')})
                : null,
              knowledge.gaps?.length
                ? I18n.t('To learn: %{list}', {list: knowledge.gaps.join(', ')})
                : null,
              knowledge.evidence,
            ]
              .filter(Boolean)
              .join(' · ')
          }
        />
        <Fact
          label={I18n.t('Time')}
          filled={!!availability}
          value={
            availability
              ? I18n.t('%{hours} a week', {hours: formatHours(availability.weekly_hours)})
              : '—'
          }
          detail={days.join(' · ')}
        />
        <Fact
          label={I18n.t('Material')}
          filled={material.length > 0}
          value={material.length ? material.map(m => m.label || m.ref).join(', ') : '—'}
          detail={
            refused.length
              ? I18n.t('Could not open %{ref}: %{reason}', {
                  ref: refused[0].ref,
                  reason: refused[0].note || '',
                })
              : material.find(m => m.note)?.note
          }
        />
      </div>

      <div className="oh-path">
        <div className="oh-path-head">
          <span>{I18n.t('Path')}</span>
          {path.length > 0 && (
            <span>
              {I18n.t({one: '1 course', other: '%{count} courses'}, {count: path.length})}
            </span>
          )}
        </div>
        {path.length ? (
          <ol>
            {path.map(c => (
              <li key={c.code} className={`is-${c.status}`}>
                <i aria-hidden="true" />
                <div>
                  <span className="oh-path-code">
                    {c.code} <StatusPill status={c.status} />
                  </span>
                  <span className="oh-path-title">{c.title}</span>
                  {c.syllabus_hours ? (
                    <span className="oh-path-hours">
                      {I18n.t('%{hours} from the syllabus', {hours: formatHours(c.syllabus_hours)})}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="oh-empty">
            {I18n.t('Your path appears here once the Dean knows your goal and where you are.')}
          </p>
        )}
      </div>

      <div className={`oh-finish${projection ? ' is-set' : ''}`} data-testid="plan-finish">
        <span className="oh-fact-label">{I18n.t('Projected finish')}</span>
        {projection ? (
          <>
            <strong>{formatDate(projection.finish_on)}</strong>
            <em>
              {I18n.t('%{hours} of study from the drafted syllabi', {
                hours: formatHours(projection.total_hours),
              })}
              {projection.basis ? ` · ${projection.basis}` : ''}
            </em>
          </>
        ) : (
          <em>
            {openCourses.length
              ? I18n.t(
                  'Appears once the faculty has drafted every syllabus (%{done} of %{total} so far).',
                  {
                    done: drafted,
                    total: openCourses.length,
                  },
                )
              : I18n.t(
                  'Appears once the faculty has drafted your syllabi. It cannot be estimated before.',
                )}
          </em>
        )}
      </div>
    </aside>
  )
}
