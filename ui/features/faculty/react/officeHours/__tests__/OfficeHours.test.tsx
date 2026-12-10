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

import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react'
import {FILES_DROPPED} from '../Attachments'
import {activityLabel, type ChatAgent, dean, OfficeHours} from '../OfficeHours'
import {WidgetView} from '../Widgets'
import type {OfficeHoursHook} from '../useOfficeHours'
import type {OfficeHoursState} from '../types'

function makeHook(state: OfficeHoursState): OfficeHoursHook {
  return {
    state,
    loading: false,
    sending: false,
    error: null,
    thread: 'main',
    selectThread: vi.fn(),
    send: vi.fn().mockResolvedValue(true),
    answer: vi.fn().mockResolvedValue(true),
    retry: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
  }
}

const basePlan = {
  goals: [
    {
      id: 'maths',
      text: 'Learn undergraduate maths',
      stage: 'building',
      path: [
        {
          code: 'MATH 101',
          title: 'Calculus I',
          status: 'full' as const,
          syllabus_hours: 60,
          course_id: 10,
          runtime_state: 'working' as const,
        },
      ],
    },
  ],
  knowledge: null,
  availability: {days: {mon: 2, wed: 2, sat: 4}, weekly_hours: 8},
  materials: [],
  pace: 1,
  projection: {
    finish_on: '2027-02-01',
    total_hours: 60,
    effective_hours: 60,
    pace: 1,
    drafted: 1,
    open_count: 1,
    pending_reason: null,
  },
}

describe('OfficeHours', () => {
  afterEach(() => {
    cleanup()
  })

  it('keeps the composer enabled while a widget is open and renders compaction dividers + faculty roster', () => {
    const state: OfficeHoursState = {
      messages: [
        {
          id: 'm1',
          role: 'system',
          kind: 'compaction',
          text: 'Earlier conversation summarized',
          at: '2026-12-08T10:00:00Z',
        },
        {
          id: 'm2',
          role: 'dean',
          text: 'Which topic should we focus on?',
          at: '2026-12-08T10:01:00Z',
          widgets: [
            {
              id: 'w1',
              kind: 'choice',
              title: 'Focus',
              options: [
                {id: 'o1', label: 'Calculus'},
                {id: 'o2', label: 'Linear Algebra'},
              ],
              response: null,
            },
          ],
        },
      ],
      plan: basePlan,
      faculty: {
        departments: [
          {
            slug: 'mathematics',
            name: 'Mathematics',
            courses: [
              {
                course_id: 10,
                code: 'MATH 101',
                title: 'Calculus I',
                bot: 'course-10',
                state: 'working',
              },
            ],
          },
        ],
        courses: [],
        assignments: [
          {
            id: 'as_1',
            bot: 'course-10',
            bot_label: 'MATH 101 Professor',
            requester: 'dean',
            mode: 'work',
            status: 'running',
            summary: null,
            error: null,
            reported: false,
            created_at: '2026-12-08T10:01:00Z',
            finished_at: null,
          },
        ],
      },
      run: null,
      updated_at: '2026-12-08T10:01:00Z',
    }

    render(<OfficeHours hook={makeHook(state)} />)

    expect(screen.getByTestId('compaction-divider')).toHaveTextContent(
      'Earlier conversation summarized',
    )
    expect(screen.getByTestId('widget-choice')).toBeInTheDocument()
    const composer = screen.getByLabelText('Message the Dean')
    expect(composer).not.toBeDisabled()
    expect(screen.getByTestId('faculty-roster')).toHaveTextContent('Department of Mathematics')
    expect(screen.getByTestId('active-assignments')).toHaveTextContent('MATH 101 Professor')
    // The professor link opens its thread with the Dean (or its main chat); work in flight opens its own.
    expect(screen.getByRole('link', {name: 'MATH 101 Professor'})).toHaveAttribute(
      'href',
      '/courses/10/professor?thread=dean',
    )
    expect(
      screen.getByRole('link', {name: 'MATH 101 Professor is working on an assignment…'}),
    ).toHaveAttribute('href', '/courses/10/professor?thread=as_1')
  })

  it('shows a notice just above the message box', () => {
    const state: OfficeHoursState = {messages: [], run: null, updated_at: null}
    render(<OfficeHours hook={makeHook(state)} notice={<div>Usage limit reached</div>} />)
    const notice = screen.getByText('Usage limit reached')
    const box = screen.getByRole('textbox')
    expect(notice.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      screen.getByText('Teach me maths').compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('offers Try again after a failed turn, but not after one a usage limit paused', () => {
    const messages = [
      {id: 'm1', role: 'learner' as const, text: 'Plan my week', at: '2026-12-10T20:00:00Z'},
      {
        id: 'm2',
        role: 'system' as const,
        text: 'Paused: Anthropic usage limit reached.',
        at: '2026-12-10T20:00:01Z',
      },
    ]
    const failed: OfficeHoursState = {messages, run: null, updated_at: null}
    const {unmount} = render(<OfficeHours hook={makeHook(failed)} />)
    expect(screen.getByText('Try again')).toBeInTheDocument()
    unmount()
    render(
      <OfficeHours
        hook={makeHook({
          ...failed,
          interrupted: {provider: 'anthropic', at: '2026-12-10T20:00:01Z'},
        })}
      />,
    )
    expect(screen.queryByText('Try again')).toBeNull()
  })

  it('prefers server-provided faculty activity labels', () => {
    expect(
      activityLabel([
        {
          type: 'tool.started',
          tool: 'mcp:openlms/faculty_coordinate',
          label: 'Asking the MATH 221 professor…',
        },
      ]),
    ).toBe('Asking the MATH 221 professor…')
    expect(activityLabel([{type: 'status', label: 'Catching up on the conversation…'}])).toBe(
      'Catching up on the conversation…',
    )
  })

  it('attaches files the Mac app drops on office hours and sends their paths', async () => {
    const hook = makeHook({messages: [], plan: basePlan, run: null, updated_at: null})
    render(<OfficeHours hook={hook} />)
    const chat = screen.getByTestId('office-hours')
    const drop = (target: Element | null, files: {path: string; name: string}[]) => {
      document.elementFromPoint = vi.fn().mockReturnValue(target)
      act(() => {
        window.dispatchEvent(
          new CustomEvent(FILES_DROPPED, {
            detail: {x: 10, y: 10, files: files.map(f => ({...f, kind: 'file'}))},
          }),
        )
      })
    }
    const notes = {path: '/Users/me/Studies/notes.pdf', name: 'notes.pdf'}
    const essay = {path: '/Users/me/Studies/essay.docx', name: 'essay.docx'}

    drop(document.body, [notes])
    expect(screen.queryByTestId('attachment-tray')).not.toBeInTheDocument()

    drop(screen.getByLabelText('Message the Dean'), [notes, essay])
    drop(chat, [notes])
    expect(screen.getByTestId('attachment-tray')).toHaveTextContent('notes.pdf')
    expect(within(screen.getByTestId('attachment-tray')).getAllByRole('listitem')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', {name: 'Remove essay.docx'}))
    expect(screen.getByTestId('attachment-tray')).not.toHaveTextContent('essay.docx')

    fireEvent.click(screen.getByRole('button', {name: 'Send'}))
    expect(hook.send).toHaveBeenCalledWith('', [expect.objectContaining(notes)])
    await waitFor(() => expect(screen.queryByTestId('attachment-tray')).not.toBeInTheDocument())
  })

  it('switches threads from the picker, with a star on main', async () => {
    const hook = makeHook({
      messages: [],
      plan: basePlan,
      run: null,
      updated_at: null,
      threads: [
        {id: 'main', title: 'Main'},
        {id: 'th_0123456789ab', title: 'Python Alongside MATH 100'},
      ],
    })
    render(<OfficeHours hook={hook} />)
    fireEvent.click(screen.getByTestId('office-hours-thread-picker'))
    fireEvent.click(await screen.findByText('Python Alongside MATH 100'))
    expect(hook.selectThread).toHaveBeenCalledWith('th_0123456789ab')
    fireEvent.click(screen.getByTestId('office-hours-thread-picker'))
    fireEvent.click(await screen.findByText('New thread'))
    expect(hook.selectThread).toHaveBeenCalledWith(null)
  })

  it("lets the learner read a professor's thread with the Dean, but not write in it", async () => {
    const professor: ChatAgent = {
      ...dean(),
      role: 'professor',
      name: 'CEE 1.050 Professor',
      heading: 'CEE 1.050 Professor',
      inputLabel: 'Message CEE 1.050 Professor',
      examples: [],
    }
    const threads = [
      {id: 'main', title: 'Main'},
      {id: 'as_0123456789ab', title: 'Rename the course to MIT…', kind: 'dean' as const},
    ]
    const hook = {
      ...makeHook({
        thread_id: 'as_0123456789ab',
        threads,
        read_only: true,
        messages: [
          {
            id: 'a',
            role: 'dean',
            text: 'Rename the course to MIT 1.050',
            at: '2026-12-09T10:00:00Z',
          },
          {id: 'b', role: 'professor', text: 'MIT or CEE?', at: '2026-12-09T10:01:00Z'},
        ],
        run: {id: 'run_1', status: 'running'},
        activity: [{type: 'tool.started', tool: 'mcp:openlms/rename_course'}],
        updated_at: null,
      }),
      thread: 'as_0123456789ab',
    }
    render(<OfficeHours hook={hook} agent={professor} />)

    const log = screen.getByTestId('office-hours')
    expect(within(log).getByText('Rename the course to MIT 1.050')).toBeInTheDocument()
    expect(within(log).getAllByText('Dean of Faculty')).toHaveLength(1)
    expect(within(log).getAllByText('CEE 1.050 Professor')).toHaveLength(3) // heading, reply, working
    expect(screen.getByTestId('dean-thinking')).toHaveTextContent('Checking OpenLMS')
    expect(screen.queryByRole('button', {name: 'Stop'})).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Message CEE 1.050 Professor')).not.toBeInTheDocument()
    expect(screen.queryByTestId('plan-panel')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('office-hours-thread-picker'))
    expect(await screen.findByText('With the Dean')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Main'))
    expect(hook.selectThread).toHaveBeenCalledWith('main')
  })

  it("names a new thread with the message's first words until it is listed", () => {
    const hook = {
      ...makeHook({messages: [], plan: basePlan, run: null, updated_at: null}),
      thread: null,
    }
    render(<OfficeHours hook={{...hook, title: 'Should I learn Python alongside…'}} />)
    expect(screen.getByTestId('office-hours-thread-picker')).toHaveTextContent(
      'Should I learn Python alongside…',
    )
  })

  it('answers a shuffled placement quiz with the original option index', () => {
    const onAnswer = vi.fn()
    const options = ['right', 'wrong-a', 'wrong-b', 'wrong-c']
    const widget = {
      id: 'w1',
      kind: 'quiz' as const,
      response: null,
      questions: [{id: 'q1', prompt: 'Pick', options}],
    }
    render(<WidgetView widget={widget} disabled={false} onAnswer={onAnswer} />)
    fireEvent.click(screen.getByLabelText(/\. right$/))
    fireEvent.click(screen.getByText('Submit'))
    expect(onAnswer).toHaveBeenCalledWith({answers: {q1: 0}})
  })
  it('folds a settled form into a lip that opens a read-only copy', () => {
    const widget = {
      id: 'w2',
      kind: 'proposal' as const,
      title: 'Your path',
      response: {set_by: 'dean'},
      courses: [{code: 'MATH 221', title: 'Linear Algebra', status: 'full' as const}],
    }
    render(<WidgetView widget={widget} disabled={false} onAnswer={vi.fn()} />)
    const lip = screen.getByRole('button', {name: 'Your path'})
    expect(lip).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Approve and start')).not.toBeInTheDocument()

    fireEvent.click(lip)
    expect(lip).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Approve and start').closest('button')).toBeDisabled()
  })
})
