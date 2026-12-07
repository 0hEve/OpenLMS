import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bc = require('../../public/openlms/better-canvas.js');

test('computeRingGeometry scales cleanly from 1 to 12 subjects without overlapping', () => {
  for (let count = 1; count <= 12; count += 1) {
    const geom = bc.computeRingGeometry(count);
    assert.equal(geom.rings.length, count);
    assert.ok(geom.strokeWidth >= 4, `strokeWidth too small for count=${count}`);
    for (let i = 1; i < geom.rings.length; i += 1) {
      assert.ok(
        geom.rings[i].radius > geom.rings[i - 1].radius,
        `rings must strictly expand outward (count=${count})`
      );
      const radialGap = geom.rings[i].radius - geom.rings[i - 1].radius - geom.strokeWidth;
      assert.ok(radialGap >= 1.5, `rings touch or overlap at count=${count}: gap=${radialGap}`);
    }
  }
});

test('buildWheelRings aggregates completed and open tasks per subject ordered by dashboard position', () => {
  const courses = [
    { id: '20', name: 'Biology', color: '#1a8b3f', position: 2, isDashboard: true },
    { id: '10', name: 'Algebra 2', color: '#8b3a8b', position: 0, isDashboard: true },
    { id: '30', name: 'US History', color: '#e03b24', position: 1, isDashboard: true },
  ];
  const items = [
    { course_id: '10', type: 'assignment', submitted: true },
    { course_id: '10', type: 'quiz', submitted: false, marked_complete: false },
    { course_id: '20', type: 'assignment', marked_complete: true },
    { course_id: '20', type: 'discussion_topic', graded: true },
    { course_id: '10', type: 'announcement', marked_complete: false }, // ignored in wheel
  ];

  const data = bc.buildWheelRings(items, courses, { showAllCourses: true });
  assert.equal(data.rings.length, 3);
  assert.deepEqual(
    data.rings.map((r) => r.name),
    ['Algebra 2', 'US History', 'Biology']
  );

  assert.equal(data.rings[0].done, 1);
  assert.equal(data.rings[0].total, 2);
  assert.equal(data.rings[0].open, 1);

  // US History has 0 items but included via showAllCourses
  assert.equal(data.rings[1].done, 0);
  assert.equal(data.rings[1].total, 0);
  assert.equal(data.rings[1].open, 0);

  assert.equal(data.rings[2].done, 2);
  assert.equal(data.rings[2].total, 2);
  assert.equal(data.rings[2].open, 0);

  assert.equal(data.done, 3);
  assert.equal(data.total, 4);
  assert.equal(data.open, 1);
  assert.equal(data.percent, 75);
});

test('computePeriodBounds handles week, 2weeks, and month with positive/negative deltas', () => {
  // Wednesday, Mar 4, 2026
  const ref = new Date(2026, 2, 4, 12, 0, 0);

  const w0 = bc.computePeriodBounds('week', 0, ref);
  assert.equal(w0.start.getDay(), 1); // Monday Mar 2
  assert.equal(w0.start.getDate(), 2);
  assert.equal(w0.end.getDate(), 8);

  const wNext = bc.computePeriodBounds('week', 1, ref);
  assert.equal(wNext.start.getDate(), 9);
  assert.equal(wNext.end.getDate(), 15);

  const bi = bc.computePeriodBounds('2weeks', 0, ref);
  assert.equal(bi.start.getDate(), 2);
  assert.equal(bi.end.getDate(), 15);

  const m0 = bc.computePeriodBounds('month', 0, ref);
  assert.equal(m0.start.getDate(), 1);
  assert.equal(m0.end.getDate(), 31);
});

test('groupTasksByDate classifies Overdue, Today, Tomorrow, and future dates', () => {
  const now = new Date(2026, 2, 4, 14, 0, 0); // Mar 4, 2026 2:00 PM
  const items = [
    { plannable_id: '1', due_at: new Date(2026, 2, 3, 23, 59).toISOString(), submitted: false },
    { plannable_id: '2', due_at: new Date(2026, 2, 4, 18, 0).toISOString(), submitted: false },
    { plannable_id: '3', due_at: new Date(2026, 2, 5, 10, 0).toISOString(), submitted: false },
    { plannable_id: '4', due_at: new Date(2026, 2, 8, 23, 59).toISOString(), submitted: false },
  ];

  const groups = bc.groupTasksByDate(items, now);
  assert.deepEqual(
    groups.map((g) => g.label),
    ['Overdue', 'Today', 'Tomorrow', 'Sun, Mar 8']
  );
  assert.equal(groups[0].isOverdue, true);
  assert.equal(groups[1].isOverdue, false);
});

test('computeGpa computes unweighted, weighted (Honors/AP), and cumulative GPA accurately', () => {
  const rows = [
    { score: 95, credits: 3, weight: 'regular' }, // A -> 4.0
    { score: 88, credits: 3, weight: 'honors' }, // B+ -> 3.3 (+0.5 = 3.8)
    { score: 91, credits: 4, weight: 'ap' }, // A- -> 3.7 (+1.0 = 4.7)
    { score: 70, credits: 3, weight: 'dnc' }, // excluded
  ];

  const res = bc.computeGpa(rows, bc.DEFAULT_GPA_BOUNDS, { credits: 10, gpa: 3.5 }, false);
  // Unweighted = (4.0*3 + 3.3*3 + 3.7*4) / 10 = (12 + 9.9 + 14.8) / 10 = 3.67
  assert.equal(res.unweighted, '3.67');
  // Weighted = (4.0*3 + 3.8*3 + 4.7*4) / 10 = (12 + 11.4 + 18.8) / 10 = 4.22
  assert.equal(res.weighted, '4.22');
  // Cumulative (unweighted) = (36.7 + 35.0) / 20 = 3.585 -> 3.59
  assert.equal(res.cumulative, '3.59');
  assert.deepEqual(res.letters, ['A', 'B+', 'A-', '--']);
});

test('isWithinSchedule handles both overnight and daytime dark-mode schedules', () => {
  const nightStart = { hour: '20', minute: '00' };
  const nightEnd = { hour: '07', minute: '30' };
  assert.equal(bc.isWithinSchedule(nightStart, nightEnd, new Date(2026, 2, 4, 22, 15)), true);
  assert.equal(bc.isWithinSchedule(nightStart, nightEnd, new Date(2026, 2, 4, 6, 45)), true);
  assert.equal(bc.isWithinSchedule(nightStart, nightEnd, new Date(2026, 2, 4, 14, 0)), false);

  const dayStart = { hour: '09', minute: '00' };
  const dayEnd = { hour: '17', minute: '00' };
  assert.equal(bc.isWithinSchedule(dayStart, dayEnd, new Date(2026, 2, 4, 12, 0)), true);
  assert.equal(bc.isWithinSchedule(dayStart, dayEnd, new Date(2026, 2, 4, 18, 0)), false);
});

test('color helpers and XSS escaping work reliably', () => {
  assert.equal(bc.rgbToHex('rgb(139, 58, 139)'), '#8b3a8b');
  const grad = bc.gradientForColor('#1b72b4');
  assert.ok(grad && grad.startsWith('linear-gradient(125deg, hsl('));
  assert.equal(
    bc.escapeHtml('<script>alert("x")</script>'),
    '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
  );
  assert.equal(bc.safeHref('https://example.com/a'), 'https://example.com/a');
  assert.equal(bc.safeHref('/courses/42'), '/courses/42');
  assert.equal(bc.safeHref('javascript:alert(1)', '/courses/1'), '/courses/1');
  assert.equal(bc.safeHref('//evil.example/phish'), '/');
});

test('deepMergeOptions preserves nested defaults when partial config is stored', () => {
  const merged = bc.deepMergeOptions(bc.DEFAULT_OPTIONS, {
    dark_mode: true,
    dark_preset: { links: '#ff00aa' },
  });
  assert.equal(merged.dark_mode, true);
  assert.equal(merged.dark_preset.links, '#ff00aa');
  assert.equal(merged.dark_preset['background-0'], bc.DEFAULT_OPTIONS.dark_preset['background-0']);
  assert.equal(merged.tasks_wheel, true);
});
