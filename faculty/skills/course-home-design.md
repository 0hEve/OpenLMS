---
name: course-home-design
description: Design the course home page like a real professor's class page, with a header, how to reach you, this week, a calendar, units and resources, and publish it with set_course_home.
audience: course
---

# Course Home Page Design (Course Professor)

The home page is the front door of your course: the first thing the learner sees every time they open it. Good professors make it a small website for the class, not a list of links. Design it once the syllabus is out, and update it whenever the schedule moves on.

## What a good class page holds
Pick what suits your course; you do not need all of it.
- **A header:** the course name and a line that says what it is about, in a colored banner.
- **You:** a professor card with your name, a line about how you teach, and how to reach you. In OpenLMS the learner reaches you by commenting on a submission or leaving a note on a document; the Dean holds office hours.
- **Start here / this week:** the two or three things to do next, linked.
- **Calendar:** a week grid (one column per day, one row per week) with each session's topic and what is due, every item linked. Highlight today or the current week, and grey out days off. Planned sessions you have not built yet may appear as plain grey text without a link; never link to something that does not exist.
- **Units:** one card per unit with its title, one line on what it answers, and a link to its module.
- **Important dates:** quizzes, exams and big deadlines in a short table.
- **Resources:** notes, formula sheets, reference tables, the syllabus, readings, all as links.
- **Progress:** what the learner has finished and what is ahead, if you know it.

## How to build it
Canvas keeps only HTML with inline styles. Every style goes in `style="..."` on the element; there are no classes to define and no stylesheet.
- **Width:** the page sits in a column about 600–640 px wide on a laptop, beside the course menu and the To Do list. Design for that width. A 7-day grid leaves about 80 px a day: keep each cell to the date, a short label and links, use smaller text (0.75–0.85em) inside it, and put details in a list below the grid. Cards fit two to a row.
- **Layout:** `display:grid; grid-template-columns:repeat(7,1fr); gap:6px` for a calendar, `repeat(auto-fit,minmax(220px,1fr))` for cards, `display:flex; flex-wrap:wrap; gap:12px` for rows of buttons. Tables are fine for dates.
- **Look:** choose a palette of 2–3 colors that fits the subject and use it consistently: one for the banner and headings, a light tint for cards, an accent for what is due. Set `color` wherever you set `background-color`, so text stays readable in light and dark mode. Use `border-radius`, `padding` and `border:1px solid` for cards. Keep body text at the page's default size; make headings and the banner larger, and only dense grids smaller.
- **Dropped CSS:** Canvas silently drops `font-weight`, `box-shadow`, `opacity`, `letter-spacing` and `text-transform`. Use `<strong>` for bold, type capitals yourself, and use borders instead of shadows. `set_course_home` lists anything Canvas dropped (`dropped_by_canvas`); fix it and publish again.
- **Links:** link every session, assignment, quiz, module and file with its relative course URL (`/courses/<id>/modules`, `/courses/<id>/assignments/<id>`, `/courses/<id>/quizzes/<id>`, `/courses/<id>/pages/<url>`, `/courses/<id>/files/<id>`). Take the ids from the LMS tools; never guess one.
- **Pictures:** draw diagrams and banner art as PNG or SVG files (TikZ, matplotlib), upload them with `upload_file`, and show them with `<img src="/courses/<id>/files/<file id>/preview" alt="..." style="max-width:100%">`. Inline `<svg>` is stripped.
- **Tabs:** for a page with several sections (Support, Calendar, Units, Resources), Canvas still turns this markup into tabs (an old Canvas feature that logs a warning in the browser console, but works):
  ```html
  <div class="enhanceable_content tabs">
    <ul><li><a href="#tab-week">This week</a></li><li><a href="#tab-calendar">Calendar</a></li></ul>
    <div id="tab-week">...</div>
    <div id="tab-calendar">...</div>
  </div>
  ```
  For a short page, `<details><summary>...</summary>...</details>` sections are simpler.
- **Maths:** write it as LaTeX, `\( ... \)` inline.
- **Not allowed:** `<style>`, `<link>`, `<script>`, inline `<svg>`, `<canvas>`, forms, buttons and `on...=` handlers. `set_course_home` refuses them. Make a "button" out of a styled link.

## Your page, your voice
- Write it as yourself, to this one learner: warm and plain. It is your class, so it should look like yours, not like a template.
- Name nothing after a source (another school's course code, term or professors) unless the learner asked for that.
- No placeholders, lorem ipsum or "coming soon" for things you have not built: leave them off the page until they exist.

## Keep it current
- Dates and "this week" go stale. When you finish a build task that changes the schedule, or the learner moves ahead or falls behind, call `set_course_home` again with the updated page.
- Keep the page source in `artifacts/home.html`, so each update edits the last version instead of starting over.
