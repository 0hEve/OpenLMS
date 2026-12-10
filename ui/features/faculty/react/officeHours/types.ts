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

export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type DayKey = (typeof DAY_KEYS)[number]

export type CourseStatus = 'placed' | 'review' | 'full'

export type PathCourse = {
  code: string
  title: string
  department?: string
  status: CourseStatus
  why?: string
  syllabus_hours?: number
  course_id?: number
  runtime_state?: 'idle' | 'queued' | 'working'
  status_note?: string
}

export type LearningGoal = {
  id: string
  text: string
  breadth?: 'broad' | 'focused' | 'specific'
  summary?: string
  stage: string
  path: PathCourse[]
}

export type Material = {
  kind: 'folder' | 'url' | 'library'
  ref: string
  label?: string
  status: 'linked' | 'reading' | 'read' | 'refused'
  note?: string
}

export type ChoiceOption = {id: string; label: string; hint?: string}
export type QuizQuestion = {id: string; prompt: string; topic?: string; options?: string[]}

type WidgetBase = {
  id: string
  title?: string
  response: Record<string, unknown> | null
  answered_at?: string
}

export type ChoiceWidget = WidgetBase & {
  kind: 'choice'
  options: ChoiceOption[]
  multiple?: boolean
  allow_other?: boolean
}
export type QuizWidget = WidgetBase & {kind: 'quiz'; questions: QuizQuestion[]}
export type AvailabilityWidget = WidgetBase & {kind: 'availability'}
export type MaterialWidget = WidgetBase & {kind: 'material'; note?: string}
export type ProposalWidget = WidgetBase & {kind: 'proposal'; courses: PathCourse[]; note?: string}

export type Widget =
  | ChoiceWidget
  | QuizWidget
  | AvailabilityWidget
  | MaterialWidget
  | ProposalWidget

/** A file or folder the learner dragged in, by its path on this Mac. Never copied. */
export type Attachment = {
  path: string
  name: string
  kind: 'file' | 'folder'
  /** QuickLook thumbnail (data URL) from the Mac app; drafts only */
  thumbnail?: string
  /** Why the agent sandbox would not share it */
  refused?: string
}

export type Message = {
  id: string
  role: 'learner' | 'dean' | 'professor' | 'system'
  text: string
  at: string
  kind?: 'compaction'
  widgets?: Widget[]
  answers?: string
  error?: boolean
  attachments?: Attachment[]
}

export type Projection = {
  finish_on: string | null
  total_hours: number
  effective_hours?: number
  pace: number
  drafted: number
  open_count: number
  pending_reason: string | null
}

export type Plan = {
  goals: LearningGoal[]
  knowledge: {summary?: string; strengths?: string[]; gaps?: string[]; evidence?: string} | null
  availability: {days: Partial<Record<DayKey, number>>; weekly_hours: number} | null
  materials: Material[]
  pace: number
  projection: Projection
}

export type FacultyCourse = {
  course_id: number | string
  code: string
  title: string
  department: string
  department_name: string
  bot: string
  state: 'idle' | 'queued' | 'working'
  syllabus_hours: number | null
  authored_through: string | null
  status_note: string | null
}

export type FacultyDepartment = {
  slug: string
  name: string
  courses: {
    course_id: number | string
    code: string
    title: string
    bot: string
    state: 'idle' | 'queued' | 'working'
  }[]
}

export type FacultyAssignment = {
  id: string
  bot: string
  bot_label: string
  requester?: string
  mode: 'consult' | 'work'
  status: 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'
  summary: string | null
  error: string | null
  reported: boolean
  created_at: string
  run_id?: string | null
  updated_at?: string
  finished_at: string | null
}

export type FacultyRoster = {
  departments: FacultyDepartment[]
  courses: FacultyCourse[]
  assignments: FacultyAssignment[]
}

export type Activity = {
  type: 'tool.started' | 'tool.completed' | 'message' | 'status'
  tool?: string
  label?: string
  text?: string
}

export type RunInfo = {
  id: string | null
  status: 'starting' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  kind?: 'learner' | 'report' | 'compaction'
  provider?: string
  model?: string
  started_at?: string
  finished_at?: string
}

export type ChatThread = {
  id: string
  title: string
  naming?: boolean
  /** A thread in which the Dean instructs or consults a course professor */
  kind?: 'dean'
  status?: FacultyAssignment['status']
}

export type OfficeHoursState = {
  thread_id?: string
  threads?: ChatThread[]
  /** Only the Dean writes in this thread; the learner reads it. */
  read_only?: boolean
  messages: Message[]
  /** Office hours only: the learning plan beside the chat */
  plan?: Plan
  faculty?: FacultyRoster
  compaction?: {count: number; at: string | null}
  run: RunInfo | null
  /** A usage limit cut the learner's last turn off; it carries on by itself once usage is back. */
  interrupted?: {provider: string; at: string} | null
  activity?: Activity[]
  updated_at: string | null
}

export type WidgetResponse = Record<string, unknown>
