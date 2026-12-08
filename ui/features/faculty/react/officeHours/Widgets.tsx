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

import {useState} from 'react'
import {useScope as createI18nScope} from '@canvas/i18n'
import {Button} from '@instructure/ui-buttons'
import {
  DAY_KEYS,
  type AvailabilityWidget,
  type ChoiceWidget,
  type CourseStatus,
  type DayKey,
  type MaterialWidget,
  type ProposalWidget,
  type QuizWidget,
  type RatingsWidget,
  type Widget,
  type WidgetResponse,
} from './types'

const I18n = createI18nScope('faculty')

type Answer = (response: WidgetResponse) => void
type Props<W> = {widget: W; disabled: boolean; onAnswer: Answer}

export function formatHours(value: number) {
  const rounded = Math.round(value * 10) / 10
  return I18n.t('%{hours} h', {hours: rounded})
}

export function dayLabel(day: DayKey) {
  const labels: Record<DayKey, string> = {
    mon: I18n.t('Mon'),
    tue: I18n.t('Tue'),
    wed: I18n.t('Wed'),
    thu: I18n.t('Thu'),
    fri: I18n.t('Fri'),
    sat: I18n.t('Sat'),
    sun: I18n.t('Sun'),
  }
  return labels[day]
}

export function StatusPill({status}: {status: CourseStatus}) {
  const label = {
    placed: I18n.t('Placed out'),
    review: I18n.t('Review'),
    full: I18n.t('Full course'),
  }[status]
  return <span className={`oh-pill oh-pill-${status}`}>{label}</span>
}

function ChoiceView({widget, disabled, onAnswer}: Props<ChoiceWidget>) {
  const [selected, setSelected] = useState<string[]>([])
  const [other, setOther] = useState('')
  const pick = (id: string) => {
    if (!widget.multiple) return onAnswer({selected: [id]})
    setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]))
  }
  return (
    <div className="oh-widget-chips">
      <div className="oh-chips">
        {widget.options.map(o => (
          <button
            key={o.id}
            type="button"
            className={`oh-chip${selected.includes(o.id) ? ' is-selected' : ''}`}
            title={o.hint}
            disabled={disabled}
            aria-pressed={widget.multiple ? selected.includes(o.id) : undefined}
            onClick={() => pick(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {(widget.multiple || widget.allow_other) && (
        <div className="oh-row">
          {widget.allow_other && (
            <input
              className="oh-input"
              value={other}
              disabled={disabled}
              placeholder={I18n.t('Something else…')}
              aria-label={I18n.t('Something else')}
              onChange={e => setOther(e.target.value)}
            />
          )}
          <Button
            size="small"
            color="primary"
            interaction={disabled || (!selected.length && !other.trim()) ? 'disabled' : 'enabled'}
            onClick={() => onAnswer({selected, other})}
          >
            {I18n.t('Continue')}
          </Button>
        </div>
      )}
    </div>
  )
}

function RatingsView({widget, disabled, onAnswer}: Props<RatingsWidget>) {
  const [ratings, setRatings] = useState<Record<string, number>>({})
  return (
    <div className="oh-card">
      <table className="oh-rate">
        <tbody>
          {widget.topics.map(t => (
            <tr key={t.id}>
              <th scope="row" title={t.hint}>
                {t.label}
              </th>
              <td>
                <div className="oh-seg" role="group" aria-label={t.label}>
                  {widget.scale.map((label, i) => (
                    <button
                      key={label}
                      type="button"
                      disabled={disabled}
                      aria-pressed={ratings[t.id] === i}
                      className={ratings[t.id] === i ? 'is-selected' : ''}
                      onClick={() => setRatings(r => ({...r, [t.id]: i}))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="oh-foot">
        <span className="oh-muted">{I18n.t('Rough is fine.')}</span>
        <Button
          size="small"
          color="primary"
          interaction={disabled ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({ratings})}
        >
          {Object.keys(ratings).length ? I18n.t('That’s me') : I18n.t('Not sure, quiz me')}
        </Button>
      </div>
    </div>
  )
}

function QuizView({widget, disabled, onAnswer}: Props<QuizWidget>) {
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const [text, setText] = useState('')
  const q = widget.questions[index]
  const total = widget.questions.length
  const record = (value: number | string) => {
    const next = {...answers, [q.id]: value}
    setAnswers(next)
    setText('')
    if (index + 1 >= total) onAnswer({answers: next})
    else setIndex(index + 1)
  }
  return (
    <div className="oh-card">
      <div className="oh-quiz-meta">
        <span>{I18n.t('Question %{n} of %{total}', {n: index + 1, total})}</span>
        {q.topic && <span>{q.topic}</span>}
      </div>
      <div className="oh-quiz-bar" aria-hidden="true">
        <i style={{width: `${(index / total) * 100}%`}} />
      </div>
      <p className="oh-quiz-q">{q.prompt}</p>
      {q.options?.length ? (
        <div className="oh-opts">
          {q.options.map((option, i) => (
            <button
              key={option}
              type="button"
              className="oh-opt"
              disabled={disabled}
              onClick={() => record(i)}
            >
              <span className="oh-opt-key" aria-hidden="true">
                {String.fromCharCode(65 + i)}
              </span>
              {option}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="oh-row"
          onSubmit={e => {
            e.preventDefault()
            if (text.trim()) record(text.trim())
          }}
        >
          <input
            className="oh-input"
            value={text}
            disabled={disabled}
            aria-label={I18n.t('Your answer')}
            placeholder={I18n.t('Your answer')}
            onChange={e => setText(e.target.value)}
          />
          <Button size="small" color="primary" type="submit" interaction={disabled ? 'disabled' : 'enabled'}>
            {I18n.t('Next')}
          </Button>
        </form>
      )}
      <button type="button" className="oh-opt oh-opt-unsure" disabled={disabled} onClick={() => record('unsure')}>
        {I18n.t('I don’t know yet')}
      </button>
    </div>
  )
}

const PRESETS: {label: () => string; days: Partial<Record<DayKey, number>>}[] = [
  {label: () => I18n.t('Evenings'), days: {mon: 1.5, tue: 1.5, wed: 1.5, thu: 1.5}},
  {label: () => I18n.t('Weekends'), days: {sat: 4, sun: 4}},
  {label: () => I18n.t('Every day'), days: {mon: 2, tue: 2, wed: 2, thu: 2, fri: 2, sat: 2, sun: 2}},
  {label: () => I18n.t('Full time'), days: {mon: 7, tue: 7, wed: 7, thu: 7, fri: 7}},
]

function AvailabilityView({widget, disabled, onAnswer}: Props<AvailabilityWidget>) {
  const [days, setDays] = useState<Partial<Record<DayKey, number>>>({})
  const weekly = DAY_KEYS.reduce((sum, d) => sum + (days[d] || 0), 0)
  const set = (d: DayKey, hours: number) =>
    setDays(current => ({...current, [d]: Math.max(0, Math.min(24, hours))}))
  return (
    <div className="oh-card">
      <div className="oh-chips">
        {PRESETS.map(p => (
          <button key={p.label()} type="button" className="oh-chip" disabled={disabled} onClick={() => setDays(p.days)}>
            {p.label()}
          </button>
        ))}
      </div>
      <div className="oh-days">
        {DAY_KEYS.map(d => {
          const hours = days[d] || 0
          return (
            <div key={d} className={`oh-day${hours ? ' is-on' : ''}`}>
              <button
                type="button"
                className="oh-day-toggle"
                aria-pressed={hours > 0}
                disabled={disabled}
                onClick={() => set(d, hours ? 0 : 2)}
              >
                {dayLabel(d)}
              </button>
              <div className="oh-day-hours">
                {hours ? (
                  <>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={I18n.t('Less time on %{day}', {day: dayLabel(d)})}
                      onClick={() => set(d, hours - 0.5)}
                    >
                      −
                    </button>
                    <span>{formatHours(hours)}</span>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={I18n.t('More time on %{day}', {day: dayLabel(d)})}
                      onClick={() => set(d, hours + (hours >= 4 ? 1 : 0.5))}
                    >
                      +
                    </button>
                  </>
                ) : (
                  <span className="oh-muted">{I18n.t('Off')}</span>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {widget.note && <p className="oh-note">{widget.note}</p>}
      <div className="oh-foot">
        <span className="oh-muted">
          <strong>{formatHours(weekly)}</strong> {I18n.t('a week. No deadline: pace follows how you learn.')}
        </span>
        <Button
          size="small"
          color="primary"
          interaction={disabled || !weekly ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({days})}
        >
          {I18n.t('Use this schedule')}
        </Button>
      </div>
    </div>
  )
}

function MaterialView({widget, disabled, onAnswer}: Props<MaterialWidget>) {
  const [ref, setRef] = useState('')
  const kind = /^https?:\/\/\S+$/i.test(ref.trim())
    ? 'url'
    : /^(\/|~\/)/.test(ref.trim())
      ? 'folder'
      : null
  return (
    <div className="oh-card">
      <label className="oh-label" htmlFor={`${widget.id}-ref`}>
        {I18n.t('A folder on this Mac or a link')}
      </label>
      <input
        id={`${widget.id}-ref`}
        className="oh-input"
        value={ref}
        disabled={disabled}
        placeholder="https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/"
        onChange={e => setRef(e.target.value)}
      />
      <p className="oh-hint">
        {kind === 'folder'
          ? I18n.t('Read in place, never copied or uploaded. The faculty can read it but not change it.')
          : kind === 'url'
            ? I18n.t('The Dean reads the course page and builds from it.')
            : widget.note || I18n.t('For example lecture notes, a textbook folder, or an MIT OpenCourseWare course.')}
      </p>
      <div className="oh-foot">
        <button type="button" className="oh-link" disabled={disabled} onClick={() => onAnswer({skip: true})}>
          {I18n.t('Nothing, use the library')}
        </button>
        <Button
          size="small"
          color="primary"
          interaction={disabled || !kind ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({ref: ref.trim()})}
        >
          {I18n.t('Use this')}
        </Button>
      </div>
    </div>
  )
}

function ProposalView({widget, disabled, onAnswer}: Props<ProposalWidget>) {
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  return (
    <div className="oh-card">
      <ol className="oh-proposal">
        {widget.courses.map(c => (
          <li key={c.code}>
            <div>
              <strong>{c.code}</strong> {c.title}
              {c.why && <div className="oh-muted">{c.why}</div>}
            </div>
            <StatusPill status={c.status} />
          </li>
        ))}
      </ol>
      {widget.note && <p className="oh-note">{widget.note}</p>}
      {changing ? (
        <form
          className="oh-row"
          onSubmit={e => {
            e.preventDefault()
            onAnswer({decision: 'change', note})
          }}
        >
          <input
            className="oh-input"
            value={note}
            autoFocus={true}
            disabled={disabled}
            aria-label={I18n.t('What should change?')}
            placeholder={I18n.t('What should change? e.g. push me harder')}
            onChange={e => setNote(e.target.value)}
          />
          <Button size="small" type="submit" interaction={disabled || !note.trim() ? 'disabled' : 'enabled'}>
            {I18n.t('Send')}
          </Button>
        </form>
      ) : (
        <div className="oh-foot">
          <span className="oh-muted">{I18n.t('Each course gets its own faculty agent.')}</span>
          <span className="oh-actions">
            <Button size="small" interaction={disabled ? 'disabled' : 'enabled'} onClick={() => setChanging(true)}>
              {I18n.t('Change something')}
            </Button>
            <Button
              size="small"
              color="primary"
              interaction={disabled ? 'disabled' : 'enabled'}
              onClick={() => onAnswer({decision: 'approve'})}
            >
              {I18n.t('Approve and start')}
            </Button>
          </span>
        </div>
      )}
    </div>
  )
}

/** A structured question the Dean asked through office_hours_ask. */
export function WidgetView({widget, disabled, onAnswer}: Props<Widget>) {
  if (widget.response) return null
  const props = {disabled, onAnswer}
  return (
    <div className="oh-widget" data-testid={`widget-${widget.kind}`}>
      {widget.title && <div className="oh-widget-title">{widget.title}</div>}
      {widget.kind === 'choice' && <ChoiceView widget={widget} {...props} />}
      {widget.kind === 'ratings' && <RatingsView widget={widget} {...props} />}
      {widget.kind === 'quiz' && <QuizView widget={widget} {...props} />}
      {widget.kind === 'availability' && <AvailabilityView widget={widget} {...props} />}
      {widget.kind === 'material' && <MaterialView widget={widget} {...props} />}
      {widget.kind === 'proposal' && <ProposalView widget={widget} {...props} />}
    </div>
  )
}
