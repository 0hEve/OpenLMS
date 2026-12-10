---
name: course-home-design
description: Design a clean, minimal course home page (what is next, a calendar of links, units, resources) in HTML and CSS, check it with preview_page, and publish it with set_course_home; the same style works on any course page.
audience: course
---

# Course Home Page Design (Course Professor)

The home page is the first thing the learner sees when they open your course. It answers three questions at a glance: what do I do next, where is everything, and when is it. Make it calm, modern and minimal: plenty of white space, few words, every useful thing one click away. Design it once the syllabus is out, and update it when the schedule moves on.

## Content
Use these sections, in this order. Leave out any you have nothing real for.
1. **Intro:** one sentence on what the course is about, then your name. Canvas already shows the course name above the page, so do not repeat it as a title or banner.
2. **Up next:** the next one to three things to do. Put `<div data-openlms="up-next" data-count="3"></div>` and OpenLMS fills it with links to the learner's next unfinished items every time the page is read. It shows each item's title as it is, so give items short, clean titles first.
3. **Calendar:** a week grid, Monday to Sunday, one row per week, from this week to the end of the plan. Each day cell carries `data-date="YYYY-MM-DD"` and shows its date and the day's items as plain links (lessons, problem sets, quizzes). Planned items that do not exist yet are plain grey text. Days without study stay empty. An item that spans two days may be linked on both.
4. **Units:** one row per unit: number, title, link to its module. Units not built yet are grey text.
5. **Resources:** a short list of links: syllabus, notes, formula sheets, readings.
   Optionally, `<div data-openlms="progress"></div>` shows how many items the learner has finished, as text and a bar.
6. **Footer:** one line on how to reach you: the course's Professor tab (`/courses/<id>/professor`) opens a chat with you.

## Leave out
- Taglines, slogans, quotes and motivational lines.
- Badges, chips, pills, counters and stats ("14 study days", "7 units", "6 hours a day").
- Term names and date ranges in the header ("Winter intensive", "11–24 December").
- Small capitals labels above headings ("START HERE · FRIDAY…").
- Colored boxes for due items, exams or lesson types, and legends that explain colors.
- Gradients, dark banners, shadows, emoji and check marks.
- Diagram images: flowcharts, concept maps, prerequisite trees, Mermaid or Graphviz output. Show order and structure with HTML and CSS instead.
- Anything the syllabus already holds (grading weights, policies), and any repeat of the same item in two sections.
- Text you would not miss: if a heading and a link say the same thing, drop the heading.

## Style
- **Look:** white background, the page's default font, dark grey text, grey for secondary text, one accent color for links and today's date. Thin borders (`1px solid #e5e7eb`) or none. Radius of 8–12 px on anything boxed. Wide gaps between sections (32–40 px).
- **Type:** section headings small (about 1rem, weight 600), body at the default size, calendar text about 0.8rem. Sentence case everywhere.
- **Width:** the page sits in a column beside the course menu and the To Do list: about 440 px wide in a 1280 px window and 600 px in a 1440 px one. Design for 440 px: keep a 7-column calendar to very short link labels ("S1", "PS 1", "Quiz 1"), or lay out one row per week as a list. `@media` checks the window, not the column, so it cannot rescue a page that is too wide for 440 px.
- **Links:** take every URL from `course_links`, which lists each module, item, assignment, quiz, page and file with its relative URL. Never guess one. `set_course_home` reports any link that leads nowhere.

## Live state
The page is published once but read many times, so OpenLMS fills in what changes each time the learner opens it:
- Elements with `data-date="2026-12-11"` get the class `is-today`, `is-past` or `is-future`; `data-week="<first day>"` does the same for a whole week.
- Links to items the learner has finished (handed in, passed, viewed) get `is-done`.
- `data-openlms="up-next"` gets `<ul class="up-next">` with the next unfinished items (`data-count`, default 3), or `data-empty` text when nothing is left. `data-openlms="progress"` gets `.progress-text`, `.progress-bar` and `.progress-fill`.

Style those classes in your sheet: a colored date for today, a light background for past days, a faded link for finished items (not the same grey as planned items, or finished work looks unbuilt). Never write today's date or "done" into the page yourself.

## Build it
1. Get the URLs with `course_links`.
2. Write the markup and a normal style sheet. Classes, element selectors, `:hover` and `@media` work; every rule is scoped to the page, so it never restyles the rest of OpenLMS. Do not use `<script>`, inline `<svg>`, forms or `on...=` handlers. Maths is LaTeX, `\( ... \)`.
3. Show order, steps and prerequisites with the markup itself: an ordered list, a table, or a row of linked steps styled with CSS. Do not use diagram images.
4. Publish with `set_course_home` (`html` and `css`). Fix anything it reports as dropped or broken, and publish again.
5. Look at it with `preview_page` at 1280 and 1440 wide. Fix what looks cramped, crowded or wordy.

A starting point to adapt (your accent color, your content):

```css
body { line-height: 1.5; color: #1f2328; }
p.intro { margin: 0 0 4px; }
p.by { margin: 0 0 40px; color: #6b7280; }
h2 { font-size: 1rem; font-weight: 600; margin: 40px 0 12px; }
a { color: #2563eb; text-decoration: none; }
a:hover { text-decoration: underline; }
ul.plain { list-style: none; padding: 0; margin: 0; }
ul.plain li, ul.up-next li { padding: 10px 0; border-top: 1px solid #e5e7eb; }
ul.up-next { list-style: none; padding: 0; margin: 0; }
.cal { display: grid; grid-template-columns: repeat(7, 1fr); border-top: 1px solid #e5e7eb; border-left: 1px solid #e5e7eb; font-size: .8rem; }
.cal > div { min-height: 64px; padding: 6px; border-right: 1px solid #e5e7eb; border-bottom: 1px solid #e5e7eb; }
.cal .head { min-height: 0; color: #6b7280; }
.cal .date { color: #9ca3af; }
.cal .is-today .date { color: #2563eb; font-weight: 600; }
.cal .is-past { background: #fafafa; }
.cal a, .cal .planned { display: block; margin-top: 2px; }
.cal a.is-done { opacity: .5; }
.planned { color: #9ca3af; }
footer { margin-top: 40px; color: #6b7280; font-size: .9rem; }
```

```html
<p class="intro">One sentence on what this course is about.</p>
<p class="by">Your name</p>
<h2>Up next</h2>
<div data-openlms="up-next" data-count="3"></div>
<h2>Calendar</h2>
<div class="cal">
  <div class="head">Mon</div> … <div class="head">Sun</div>
  <div data-date="2026-12-10"><span class="date">10</span></div>
  <div data-date="2026-12-11"><span class="date">11</span><a href="/courses/<id>/modules/items/<id>">S1 …</a><a href="/courses/<id>/assignments/<id>">PS 1</a></div>
  <div data-date="2026-12-15"><span class="date">15</span><span class="planned">S5 …</span></div>
</div>
<footer>Questions? <a href="/courses/<id>/professor">Ask me</a>.</footer>
```

## Other pages
Lesson pages, unit overviews and the syllabus can use the same look: `create_page` and `update_page` take the same `css` (scoped to that page) and get the same live state. Keep one course style sheet in `artifacts/course.css` and pass it to every page, so the whole course reads as one site.

## Keep it current
- Today's date, finished items, up next and progress update by themselves. Publish again only when the plan changes: new items, new dates, a new unit.
- Keep the source in `artifacts/home.html` and `artifacts/course.css`, so each update edits the last version.
