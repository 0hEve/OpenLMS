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
import {ScreenReaderContent} from '@instructure/ui-a11y-content'
import {Button, CondensedButton} from '@instructure/ui-buttons'
import {Checkbox, CheckboxGroup} from '@instructure/ui-checkbox'
import {Flex} from '@instructure/ui-flex'
import {NumberInput} from '@instructure/ui-number-input'
import {Pill} from '@instructure/ui-pill'
import {RadioInput, RadioInputGroup} from '@instructure/ui-radio-input'
import {Text} from '@instructure/ui-text'
import {TextInput} from '@instructure/ui-text-input'
import {View} from '@instructure/ui-view'
import {
  DAY_KEYS,
  type AvailabilityWidget,
  type ChoiceWidget,
  type CourseStatus,
  type DayKey,
  type MaterialWidget,
  type ProposalWidget,
  type QuizWidget,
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
  const meta: Record<CourseStatus, {label: string; color: 'success' | 'warning' | 'info'}> = {
    placed: {label: I18n.t('Placed out'), color: 'success'},
    review: {label: I18n.t('Review'), color: 'warning'},
    full: {label: I18n.t('Full course'), color: 'info'},
  }
  const {label, color} = meta[status]
  return <Pill color={color}>{label}</Pill>
}

function ChoiceView({widget, disabled, onAnswer}: Props<ChoiceWidget>) {
  const [selected, setSelected] = useState<string[]>([])
  const [other, setOther] = useState('')
  const canContinue = selected.length > 0 || other.trim().length > 0

  return (
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      {widget.multiple ? (
        <CheckboxGroup
          name={`choice-${widget.id}`}
          description={
            <ScreenReaderContent>{widget.title || I18n.t('Options')}</ScreenReaderContent>
          }
          value={selected}
          disabled={disabled}
          onChange={vals => setSelected(vals.map(String))}
        >
          {widget.options.map(o => (
            <Checkbox key={o.id} value={o.id} label={o.hint ? `${o.label} — ${o.hint}` : o.label} />
          ))}
        </CheckboxGroup>
      ) : (
        <RadioInputGroup
          name={`choice-${widget.id}`}
          description={
            <ScreenReaderContent>{widget.title || I18n.t('Options')}</ScreenReaderContent>
          }
          value={selected[0] ?? ''}
          disabled={disabled}
          onChange={(_e, val) => setSelected([String(val)])}
        >
          {widget.options.map(o => (
            <RadioInput
              key={o.id}
              value={o.id}
              label={o.hint ? `${o.label} — ${o.hint}` : o.label}
            />
          ))}
        </RadioInputGroup>
      )}
      <Flex gap="small" alignItems="end" margin="small 0 0">
        {widget.allow_other && (
          <Flex.Item shouldGrow shouldShrink>
            <TextInput
              renderLabel={<ScreenReaderContent>{I18n.t('Something else')}</ScreenReaderContent>}
              value={other}
              interaction={disabled ? 'disabled' : 'enabled'}
              placeholder={I18n.t('Something else…')}
              onChange={(_e, value) => setOther(value)}
            />
          </Flex.Item>
        )}
        <Button
          size="small"
          color="primary"
          interaction={disabled || !canContinue ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({selected, other})}
        >
          {I18n.t('Continue')}
        </Button>
      </Flex>
    </View>
  )
}

function QuizView({widget, disabled, onAnswer}: Props<QuizWidget>) {
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const [picked, setPicked] = useState<string>('')
  const [text, setText] = useState('')
  const q = widget.questions[index]
  const total = widget.questions.length

  const record = (value: number | string) => {
    const next = {...answers, [q.id]: value}
    setAnswers(next)
    setPicked('')
    setText('')
    if (index + 1 >= total) onAnswer({answers: next})
    else setIndex(index + 1)
  }

  return (
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      <div className="oh-quiz-meta">
        <Text size="small" color="secondary">
          {I18n.t('Question %{n} of %{total}', {n: index + 1, total})}
        </Text>
        {q.topic && (
          <Text size="small" color="secondary">
            {q.topic}
          </Text>
        )}
      </div>
      <div className="oh-quiz-bar" aria-hidden="true">
        <i style={{width: `${(index / total) * 100}%`}} />
      </div>
      <View as="div" margin="x-small 0 small">
        <Text weight="bold">{q.prompt}</Text>
      </View>
      {q.options?.length ? (
        <>
          <RadioInputGroup
            name={`quiz-${widget.id}-${q.id}`}
            description={<ScreenReaderContent>{q.prompt}</ScreenReaderContent>}
            value={picked}
            disabled={disabled}
            onChange={(_e, val) => setPicked(String(val))}
          >
            {q.options.map((option, i) => (
              <RadioInput
                key={`${q.id}-${i}`}
                value={String(i)}
                label={`${String.fromCharCode(65 + i)}. ${option}`}
              />
            ))}
          </RadioInputGroup>
          <Flex gap="small" alignItems="center" justifyItems="space-between" margin="small 0 0">
            <CondensedButton
              size="small"
              interaction={disabled ? 'disabled' : 'enabled'}
              onClick={() => record('unsure')}
            >
              {I18n.t('I don’t know yet')}
            </CondensedButton>
            <Button
              size="small"
              color="primary"
              interaction={disabled || picked === '' ? 'disabled' : 'enabled'}
              onClick={() => record(Number(picked))}
            >
              {index + 1 >= total ? I18n.t('Submit') : I18n.t('Next')}
            </Button>
          </Flex>
        </>
      ) : (
        <>
          <form
            onSubmit={e => {
              e.preventDefault()
              if (text.trim()) record(text.trim())
            }}
          >
            <Flex gap="small" alignItems="end">
              <Flex.Item shouldGrow shouldShrink>
                <TextInput
                  renderLabel={<ScreenReaderContent>{I18n.t('Your answer')}</ScreenReaderContent>}
                  value={text}
                  interaction={disabled ? 'disabled' : 'enabled'}
                  placeholder={I18n.t('Your answer')}
                  onChange={(_e, value) => setText(value)}
                />
              </Flex.Item>
              <Button
                size="small"
                color="primary"
                type="submit"
                interaction={disabled || !text.trim() ? 'disabled' : 'enabled'}
              >
                {index + 1 >= total ? I18n.t('Submit') : I18n.t('Next')}
              </Button>
            </Flex>
          </form>
          <View as="div" margin="small 0 0">
            <CondensedButton
              size="small"
              interaction={disabled ? 'disabled' : 'enabled'}
              onClick={() => record('unsure')}
            >
              {I18n.t('I don’t know yet')}
            </CondensedButton>
          </View>
        </>
      )}
    </View>
  )
}

const PRESETS: {label: () => string; days: Partial<Record<DayKey, number>>}[] = [
  {label: () => I18n.t('Evenings'), days: {mon: 1.5, tue: 1.5, wed: 1.5, thu: 1.5}},
  {label: () => I18n.t('Weekends'), days: {sat: 4, sun: 4}},
  {
    label: () => I18n.t('Every day'),
    days: {mon: 2, tue: 2, wed: 2, thu: 2, fri: 2, sat: 2, sun: 2},
  },
  {label: () => I18n.t('Full time'), days: {mon: 7, tue: 7, wed: 7, thu: 7, fri: 7}},
]

function AvailabilityView({widget, disabled, onAnswer}: Props<AvailabilityWidget>) {
  const [days, setDays] = useState<Partial<Record<DayKey, number>>>({})
  const weekly = DAY_KEYS.reduce((sum, d) => sum + (days[d] || 0), 0)
  const set = (d: DayKey, hours: number) =>
    setDays(current => ({...current, [d]: Math.max(0, Math.min(24, Math.round(hours * 2) / 2))}))

  return (
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      <Flex gap="xx-small" wrap="wrap" margin="0 0 small">
        {PRESETS.map(p => (
          <Button
            key={p.label()}
            size="small"
            interaction={disabled ? 'disabled' : 'enabled'}
            onClick={() => setDays(p.days)}
          >
            {p.label()}
          </Button>
        ))}
      </Flex>
      <div className="oh-days">
        {DAY_KEYS.map(d => {
          const hours = days[d] || 0
          return (
            <div key={d} className={`oh-day${hours ? ' is-on' : ''}`}>
              <Checkbox
                label={dayLabel(d)}
                checked={hours > 0}
                disabled={disabled}
                onChange={() => set(d, hours ? 0 : 2)}
              />
              {hours > 0 ? (
                <NumberInput
                  renderLabel={
                    <ScreenReaderContent>
                      {I18n.t('Hours on %{day}', {day: dayLabel(d)})}
                    </ScreenReaderContent>
                  }
                  size="medium"
                  value={hours}
                  interaction={disabled ? 'disabled' : 'enabled'}
                  onIncrement={() => set(d, hours + (hours >= 4 ? 1 : 0.5))}
                  onDecrement={() => set(d, hours - 0.5)}
                  onChange={(_e, val) => {
                    const n = Number(val)
                    if (Number.isFinite(n)) set(d, n)
                  }}
                />
              ) : (
                <Text size="small" color="secondary">
                  {I18n.t('Off')}
                </Text>
              )}
            </div>
          )
        })}
      </div>
      {widget.note && (
        <View as="div" margin="x-small 0 0">
          <Text size="small" color="secondary">
            {widget.note}
          </Text>
        </View>
      )}
      <div className="oh-foot">
        <Text size="small" color="secondary">
          <Text weight="bold">{formatHours(weekly)}</Text>{' '}
          {I18n.t('a week. No deadline: pace follows how you learn.')}
        </Text>
        <Button
          size="small"
          color="primary"
          interaction={disabled || !weekly ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({days})}
        >
          {I18n.t('Use this schedule')}
        </Button>
      </div>
    </View>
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
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      <TextInput
        id={`${widget.id}-ref`}
        renderLabel={I18n.t('A folder on this Mac or a link')}
        value={ref}
        interaction={disabled ? 'disabled' : 'enabled'}
        placeholder="https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/"
        onChange={(_e, value) => setRef(value)}
      />
      <View as="div" margin="xx-small 0 0">
        <Text size="small" color="secondary">
          {kind === 'folder'
            ? I18n.t(
                'Read in place, never copied or uploaded. The faculty can read it but not change it.',
              )
            : kind === 'url'
              ? I18n.t('The Dean reads the course page and builds from it.')
              : widget.note ||
                I18n.t(
                  'For example lecture notes, a textbook folder, or an MIT OpenCourseWare course.',
                )}
        </Text>
      </View>
      <div className="oh-foot">
        <CondensedButton
          size="small"
          interaction={disabled ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({skip: true})}
        >
          {I18n.t('Nothing, use the library')}
        </CondensedButton>
        <Button
          size="small"
          color="primary"
          interaction={disabled || !kind ? 'disabled' : 'enabled'}
          onClick={() => onAnswer({ref: ref.trim()})}
        >
          {I18n.t('Use this')}
        </Button>
      </div>
    </View>
  )
}

function ProposalView({widget, disabled, onAnswer}: Props<ProposalWidget>) {
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  return (
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      <ol className="oh-proposal">
        {widget.courses.map((c, idx) => (
          <li key={`${c.code}-${idx}`}>
            <div>
              <strong>{c.code}</strong> {c.title}
              {c.why && (
                <div>
                  <Text size="small" color="secondary">
                    {c.why}
                  </Text>
                </div>
              )}
            </div>
            <StatusPill status={c.status} />
          </li>
        ))}
      </ol>
      {widget.note && (
        <View as="div" margin="x-small 0 0">
          <Text size="small" color="secondary">
            {widget.note}
          </Text>
        </View>
      )}
      {changing ? (
        <form
          onSubmit={e => {
            e.preventDefault()
            if (note.trim()) onAnswer({decision: 'change', note})
          }}
        >
          <Flex gap="small" alignItems="end" margin="small 0 0">
            <Flex.Item shouldGrow shouldShrink>
              <TextInput
                renderLabel={
                  <ScreenReaderContent>{I18n.t('What should change?')}</ScreenReaderContent>
                }
                value={note}
                interaction={disabled ? 'disabled' : 'enabled'}
                placeholder={I18n.t('What should change? e.g. push me harder')}
                onChange={(_e, value) => setNote(value)}
              />
            </Flex.Item>
            <Button
              size="small"
              interaction={disabled ? 'disabled' : 'enabled'}
              onClick={() => {
                setChanging(false)
                setNote('')
              }}
            >
              {I18n.t('Cancel')}
            </Button>
            <Button
              size="small"
              color="primary"
              type="submit"
              interaction={disabled || !note.trim() ? 'disabled' : 'enabled'}
            >
              {I18n.t('Send')}
            </Button>
          </Flex>
        </form>
      ) : (
        <div className="oh-foot">
          <Text size="small" color="secondary">
            {I18n.t('Each course gets its own faculty agent.')}
          </Text>
          <Flex gap="x-small">
            <Button
              size="small"
              interaction={disabled ? 'disabled' : 'enabled'}
              onClick={() => setChanging(true)}
            >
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
          </Flex>
        </div>
      )}
    </View>
  )
}

/** A structured question the Dean asked through office_hours_ask. */
export function WidgetView({widget, disabled, onAnswer}: Props<Widget>) {
  if (widget.response) return null
  const props = {disabled, onAnswer}
  return (
    <div className="oh-widget" data-testid={`widget-${widget.kind}`}>
      {widget.title && (
        <View as="div" margin="0 0 xx-small">
          <Text size="small" weight="bold">
            {widget.title}
          </Text>
        </View>
      )}
      {widget.kind === 'choice' && <ChoiceView widget={widget} {...props} />}
      {widget.kind === 'quiz' && <QuizView widget={widget} {...props} />}
      {widget.kind === 'availability' && <AvailabilityView widget={widget} {...props} />}
      {widget.kind === 'material' && <MaterialView widget={widget} {...props} />}
      {widget.kind === 'proposal' && <ProposalView widget={widget} {...props} />}
    </div>
  )
}
