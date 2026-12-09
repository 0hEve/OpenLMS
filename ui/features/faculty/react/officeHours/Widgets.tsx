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

import {type ReactNode, useState} from 'react'
import {shuffle} from 'es-toolkit'
import {useScope as createI18nScope} from '@canvas/i18n'
import {ScreenReaderContent} from '@instructure/ui-a11y-content'
import {Button, CondensedButton} from '@instructure/ui-buttons'
import {Checkbox, CheckboxGroup} from '@instructure/ui-checkbox'
import {Flex} from '@instructure/ui-flex'
import {IconArrowOpenDownLine, IconArrowOpenUpLine} from '@instructure/ui-icons'
import {NumberInput} from '@instructure/ui-number-input'
import {Pill} from '@instructure/ui-pill'
import {RadioInput, RadioInputGroup} from '@instructure/ui-radio-input'
import {Text} from '@instructure/ui-text'
import {TextInput} from '@instructure/ui-text-input'
import {View} from '@instructure/ui-view'
import {MathText} from '@canvas/latex'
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
const interact = (off: boolean): 'disabled' | 'enabled' => (off ? 'disabled' : 'enabled')

type Answer = (response: WidgetResponse) => void
type Props<W> = {widget: W; disabled: boolean; onAnswer: Answer}

function Card({children}: {children: ReactNode}) {
  return (
    <View as="div" className="oh-card" padding="small" borderWidth="small" borderRadius="medium">
      {children}
    </View>
  )
}

export const formatHours = (value: number) =>
  I18n.t('%{hours} h', {hours: Math.round(value * 10) / 10})

export function dayLabel(day: DayKey) {
  return {
    mon: I18n.t('Mon'),
    tue: I18n.t('Tue'),
    wed: I18n.t('Wed'),
    thu: I18n.t('Thu'),
    fri: I18n.t('Fri'),
    sat: I18n.t('Sat'),
    sun: I18n.t('Sun'),
  }[day]
}

export function StatusPill({status}: {status: CourseStatus}) {
  const {label, color} = {
    placed: {label: I18n.t('Placed out'), color: 'success' as const},
    review: {label: I18n.t('Review'), color: 'warning' as const},
    full: {label: I18n.t('Full course'), color: 'info' as const},
  }[status]
  return <Pill color={color}>{label}</Pill>
}

function ChoiceView({widget, disabled, onAnswer}: Props<ChoiceWidget>) {
  const [selected, setSelected] = useState<string[]>([])
  const [other, setOther] = useState('')
  const desc = <ScreenReaderContent>{widget.title || I18n.t('Options')}</ScreenReaderContent>

  return (
    <Card>
      {widget.multiple ? (
        <CheckboxGroup
          name={`choice-${widget.id}`}
          description={desc}
          value={selected}
          disabled={disabled}
          onChange={vals => setSelected(vals.map(String))}
        >
          {widget.options.map(o => (
            <Checkbox
              key={o.id}
              value={o.id}
              label={<MathText text={o.hint ? `${o.label} — ${o.hint}` : o.label} />}
            />
          ))}
        </CheckboxGroup>
      ) : (
        <RadioInputGroup
          name={`choice-${widget.id}`}
          description={desc}
          value={selected[0] ?? ''}
          disabled={disabled}
          onChange={(_e, val) => setSelected([String(val)])}
        >
          {widget.options.map(o => (
            <RadioInput
              key={o.id}
              value={o.id}
              label={<MathText text={o.hint ? `${o.label} — ${o.hint}` : o.label} />}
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
              interaction={interact(disabled)}
              placeholder={I18n.t('Something else…')}
              onChange={(_e, v) => setOther(v)}
            />
          </Flex.Item>
        )}
        <Button
          size="small"
          color="primary"
          interaction={interact(disabled || (!selected.length && !other.trim()))}
          onClick={() => onAnswer({selected, other})}
        >
          {I18n.t('Continue')}
        </Button>
      </Flex>
    </Card>
  )
}

function QuizView({widget, disabled, onAnswer}: Props<QuizWidget>) {
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const [picked, setPicked] = useState('')
  const [text, setText] = useState('')
  // Agents tend to write the correct answer first, so shuffle once per widget.
  // Values stay the original indices, so the Dean's answer key still matches.
  const [orders] = useState(() =>
    widget.questions.map(x => shuffle(x.options?.map((_, i) => i) ?? [])),
  )
  const q = widget.questions[index]
  const order = orders[index]
  const total = widget.questions.length
  const nextLabel = index + 1 >= total ? I18n.t('Submit') : I18n.t('Next')

  const record = (value: number | string) => {
    const next = {...answers, [q.id]: value}
    setAnswers(next)
    setPicked('')
    setText('')
    if (index + 1 >= total) onAnswer({answers: next})
    else setIndex(index + 1)
  }

  return (
    <Card>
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
        <Text weight="bold">
          <MathText text={q.prompt} />
        </Text>
      </View>
      {q.options?.length ? (
        <RadioInputGroup
          name={`quiz-${widget.id}-${q.id}`}
          description={
            <ScreenReaderContent>
              <MathText text={q.prompt} />
            </ScreenReaderContent>
          }
          value={picked}
          disabled={disabled}
          onChange={(_e, val) => setPicked(String(val))}
        >
          {order.map((orig, i) => (
            <RadioInput
              key={`${q.id}-${orig}`}
              value={String(orig)}
              label={
                <>
                  {String.fromCharCode(65 + i)}. <MathText text={q.options?.[orig] ?? ''} />
                </>
              }
            />
          ))}
        </RadioInputGroup>
      ) : (
        <TextInput
          renderLabel={<ScreenReaderContent>{I18n.t('Your answer')}</ScreenReaderContent>}
          value={text}
          interaction={interact(disabled)}
          placeholder={I18n.t('Your answer')}
          onChange={(_e, v) => setText(v)}
          onKeyDown={e => {
            if (e.key === 'Enter' && text.trim()) {
              e.preventDefault()
              record(text.trim())
            }
          }}
        />
      )}
      <Flex gap="small" alignItems="center" justifyItems="space-between" margin="small 0 0">
        <CondensedButton
          size="small"
          interaction={interact(disabled)}
          onClick={() => record('unsure')}
        >
          {I18n.t('I don’t know yet')}
        </CondensedButton>
        <Button
          size="small"
          color="primary"
          interaction={interact(disabled || (q.options?.length ? picked === '' : !text.trim()))}
          onClick={() => record(q.options?.length ? Number(picked) : text.trim())}
        >
          {nextLabel}
        </Button>
      </Flex>
    </Card>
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
  const set = (d: DayKey, h: number) =>
    setDays(cur => ({...cur, [d]: Math.max(0, Math.min(24, Math.round(h * 2) / 2))}))

  return (
    <Card>
      <Flex gap="xx-small" wrap="wrap" margin="0 0 small">
        {PRESETS.map(p => (
          <Button
            key={p.label()}
            size="small"
            interaction={interact(disabled)}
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
                  interaction={interact(disabled)}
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
      <div className="oh-foot">
        <Button
          size="small"
          color="primary"
          interaction={interact(disabled || !weekly)}
          onClick={() => onAnswer({days})}
        >
          {I18n.t('Use this schedule')}
        </Button>
      </div>
    </Card>
  )
}

function MaterialView({widget, disabled, onAnswer}: Props<MaterialWidget>) {
  const [ref, setRef] = useState('')
  const kind = /^https?:\/\/\S+$/i.test(ref.trim())
    ? 'url'
    : /^(\/|~\/)/.test(ref.trim())
      ? 'folder'
      : null
  const hint =
    kind === 'folder'
      ? I18n.t(
          'Read in place, never copied or uploaded. The faculty can read it but not change it.',
        )
      : kind === 'url'
        ? I18n.t('The Dean reads the course page and builds from it.')
        : widget.note ||
          I18n.t('For example lecture notes, a textbook folder, or an MIT OpenCourseWare course.')

  return (
    <Card>
      <TextInput
        id={`${widget.id}-ref`}
        renderLabel={I18n.t('A folder on this Mac or a link')}
        value={ref}
        interaction={interact(disabled)}
        placeholder="https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/"
        onChange={(_e, v) => setRef(v)}
      />
      <View as="div" margin="xx-small 0 0">
        <Text size="small" color="secondary">
          {hint}
        </Text>
      </View>
      <div className="oh-foot">
        <CondensedButton
          size="small"
          interaction={interact(disabled)}
          onClick={() => onAnswer({skip: true})}
        >
          {I18n.t('Nothing, use the library')}
        </CondensedButton>
        <Button
          size="small"
          color="primary"
          interaction={interact(disabled || !kind)}
          onClick={() => onAnswer({ref: ref.trim()})}
        >
          {I18n.t('Use this')}
        </Button>
      </div>
    </Card>
  )
}

function ProposalView({widget, disabled, onAnswer}: Props<ProposalWidget>) {
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  return (
    <Card>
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
                interaction={interact(disabled)}
                placeholder={I18n.t('What should change? e.g. push me harder')}
                onChange={(_e, v) => setNote(v)}
              />
            </Flex.Item>
            <Button
              size="small"
              interaction={interact(disabled)}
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
              interaction={interact(disabled || !note.trim())}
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
            <Button size="small" interaction={interact(disabled)} onClick={() => setChanging(true)}>
              {I18n.t('Change something')}
            </Button>
            <Button
              size="small"
              color="primary"
              interaction={interact(disabled)}
              onClick={() => onAnswer({decision: 'approve'})}
            >
              {I18n.t('Approve and start')}
            </Button>
          </Flex>
        </div>
      )}
    </Card>
  )
}

const KIND_LABELS: Record<Widget['kind'], () => string> = {
  choice: () => I18n.t('Question'),
  quiz: () => I18n.t('Placement quiz'),
  availability: () => I18n.t('Weekly time'),
  material: () => I18n.t('Material'),
  proposal: () => I18n.t('Path proposal'),
}

export function WidgetView({widget, disabled, onAnswer}: Props<Widget>) {
  const [expanded, setExpanded] = useState(false)
  const closed = widget.response != null
  const props = {disabled: disabled || closed, onAnswer}
  const pane = (
    <>
      {widget.kind === 'choice' && <ChoiceView widget={widget} {...props} />}
      {widget.kind === 'quiz' && <QuizView widget={widget} {...props} />}
      {widget.kind === 'availability' && <AvailabilityView widget={widget} {...props} />}
      {widget.kind === 'material' && <MaterialView widget={widget} {...props} />}
      {widget.kind === 'proposal' && <ProposalView widget={widget} {...props} />}
    </>
  )

  // Answered or settled forms fold into a lip under the bubble; it opens a read-only copy.
  if (closed) {
    return (
      <div className="oh-widget is-closed" data-testid={`widget-${widget.kind}`}>
        <button
          type="button"
          className="oh-widget-lip"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <IconArrowOpenUpLine size="x-small" />
          ) : (
            <IconArrowOpenDownLine size="x-small" />
          )}
          <span className="oh-widget-lip-title">{widget.title || KIND_LABELS[widget.kind]()}</span>
          <span>
            {widget.response?.set_by === 'dean'
              ? I18n.t('Handled by the Dean')
              : I18n.t('Answered')}
          </span>
        </button>
        {expanded && <div className="oh-widget-pane">{pane}</div>}
      </div>
    )
  }

  return (
    <div className="oh-widget" data-testid={`widget-${widget.kind}`}>
      {widget.title && (
        <View as="div" margin="0 0 xx-small">
          <Text size="small" weight="bold">
            {widget.title}
          </Text>
        </View>
      )}
      {pane}
    </div>
  )
}
