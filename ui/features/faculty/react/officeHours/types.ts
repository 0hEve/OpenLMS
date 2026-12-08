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

// Mirrors OpenLms::OfficeHours (lib/open_lms/office_hours.rb). Everything the
// Dean writes (widgets, plan) comes from the agent through the openlms MCP tools.

export type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
export const DAY_KEYS: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

export type CourseStatus = 'placed' | 'review' | 'full'

export type PathCourse = {
  code: string
  title: string
  status: CourseStatus
  why?: string
  syllabus_hours?: number
  course_id?: number
}

type WidgetBase = {id: string; title?: string; answered_at?: string}

export type ChoiceWidget = WidgetBase & {
  kind: 'choice'
  options: {id: string; label: string; hint?: string}[]
  multiple: boolean
  allow_other: boolean
  response: {selected: string[]; other?: string} | null
}

export type RatingsWidget = WidgetBase & {
  kind: 'ratings'
  topics: {id: string; label: string; hint?: string}[]
  scale: string[]
  response: {ratings: Record<string, number>} | null
}

export type QuizQuestion = {id: string; prompt: string; topic?: string; options?: string[]}

export type QuizWidget = WidgetBase & {
  kind: 'quiz'
  questions: QuizQuestion[]
  response: {answers: Record<string, number | string>} | null
}

export type AvailabilityWidget = WidgetBase & {
  kind: 'availability'
  note?: string
  response: {days: Partial<Record<DayKey, number>>; weekly_hours: number} | null
}

export type MaterialWidget = WidgetBase & {
  kind: 'material'
  note?: string
  response: {kind: 'folder' | 'url'; ref: string} | {skip: true} | null
}

export type ProposalWidget = WidgetBase & {
  kind: 'proposal'
  courses: PathCourse[]
  note?: string
  response: {decision: 'approve' | 'change'; note?: string} | null
}

export type Widget =
  | ChoiceWidget
  | RatingsWidget
  | QuizWidget
  | AvailabilityWidget
  | MaterialWidget
  | ProposalWidget

export type Message = {
  id: string
  role: 'learner' | 'dean' | 'system'
  text: string
  at: string
  widgets?: Widget[]
  answers?: string
  error?: boolean
}

export type Material = {
  kind: 'folder' | 'url' | 'library'
  ref: string
  label?: string
  status: 'linked' | 'reading' | 'read' | 'refused'
  note?: string
}

export type Plan = {
  goal: {text: string; breadth?: 'broad' | 'focused' | 'specific'; summary?: string} | null
  knowledge: {summary?: string; strengths?: string[]; gaps?: string[]; evidence?: string} | null
  availability: {days: Partial<Record<DayKey, number>>; weekly_hours: number} | null
  materials: Material[]
  path: PathCourse[]
  projection: {finish_on: string; total_hours: number; basis?: string} | null
  stage: string
}

export type Activity = {
  type: 'tool.started' | 'tool.completed' | 'message' | 'sandbox.denied' | 'error'
  tool?: string
  text?: string
  error?: boolean
}

export type RunInfo = {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  provider?: string
  model?: string
  started_at?: string
  finished_at?: string
}

export type OfficeHoursState = {
  messages: Message[]
  plan: Plan
  run: RunInfo | null
  activity?: Activity[]
  updated_at: string | null
}

export type WidgetResponse = Record<string, unknown>
