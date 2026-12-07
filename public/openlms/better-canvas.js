/* ==========================================================================
 * OpenLMS Better Canvas + Tasks Wheel
 * Clean-room native enhancement suite for OpenLMS (Canvas LMS).
 *
 * Features:
 *   - Concentric Tasks Wheel & Assignment Tracker (sidebar on Dashboard & Courses)
 *   - Customizable Dark Mode (8 presets, color pickers, system sync, schedule, fixer)
 *   - Dashboard Card Assignments Due, Grade Badges, Gradient Cards & Card Customizer
 *   - Interactive GPA Calculator (Unweighted / Weighted / Cumulative + custom scale)
 *   - Dashboard Notes, Custom Fonts, Card Color Palettes, Hover Previews,
 *     Color-Coded Tab Favicons, Due-Soon Reminders, Custom CSS & Import/Export.
 * ========================================================================== */
(function (rootScope) {
  'use strict';

  var STORAGE_KEY = 'openlms_better_canvas_v1';
  var CUSTOM_DATA_URL = '/api/v1/users/self/custom_data/better_canvas?ns=openlms';

  // --------------------------------------------------------------------------
  // 1. Defaults, Theme Presets, Palettes & Fonts
  // --------------------------------------------------------------------------
  var DARK_PRESETS = {
    charcoal: {
      name: 'Charcoal',
      colors: {
        'background-0': '#161618',
        'background-1': '#1e1f22',
        'background-2': '#2a2c31',
        borders: '#383b42',
        'text-0': '#f4f5f7',
        'text-1': '#d8dce3',
        'text-2': '#9aa1ad',
        links: '#56caf0',
        sidebar: '#141518',
        'sidebar-text': '#f4f5f7',
      },
    },
    oled: {
      name: 'Midnight OLED',
      colors: {
        'background-0': '#000000',
        'background-1': '#111214',
        'background-2': '#1c1e22',
        borders: '#2b2e35',
        'text-0': '#ffffff',
        'text-1': '#dcdde0',
        'text-2': '#9196a1',
        links: '#60a5fa',
        sidebar: '#08080a',
        'sidebar-text': '#ffffff',
      },
    },
    nord: {
      name: 'Nord',
      colors: {
        'background-0': '#2e3440',
        'background-1': '#3b4252',
        'background-2': '#434c5e',
        borders: '#4c566a',
        'text-0': '#eceff4',
        'text-1': '#e5e9f0',
        'text-2': '#aeb7c7',
        links: '#88c0d0',
        sidebar: '#242933',
        'sidebar-text': '#eceff4',
      },
    },
    catppuccin: {
      name: 'Catppuccin Mocha',
      colors: {
        'background-0': '#1e1e2e',
        'background-1': '#26263a',
        'background-2': '#313244',
        borders: '#45475a',
        'text-0': '#cdd6f4',
        'text-1': '#bac2de',
        'text-2': '#9399b2',
        links: '#89b4fa',
        sidebar: '#181825',
        'sidebar-text': '#cdd6f4',
      },
    },
    dracula: {
      name: 'Dracula',
      colors: {
        'background-0': '#21222c',
        'background-1': '#282a36',
        'background-2': '#343746',
        borders: '#44475a',
        'text-0': '#f8f8f2',
        'text-1': '#e2e2dc',
        'text-2': '#9ea4c4',
        links: '#8be9fd',
        sidebar: '#191a21',
        'sidebar-text': '#f8f8f2',
      },
    },
    ocean: {
      name: 'Deep Ocean',
      colors: {
        'background-0': '#0f172a',
        'background-1': '#1e293b',
        'background-2': '#293548',
        borders: '#334155',
        'text-0': '#f1f5f9',
        'text-1': '#cbd5e1',
        'text-2': '#94a3b8',
        links: '#38bdf8',
        sidebar: '#0b1120',
        'sidebar-text': '#f1f5f9',
      },
    },
    forest: {
      name: 'Forest',
      colors: {
        'background-0': '#141c18',
        'background-1': '#1c2721',
        'background-2': '#25352c',
        borders: '#33473c',
        'text-0': '#edf4ef',
        'text-1': '#cfe0d4',
        'text-2': '#93ad9c',
        links: '#6ee7b7',
        sidebar: '#0f1612',
        'sidebar-text': '#edf4ef',
      },
    },
    rosepine: {
      name: 'Rose Pine',
      colors: {
        'background-0': '#191724',
        'background-1': '#1f1d2e',
        'background-2': '#26233a',
        borders: '#403d52',
        'text-0': '#e0def4',
        'text-1': '#c4c0dc',
        'text-2': '#908caa',
        links: '#ebbcba',
        sidebar: '#14121d',
        'sidebar-text': '#e0def4',
      },
    },
  };

  var CARD_PALETTES = [
    { name: 'Canvas Classic', colors: ['#8b3a8b', '#1b72b4', '#e03b24', '#1a8b3f', '#d97706', '#0e7490'] },
    { name: 'Pastel Dream', colors: ['#9381ff', '#ff8fab', '#72efdd', '#ffd166', '#8ecae6', '#b8c0ff'] },
    { name: 'Ocean Breeze', colors: ['#0284c7', '#0891b2', '#0d9488', '#2563eb', '#4f46e5', '#0369a1'] },
    { name: 'Sunset Warm', colors: ['#e11d48', '#ea580c', '#d97706', '#c026d3', '#dc2626', '#f59e0b'] },
    { name: 'Vibrant Neon', colors: ['#ec4899', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ef4444'] },
    { name: 'Earth & Sage', colors: ['#4d7c0f', '#0f766e', '#a16207', '#9a3412', '#3f6212', '#57534e'] },
    { name: 'Berry Rose', colors: ['#9d174d', '#be185d', '#a21caf', '#7e22ce', '#c026d3', '#db2777'] },
    { name: 'Monochrome', colors: ['#334155', '#475569', '#64748b', '#1e293b', '#3f3f46', '#52525b'] },
  ];

  var FONT_PRESETS = [
    { id: 'default', name: 'Canvas Default (Lato)', family: '', link: '' },
    { id: 'inter', name: 'Inter', family: "'Inter', -apple-system, sans-serif", link: 'Inter:wght@400;600;700' },
    { id: 'jakarta', name: 'Plus Jakarta Sans', family: "'Plus Jakarta Sans', -apple-system, sans-serif", link: 'Plus+Jakarta+Sans:wght@400;600;700' },
    { id: 'rubik', name: 'Rubik', family: "'Rubik', sans-serif", link: 'Rubik:wght@400;600;700' },
    { id: 'nunito', name: 'Nunito', family: "'Nunito', sans-serif", link: 'Nunito:wght@400;600;700' },
    { id: 'jetbrains', name: 'JetBrains Mono', family: "'JetBrains Mono', ui-monospace, monospace", link: 'JetBrains+Mono:wght@400;600;700' },
    { id: 'playfair', name: 'Playfair Display', family: "'Playfair Display', Georgia, serif", link: 'Playfair+Display:wght@400;600;700' },
    { id: 'merriweather', name: 'Merriweather', family: "'Merriweather', Georgia, serif", link: 'Merriweather:wght@400;700' },
  ];

  var DEFAULT_GPA_BOUNDS = {
    'A+': { cutoff: 97, gpa: 4.3 },
    A: { cutoff: 93, gpa: 4.0 },
    'A-': { cutoff: 90, gpa: 3.7 },
    'B+': { cutoff: 87, gpa: 3.3 },
    B: { cutoff: 83, gpa: 3.0 },
    'B-': { cutoff: 80, gpa: 2.7 },
    'C+': { cutoff: 77, gpa: 2.3 },
    C: { cutoff: 73, gpa: 2.0 },
    'C-': { cutoff: 70, gpa: 1.7 },
    'D+': { cutoff: 67, gpa: 1.3 },
    D: { cutoff: 63, gpa: 1.0 },
    'D-': { cutoff: 60, gpa: 0.7 },
    F: { cutoff: 0, gpa: 0.0 },
  };

  var DEFAULT_OPTIONS = {
    // Dark mode
    dark_mode: false,
    device_dark: true,
    auto_dark: false,
    auto_dark_start: { hour: '20', minute: '00' },
    auto_dark_end: { hour: '08', minute: '00' },
    dark_preset: Object.assign({}, DARK_PRESETS.charcoal.colors),
    dark_mode_fix: [],

    // Tasks Wheel & Assignment Tracker
    tasks_wheel: true,
    show_rings: true,
    show_all_courses_in_wheel: true,
    show_overdue_in_wheel: true,
    show_date_headings: true,
    show_confetti: true,
    wheel_period: 'week', // 'week' | '2weeks' | 'month'
    wheel_list_limit: 5,
    todo_hr24: false,
    hover_preview: true,

    // Dashboard course card features
    assignments_due: true,
    num_assignments: 4,
    relative_dues: false,
    assignment_date_format: false, // false = MM/DD, true = DD/MM
    card_overdues: true,
    hide_completed_cards: false,
    dashboard_grades: true,
    grade_hover: false,

    // GPA calculator
    gpa_calc: false,
    gpa_calc_weighted: true,
    gpa_calc_cumulative: false,
    gpa_calc_prepend: false,
    gpa_calc_bounds: DEFAULT_GPA_BOUNDS,
    cumulative_gpa: { credits: 0, gpa: 3.5 },

    // Notes & Reminders
    dashboard_notes: false,
    dashboard_notes_text: '',
    remind: true,
    dismissed_reminders: {},

    // Aesthetic & layout tweaks
    condensed_cards: false,
    gradient_cards: false,
    disable_color_overlay: false,
    remlogo: false,
    hide_feedback: false,
    full_width: false,
    tab_icons: true,
    custom_font: { id: 'default', family: '', link: '' },
    custom_styles: '',

    // Per-course custom card settings & local assignment cross-offs
    custom_cards: {}, // { [courseId]: { name, code, img, hidden, weight, credits, customGrade } }
    previous_colors: null,
    crossed_off: {}, // { [plannableId]: true }
  };

  // --------------------------------------------------------------------------
  // 2. Pure Logic Helpers (also exported for Node unit tests)
  // --------------------------------------------------------------------------
  function deepMergeOptions(defaults, stored) {
    var out = Object.assign({}, defaults, stored || {});
    out.dark_preset = Object.assign({}, defaults.dark_preset, (stored && stored.dark_preset) || {});
    out.gpa_calc_bounds = Object.assign({}, defaults.gpa_calc_bounds, (stored && stored.gpa_calc_bounds) || {});
    out.cumulative_gpa = Object.assign({}, defaults.cumulative_gpa, (stored && stored.cumulative_gpa) || {});
    out.auto_dark_start = Object.assign({}, defaults.auto_dark_start, (stored && stored.auto_dark_start) || {});
    out.auto_dark_end = Object.assign({}, defaults.auto_dark_end, (stored && stored.auto_dark_end) || {});
    out.custom_font = Object.assign({}, defaults.custom_font, (stored && stored.custom_font) || {});
    out.custom_cards = Object.assign({}, (stored && stored.custom_cards) || {});
    out.crossed_off = Object.assign({}, (stored && stored.crossed_off) || {});
    out.dismissed_reminders = Object.assign({}, (stored && stored.dismissed_reminders) || {});
    out.dark_mode_fix = Array.isArray(stored && stored.dark_mode_fix) ? stored.dark_mode_fix.slice() : [];
    return out;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHref(url, fallback) {
    var trimmed = String(url == null ? '' : url).trim();
    if (/^https?:\/\//i.test(trimmed) || /^\/(?!\/)/.test(trimmed)) {
      return trimmed;
    }
    return fallback || '/';
  }

  function rgbToHex(rgb) {
    if (!rgb) return '';
    if (rgb[0] === '#') return rgb.toLowerCase();
    var m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(rgb);
    if (!m) return '';
    return (
      '#' +
      [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)]
        .map(function (v) {
          return Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
        })
        .join('')
    );
  }

  function hexToRgb(hex) {
    var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return null;
    return { r: parseInt(m[1], 16), g: parseInt(m[2], 16), b: parseInt(m[3], 16) };
  }

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var h = 0;
    var s = 0;
    var l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
  }

  function gradientForColor(color) {
    var hex = rgbToHex(color);
    var rgb = hexToRgb(hex);
    if (!rgb) return null;
    var hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    var h = hsl[0];
    var s = hsl[1];
    var l = hsl[2];
    var h2 = (h + 42) % 360;
    var l2 = Math.max(20, Math.min(72, l - 6));
    return 'linear-gradient(125deg, hsl(' + h + 'deg, ' + s + '%, ' + l + '%) 0%, hsl(' + h2 + 'deg, ' + s + '%, ' + l2 + '%) 100%)';
  }

  function isWithinSchedule(start, end, now) {
    if (!start || !end) return false;
    var d = now || new Date();
    var mins = d.getHours() * 60 + d.getMinutes();
    var s = parseInt(start.hour, 10) * 60 + parseInt(start.minute, 10);
    var e = parseInt(end.hour, 10) * 60 + parseInt(end.minute, 10);
    if (isNaN(s) || isNaN(e)) return false;
    if (s <= e) return mins >= s && mins <= e;
    return mins >= s || mins <= e;
  }

  var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function computePeriodBounds(period, delta, nowDate) {
    var now = nowDate ? new Date(nowDate.getTime()) : new Date();
    var offset = delta || 0;
    var start;
    var end;

    if (period === 'month') {
      start = new Date(now.getFullYear(), now.getMonth() + offset, 1, 0, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth() + offset + 1, 0, 23, 59, 59, 999);
    } else {
      var days = period === '2weeks' ? 14 : 7;
      // Start week on Monday (or Sunday -> Monday aligned cleanly)
      var dayOfWeek = now.getDay(); // 0=Sun..6=Sat
      var diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMonday + offset * days, 0, 0, 0, 0);
      end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days - 1, 23, 59, 59, 999);
    }

    var label =
      MONTHS_SHORT[start.getMonth()] +
      ' ' +
      start.getDate() +
      ' – ' +
      MONTHS_SHORT[end.getMonth()] +
      ' ' +
      end.getDate();

    return { start: start, end: end, label: label };
  }

  function computeSpaceBetween(barCount) {
    if (barCount <= 1) return 26;
    if (barCount === 2) return 12;
    if (barCount === 3) return 9;
    if (barCount === 4) return 7;
    if (barCount === 5) return 5.5;
    if (barCount <= 8) return 4.5;
    if (barCount <= 11) return 3;
    return 2;
  }

  function computeRingGeometry(barCount) {
    var count = Math.max(1, barCount);
    var center = 140;
    var cutout = 52;
    var maxRadius = 132;
    var gap = computeSpaceBetween(count);
    var strokeWidth = count === 1 ? 26 : Math.max(4, (maxRadius - cutout - count * gap) / count);
    var step = count === 1 ? 0 : strokeWidth + gap;
    var rings = [];
    for (var i = 0; i < count; i++) {
      var radius = count === 1 ? cutout + 34 : cutout + strokeWidth / 2 + i * step;
      rings.push({
        index: i,
        radius: radius,
        strokeWidth: strokeWidth,
        circumference: 2 * Math.PI * radius,
      });
    }
    return {
      center: center,
      size: count < 7 ? 216 : 254,
      strokeWidth: strokeWidth,
      rings: rings,
    };
  }

  function isItemCompleted(item) {
    if (!item) return false;
    if (item.marked_complete || item.dismissed) return true;
    if (item.submitted) return true;
    if (item.graded) return true;
    return false;
  }

  function buildWheelRings(items, courses, opts) {
    var options = opts || {};
    var courseMap = {};
    (courses || []).forEach(function (c) {
      courseMap[String(c.id)] = c;
    });

    var statsByCourse = {};
    (items || []).forEach(function (item) {
      if (item.type === 'announcement') return;
      var cid = String(item.course_id || '0');
      if (!statsByCourse[cid]) {
        var course = courseMap[cid];
        statsByCourse[cid] = {
          id: cid,
          name: (course && course.name) || item.context_name || 'Personal',
          color: (course && course.color) || '#56caf0',
          position: course && typeof course.position === 'number' ? course.position : 999,
          done: 0,
          total: 0,
          open: 0,
        };
      }
      var done = isItemCompleted(item);
      statsByCourse[cid].total += 1;
      if (done) statsByCourse[cid].done += 1;
      else statsByCourse[cid].open += 1;
    });

    if (options.showAllCourses) {
      (courses || []).forEach(function (c) {
        var cid = String(c.id);
        if (!c.isDashboard) return;
        if (!statsByCourse[cid]) {
          statsByCourse[cid] = {
            id: cid,
            name: c.name,
            color: c.color || '#56caf0',
            position: typeof c.position === 'number' ? c.position : 999,
            done: 0,
            total: 0,
            open: 0,
          };
        }
      });
    }

    var rings = Object.keys(statsByCourse)
      .map(function (k) {
        return statsByCourse[k];
      })
      .sort(function (a, b) {
        if (a.position !== b.position) return a.position - b.position;
        return a.name.localeCompare(b.name);
      });

    var totalDone = 0;
    var totalAll = 0;
    rings.forEach(function (r) {
      totalDone += r.done;
      totalAll += r.total;
    });

    return {
      rings: rings,
      done: totalDone,
      total: totalAll,
      open: totalAll - totalDone,
      percent: totalAll === 0 ? 100 : Math.round((100 * totalDone) / totalAll),
    };
  }

  function groupTasksByDate(items, nowDate) {
    var now = nowDate ? new Date(nowDate.getTime()) : new Date();
    var todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var tomorrowStart = todayStart + 86400000;
    var dayAfterStart = tomorrowStart + 86400000;

    var groups = [];
    var byKey = {};

    (items || []).forEach(function (item) {
      var d = new Date(item.due_at);
      var ts = d.getTime();
      var key;
      var label;
      var isOverdue = false;

      if (isNaN(ts)) {
        key = 'undated';
        label = 'No Due Date';
      } else if (ts < now.getTime() && !isItemCompleted(item)) {
        key = 'overdue';
        label = 'Overdue';
        isOverdue = true;
      } else if (ts >= todayStart && ts < tomorrowStart) {
        key = 'today';
        label = 'Today';
      } else if (ts >= tomorrowStart && ts < dayAfterStart) {
        key = 'tomorrow';
        label = 'Tomorrow';
      } else {
        key = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
        label = DAYS_SHORT[d.getDay()] + ', ' + MONTHS_SHORT[d.getMonth()] + ' ' + d.getDate();
      }

      if (!byKey[key]) {
        byKey[key] = { key: key, label: label, isOverdue: isOverdue, items: [] };
        groups.push(byKey[key]);
      }
      byKey[key].items.push(item);
    });

    return groups;
  }

  function formatRelativeTime(date, nowDate, short) {
    var now = nowDate ? nowDate.getTime() : Date.now();
    var diffMs = date.getTime() - now;
    var absMin = Math.abs(diffMs) / 60000;
    var val = absMin;
    var unit = short ? 'm' : 'min';

    if (absMin >= 60) {
      val = absMin / 60;
      unit = short ? 'h' : 'hour';
      if (val >= 24) {
        val = val / 24;
        unit = short ? 'd' : 'day';
        if (val >= 7) {
          val = val / 7;
          unit = short ? 'w' : 'week';
        }
      }
    }
    var rounded = Math.max(1, Math.round(val));
    var text = rounded + (short ? '' : ' ') + unit + (!short && rounded !== 1 ? 's' : '');
    return {
      text: diffMs >= 0 ? 'in ' + text : text + ' ago',
      diffMs: diffMs,
    };
  }

  function formatDueTime(date, hr24) {
    if (isNaN(date.getTime())) return '';
    var dStr = MONTHS_SHORT[date.getMonth()] + ' ' + date.getDate();
    var h = date.getHours();
    var m = String(date.getMinutes()).padStart(2, '0');
    if (hr24) {
      return dStr + ' at ' + String(h).padStart(2, '0') + ':' + m;
    }
    var ampm = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12 || 12;
    return dStr + ' at ' + h12 + ':' + m + ' ' + ampm;
  }

  function letterForScore(score, bounds) {
    var b = bounds || DEFAULT_GPA_BOUNDS;
    var order = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F'];
    for (var i = 0; i < order.length; i++) {
      var k = order[i];
      if (b[k] && score >= b[k].cutoff) {
        return { letter: k, gpa: b[k].gpa };
      }
    }
    return { letter: 'F', gpa: 0 };
  }

  function computeGpa(rows, bounds, cumulative, useWeighted) {
    var qp = 0;
    var wqp = 0;
    var credits = 0;
    var letters = [];

    (rows || []).forEach(function (row) {
      var score = parseFloat(row.score);
      var cr = parseFloat(row.credits);
      if (row.weight === 'dnc' || isNaN(score) || isNaN(cr) || cr <= 0) {
        letters.push('--');
        return;
      }
      var res = letterForScore(score, bounds);
      letters.push(res.letter);
      var bonus = row.weight === 'ap' ? 1.0 : row.weight === 'honors' ? 0.5 : 0;
      qp += res.gpa * cr;
      wqp += (res.gpa + bonus) * cr;
      credits += cr;
    });

    var unweighted = credits > 0 ? qp / credits : null;
    var weighted = credits > 0 ? wqp / credits : null;

    var cumVal = null;
    var prevCr = parseFloat(cumulative && cumulative.credits);
    var prevGpa = parseFloat(cumulative && cumulative.gpa);
    if (!isNaN(prevCr) && prevCr > 0 && !isNaN(prevGpa)) {
      var basePoints = useWeighted ? wqp : qp;
      cumVal = (basePoints + prevGpa * prevCr) / (credits + prevCr);
    } else if (credits > 0) {
      cumVal = useWeighted ? weighted : unweighted;
    }

    function fmtGpa(v) {
      if (v === null) return '--';
      return (Math.round((v + Number.EPSILON) * 100) / 100).toFixed(2);
    }

    return {
      unweighted: fmtGpa(unweighted),
      weighted: fmtGpa(weighted),
      cumulative: fmtGpa(cumVal),
      letters: letters,
    };
  }

  // Export pure helpers if loaded under Node for testing
  var coreExports = {
    DARK_PRESETS: DARK_PRESETS,
    CARD_PALETTES: CARD_PALETTES,
    FONT_PRESETS: FONT_PRESETS,
    DEFAULT_OPTIONS: DEFAULT_OPTIONS,
    DEFAULT_GPA_BOUNDS: DEFAULT_GPA_BOUNDS,
    deepMergeOptions: deepMergeOptions,
    escapeHtml: escapeHtml,
    safeHref: safeHref,
    rgbToHex: rgbToHex,
    hexToRgb: hexToRgb,
    rgbToHsl: rgbToHsl,
    gradientForColor: gradientForColor,
    isWithinSchedule: isWithinSchedule,
    computePeriodBounds: computePeriodBounds,
    computeRingGeometry: computeRingGeometry,
    isItemCompleted: isItemCompleted,
    buildWheelRings: buildWheelRings,
    groupTasksByDate: groupTasksByDate,
    formatRelativeTime: formatRelativeTime,
    formatDueTime: formatDueTime,
    letterForScore: letterForScore,
    computeGpa: computeGpa,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = coreExports;
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  // --------------------------------------------------------------------------
  // 3. Runtime State, Persistent Storage & Canvas API Client
  // --------------------------------------------------------------------------
  var state = {
    options: loadLocalOptions(),
    courses: [],
    courseById: {},
    dashboardCourseIds: new Set(),
    plannerItems: [],
    announcements: [],
    missingItems: [],
    previewCache: {},
    listeners: [],
    // Tasks wheel state
    wheelDelta: 0,
    wheelTab: 'Unfinished', // 'Unfinished' | 'Completed' | 'Announcements'
    wheelCourseId: '', // '' = All Courses
    wheelHoveredRingId: null,
    wheelViewMore: false,
    wheelDropdownOpen: false,
    wheelCreateOpen: false,
    wheelLoading: true,
    // Settings drawer state
    drawerOpen: false,
    drawerTab: 'general',
    gpaEditorOpen: false,
  };

  function loadLocalOptions() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      return deepMergeOptions(DEFAULT_OPTIONS, raw ? JSON.parse(raw) : {});
    } catch (e) {
      return deepMergeOptions(DEFAULT_OPTIONS, {});
    }
  }

  var syncTimer = null;
  function saveOptions(patch, skipServerSync) {
    state.options = deepMergeOptions(state.options, patch);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.options));
    } catch (e) {
      // Ignore quota errors
    }
    notifyOptionsChanged(patch);
    if (!skipServerSync) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(pushOptionsToCanvas, 900);
    }
  }

  function onOptionsChanged(fn) {
    state.listeners.push(fn);
  }

  function notifyOptionsChanged(patch) {
    state.listeners.forEach(function (fn) {
      try {
        fn(patch, state.options);
      } catch (err) {
        console.warn('[OpenLMS Better Canvas]', err);
      }
    });
  }

  function getCsrfToken() {
    var m = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function apiRequest(url, opts) {
    var method = (opts && opts.method) || 'GET';
    var headers = {
      Accept: 'application/json',
    };
    if (opts && opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = getCsrfToken();
    }
    var res = await fetch(url, {
      method: method,
      credentials: 'same-origin',
      headers: headers,
      body: opts && opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if (!res.ok) {
      throw new Error('HTTP ' + res.status + ' for ' + url);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  function parseNextLink(linkHeader) {
    if (!linkHeader) return null;
    var m = /<([^>]+)>;\s*rel="next"/.exec(linkHeader);
    return m ? m[1] : null;
  }

  async function apiPaginated(url, maxPages) {
    var results = [];
    var nextUrl = url;
    var pages = 0;
    var limit = maxPages || 5;
    while (nextUrl && pages < limit) {
      pages += 1;
      var res = await fetch(nextUrl, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) break;
      var data = await res.json();
      if (Array.isArray(data)) {
        results = results.concat(data);
      }
      var next = parseNextLink(res.headers.get('Link'));
      nextUrl = next && next !== nextUrl ? next : null;
    }
    return results;
  }

  async function pullOptionsFromCanvas() {
    if (!window.ENV || !window.ENV.current_user_id) return;
    try {
      var res = await fetch(CUSTOM_DATA_URL, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return;
      var payload = await res.json();
      if (payload && payload.data && typeof payload.data === 'object') {
        // Only pull server settings if localStorage wasn't populated yet
        if (!window.localStorage.getItem(STORAGE_KEY)) {
          saveOptions(payload.data, true);
        }
      }
    } catch (e) {
      // Optional sync; ignore silently
    }
  }

  async function pushOptionsToCanvas() {
    if (!window.ENV || !window.ENV.current_user_id) return;
    try {
      await apiRequest(CUSTOM_DATA_URL, {
        method: 'PUT',
        body: { ns: 'openlms', data: state.options },
      });
    } catch (e) {
      // Optional sync; ignore silently
    }
  }

  // --------------------------------------------------------------------------
  // 4. SVG Icons
  // --------------------------------------------------------------------------
  var ICONS = {
    sparkle:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v4M21 5h-4M5 17v4M7 19H3"/></svg>',
    assignment:
      '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm0 2.5L18.5 9H14V4.5zM8 13h8v1.8H8V13zm0 4h5v1.8H8V17zm0-8h3v1.8H8V9z"/></svg>',
    quiz:
      '<svg viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
    discussion_topic:
      '<svg viewBox="0 0 24 24"><path d="M20 2H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h3v3l4.5-3H20a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM7 9h10v1.8H7V9zm0 4h7v1.8H7V13z"/></svg>',
    planner_note:
      '<svg viewBox="0 0 24 24"><path d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9l7-7V5a2 2 0 0 0-2-2zm-5 16v-5h5l-5 5zM7 8h10v1.8H7V8zm0 4h7v1.8H7V12z"/></svg>',
    announcement:
      '<svg viewBox="0 0 24 24"><path d="M18 3v18l-7-4H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h6l7-4zm2 5a4 4 0 0 1 0 8V8z"/></svg>',
    check:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    undo:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M3 13a9 9 0 1 0 3-6.7L3 9"/></svg>',
    trash:
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    chevLeft:
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    chevRight:
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    chevDown:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
    gear:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };

  function iconForType(type) {
    return ICONS[type] || ICONS.assignment;
  }

  // --------------------------------------------------------------------------
  // 5. Dark Mode, Aesthetics, Custom Font & Custom CSS Engine
  // --------------------------------------------------------------------------
  var systemDarkMql =
    window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');

  function isDarkActive() {
    var o = state.options;
    if (o.auto_dark) {
      return isWithinSchedule(o.auto_dark_start, o.auto_dark_end);
    }
    if (o.dark_mode) return true;
    if (o.device_dark && systemDarkMql && systemDarkMql.matches) return true;
    return false;
  }

  function applyThemeAndAesthetics() {
    var o = state.options;
    var root = document.documentElement;
    var preset = Object.assign({}, DARK_PRESETS.charcoal.colors, o.dark_preset || {});
    Object.keys(preset).forEach(function (k) {
      root.style.setProperty('--olms-' + k, preset[k]);
    });

    var dark = isDarkActive();
    if (dark) {
      root.setAttribute('data-olms-dark', 'true');
    } else {
      root.removeAttribute('data-olms-dark');
    }

    var flags = [
      ['condensed_cards', 'data-olms-condensed'],
      ['remlogo', 'data-olms-remlogo'],
      ['disable_color_overlay', 'data-olms-no-overlay'],
      ['hide_feedback', 'data-olms-hide-feedback'],
      ['full_width', 'data-olms-full-width'],
    ];
    flags.forEach(function (pair) {
      if (o[pair[0]]) root.setAttribute(pair[1], 'true');
      else root.removeAttribute(pair[1]);
    });

    applyCustomFont();
    applyCustomStyles();
    applyIframeDarkMode(dark);

    if (dark && o.dark_mode_fix.indexOf(window.location.pathname) !== -1) {
      setTimeout(runDarkModeFixer, 600);
    }
  }

  function applyCustomFont() {
    var font = state.options.custom_font || { family: '', link: '' };
    var linkEl = document.getElementById('olms-custom-font-link');
    var styleEl = document.getElementById('olms-custom-font-style');
    if (!font.family) {
      if (styleEl) styleEl.textContent = '';
      return;
    }
    if (font.link) {
      if (!linkEl) {
        linkEl = document.createElement('link');
        linkEl.id = 'olms-custom-font-link';
        linkEl.rel = 'stylesheet';
        document.head.appendChild(linkEl);
      }
      linkEl.href = 'https://fonts.googleapis.com/css2?family=' + font.link + '&display=swap';
    }
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'olms-custom-font-style';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent =
      'body, input, button, select, textarea, h1, h2, h3, h4, h5, h6 { font-family: ' +
      font.family +
      ' !important; }';
  }

  function applyCustomStyles() {
    var el = document.getElementById('olms-custom-user-css');
    if (!state.options.custom_styles) {
      if (el) el.textContent = '';
      return;
    }
    if (!el) {
      el = document.createElement('style');
      el.id = 'olms-custom-user-css';
      document.head.appendChild(el);
    }
    el.textContent = state.options.custom_styles;
  }

  function applyIframeDarkMode(dark) {
    document.querySelectorAll('iframe').forEach(function (frame) {
      try {
        var doc = frame.contentDocument;
        if (!doc || !doc.documentElement) return;
        var st = doc.getElementById('olms-iframe-dark');
        if (!dark) {
          if (st) st.remove();
          return;
        }
        if (!st) {
          st = doc.createElement('style');
          st.id = 'olms-iframe-dark';
          doc.head && doc.head.appendChild(st);
        }
        var p = state.options.dark_preset;
        st.textContent =
          'html, body { background: ' +
          p['background-0'] +
          ' !important; color: ' +
          p['text-0'] +
          ' !important; } a { color: ' +
          p.links +
          ' !important; }';
      } catch (e) {
        // Cross-origin iframe; skip
      }
    });
  }

  function runDarkModeFixer() {
    if (!isDarkActive()) return 0;
    var p = state.options.dark_preset;
    var fixed = 0;
    var all = document.querySelectorAll('#content *, #wrapper *');
    all.forEach(function (el) {
      if (el.closest('#olms-bc-drawer') || el.closest('#olms-tasks-root')) return;
      var cs = window.getComputedStyle(el);
      var bg = cs.backgroundColor;
      var m = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(bg);
      if (m) {
        var r = parseInt(m[1], 10);
        var g = parseInt(m[2], 10);
        var b = parseInt(m[3], 10);
        if (r > 240 && g > 240 && b > 240) {
          el.style.setProperty('background-color', p['background-0'], 'important');
          fixed += 1;
        } else if (r > 220 && g > 220 && b > 220) {
          el.style.setProperty('background-color', p['background-1'], 'important');
          fixed += 1;
        }
      }
      var col = cs.color;
      var cm = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(col);
      if (cm) {
        var cr = parseInt(cm[1], 10);
        var cg = parseInt(cm[2], 10);
        var cb = parseInt(cm[3], 10);
        if (cr < 55 && cg < 55 && cb < 55) {
          el.style.setProperty('color', p['text-0'], 'important');
        }
      }
    });
    return fixed;
  }

  // --------------------------------------------------------------------------
  // 6. Data Loading (Courses, Colors, Positions, Planner Items, Missing)
  // --------------------------------------------------------------------------
  function getCoursePageId() {
    var m = window.location.pathname.match(/^\/courses\/(\d+)/);
    return m ? m[1] : null;
  }

  function isDashboardPage() {
    var p = window.location.pathname;
    return p === '/' || p === '' || p === '/dashboard';
  }

  async function loadCoursesAndMetadata() {
    try {
      var results = await Promise.all([
        apiPaginated(
          '/api/v1/courses?include[]=total_scores&include[]=computed_current_score&include[]=current_grading_period_scores&per_page=100',
          2
        ).catch(function () {
          return [];
        }),
        apiRequest('/api/v1/dashboard/dashboard_cards').catch(function () {
          return [];
        }),
        apiRequest('/api/v1/users/self/colors').catch(function () {
          return { custom_colors: {} };
        }),
        apiRequest('/api/v1/users/self/dashboard_positions').catch(function () {
          return { dashboard_positions: {} };
        }),
      ]);

      var rawCourses = results[0] || [];
      var dashCards = Array.isArray(results[1]) ? results[1] : [];
      var colorsMap = (results[2] && results[2].custom_colors) || {};
      var posMap = (results[3] && results[3].dashboard_positions) || {};

      var dashIds = new Set();
      dashCards.forEach(function (card) {
        dashIds.add(String(card.id));
      });
      state.dashboardCourseIds = dashIds;

      var paletteFallback = CARD_PALETTES[0].colors;
      var courses = [];
      var byId = {};

      rawCourses.forEach(function (c, idx) {
        if (!c || !c.id || c.access_restricted_by_date) return;
        var id = String(c.id);
        var key = 'course_' + id;
        var customCard = state.options.custom_cards[id] || {};
        var color = colorsMap[key] || paletteFallback[idx % paletteFallback.length];
        var pos = typeof posMap[key] === 'number' ? posMap[key] : idx;
        var enrollment = Array.isArray(c.enrollments) && c.enrollments[0];
        var score = null;
        if (enrollment) {
          score = enrollment.has_grading_periods
            ? enrollment.current_period_computed_current_score
            : enrollment.computed_current_score;
        }
        var courseObj = {
          id: id,
          name: customCard.name || c.name || c.course_code || 'Course ' + id,
          originalName: c.name || c.course_code || 'Course ' + id,
          courseCode: customCard.code || c.course_code || '',
          color: color,
          position: pos,
          isDashboard: dashIds.size > 0 ? dashIds.has(id) : true,
          score: score,
          href: '/courses/' + id,
        };
        courses.push(courseObj);
        byId[id] = courseObj;
      });

      // Fallback: if /courses returned empty but dashboard_cards had entries
      if (courses.length === 0 && dashCards.length > 0) {
        dashCards.forEach(function (card, idx) {
          var id = String(card.id);
          var key = 'course_' + id;
          var customCard = state.options.custom_cards[id] || {};
          var obj = {
            id: id,
            name: customCard.name || card.shortName || card.longName || 'Course ' + id,
            originalName: card.shortName || card.longName || 'Course ' + id,
            courseCode: customCard.code || card.courseCode || '',
            color: colorsMap[key] || paletteFallback[idx % paletteFallback.length],
            position: typeof posMap[key] === 'number' ? posMap[key] : idx,
            isDashboard: true,
            score: null,
            href: card.href || '/courses/' + id,
          };
          courses.push(obj);
          byId[id] = obj;
        });
      }

      courses.sort(function (a, b) {
        return a.position - b.position;
      });

      state.courses = courses;
      state.courseById = byId;
      updateTabFavicon();
    } catch (e) {
      console.warn('[OpenLMS Better Canvas] Failed to load courses:', e);
    }
  }

  function normalizePlannerItem(raw) {
    var plannable = raw.plannable || {};
    var type = raw.plannable_type || 'assignment';
    var cid = String(plannable.course_id || raw.course_id || '0');
    var pid = String(raw.plannable_id || plannable.id || '');
    var override = raw.planner_override || null;
    var sub = raw.submissions && typeof raw.submissions === 'object' ? raw.submissions : null;
    var dueAt = plannable.due_at || plannable.todo_date || raw.plannable_date || '';
    var href = raw.html_url || plannable.linked_object_html_url || '';

    // Parse optional custom link from OpenLMS / Tasks for Canvas planner notes
    if (type === 'planner_note' && plannable.details) {
      var lines = plannable.details.split('\n');
      if (lines.length >= 3 && /^https?:\/\/|^\//.test(lines[2].trim())) {
        href = lines[2].trim();
      }
    }
    if (!href && cid !== '0') {
      href = '/courses/' + cid;
    }

    var markedComplete = !!(
      (override && (override.marked_complete || override.dismissed)) ||
      (type === 'announcement' && plannable.read_state === 'read') ||
      state.options.crossed_off[pid]
    );

    return {
      id: String(plannable.assignment_id || pid),
      plannable_id: pid,
      override_id: override ? String(override.id) : null,
      type: type,
      course_id: cid,
      context_name: raw.context_name || (state.courseById[cid] && state.courseById[cid].name) || 'Personal',
      title: plannable.title || 'Untitled Task',
      due_at: dueAt,
      points_possible: plannable.points_possible || 0,
      submitted: !!(sub && sub.submitted),
      graded: !!(sub && (sub.graded || sub.excused)),
      excused: !!(sub && sub.excused),
      needs_grading_count: sub && sub.needs_grading ? 1 : 0,
      marked_complete: markedComplete,
      html_url: safeHref(href, cid && cid !== '0' ? '/courses/' + cid : '/'),
      isCustomNote: type === 'planner_note',
    };
  }

  async function loadTasksForPeriod() {
    state.wheelLoading = true;
    renderTasksWheel();

    var bounds = computePeriodBounds(state.options.wheel_period, state.wheelDelta);
    // Expand API query slightly for timezone margins
    var queryStart = new Date(bounds.start.getTime() - 86400000);
    var queryEnd = new Date(bounds.end.getTime() + 86400000);
    // Also fetch past 14 days when on current period to surface overdue items
    var fetchStart =
      state.wheelDelta === 0 && state.options.show_overdue_in_wheel
        ? new Date(bounds.start.getTime() - 14 * 86400000)
        : queryStart;

    try {
      var plannerUrl =
        '/api/v1/planner/items?start_date=' +
        encodeURIComponent(fetchStart.toISOString()) +
        '&end_date=' +
        encodeURIComponent(queryEnd.toISOString()) +
        '&per_page=100';

      var rawItems = await apiPaginated(plannerUrl, 3);
      var normalized = rawItems.map(normalizePlannerItem);

      var assignments = [];
      var announcements = [];
      normalized.forEach(function (item) {
        if (item.type === 'announcement') {
          announcements.push(item);
        } else {
          assignments.push(item);
        }
      });

      // Keep items either within the active period OR overdue (if enabled & on current period)
      var nowTs = Date.now();
      state.plannerItems = assignments.filter(function (item) {
        var ts = new Date(item.due_at).getTime();
        if (isNaN(ts)) return state.wheelDelta === 0;
        if (ts >= bounds.start.getTime() && ts <= bounds.end.getTime()) return true;
        if (
          state.wheelDelta === 0 &&
          state.options.show_overdue_in_wheel &&
          ts < bounds.start.getTime() &&
          ts < nowTs &&
          !isItemCompleted(item)
        ) {
          return true;
        }
        return false;
      });

      state.announcements = announcements.sort(function (a, b) {
        return new Date(b.due_at).getTime() - new Date(a.due_at).getTime();
      });
    } catch (e) {
      console.warn('[OpenLMS Better Canvas] Failed to load planner items:', e);
    } finally {
      state.wheelLoading = false;
      renderTasksWheel();
      if (isDashboardPage()) {
        renderCardAssignments();
        checkDueSoonReminders();
      }
    }
  }

  // --------------------------------------------------------------------------
  // 7. Confetti Burst (Zero-Dependency Lightweight Particle Celebration)
  // --------------------------------------------------------------------------
  function fireConfetti(originEl, count) {
    if (!state.options.show_confetti) return;
    var rect = originEl
      ? originEl.getBoundingClientRect()
      : { left: window.innerWidth - 180, top: 240, width: 0, height: 0 };
    var cx = rect.left + rect.width / 2;
    var cy = rect.top + rect.height / 2;

    var layer = document.createElement('div');
    layer.className = 'olms-confetti-layer';
    document.body.appendChild(layer);

    var colors = ['#56caf0', '#ff5c8a', '#ffd166', '#2ea86b', '#a78bfa', '#fb923c'];
    var total = count || 26;
    for (var i = 0; i < total; i++) {
      var p = document.createElement('div');
      p.className = 'olms-confetti-piece';
      var angle = (Math.PI * 2 * i) / total + (Math.random() - 0.5) * 0.5;
      var dist = 55 + Math.random() * 110;
      var dx = Math.cos(angle) * dist;
      var dy = Math.sin(angle) * dist + 40;
      p.style.left = cx + 'px';
      p.style.top = cy + 'px';
      p.style.backgroundColor = colors[i % colors.length];
      p.style.setProperty('--dx', dx.toFixed(1) + 'px');
      p.style.setProperty('--dy', dy.toFixed(1) + 'px');
      p.style.setProperty('--rot', Math.round((Math.random() - 0.5) * 720) + 'deg');
      layer.appendChild(p);
    }
    setTimeout(function () {
      layer.remove();
    }, 1250);
  }

  // --------------------------------------------------------------------------
  // 8. Tasks Wheel & Assignment Tracker UI
  // --------------------------------------------------------------------------
  function ensureTasksMount() {
    var rightSide = document.getElementById('right-side');
    if (!rightSide) return null;

    // Unhide right-side-wrapper in List View when Tasks Wheel is enabled
    var wrapper = document.getElementById('right-side-wrapper');
    if (wrapper && state.options.tasks_wheel && wrapper.style.display === 'none') {
      wrapper.style.display = 'block';
    }

    var existing = document.getElementById('olms-tasks-root');
    if (!state.options.tasks_wheel) {
      if (existing) existing.remove();
      toggleNativeCanvasTodo(true);
      return null;
    }

    toggleNativeCanvasTodo(false);

    if (!existing) {
      existing = document.createElement('section');
      existing.id = 'olms-tasks-root';
      existing.setAttribute('aria-label', 'Tasks Progress Tracker');
      rightSide.prepend(existing);
    }
    return existing;
  }

  function toggleNativeCanvasTodo(visible) {
    var selectors = [
      '#right-side .Sidebar__TodoListContainer',
      '#right-side .coming_up',
      '#right-side .to-do-list',
    ];
    selectors.forEach(function (sel) {
      document.querySelectorAll(sel).forEach(function (el) {
        if (el.closest('#olms-tasks-root')) return;
        el.style.display = visible ? '' : 'none';
      });
    });
  }

  function getScopedItems() {
    var coursePageId = getCoursePageId();
    var filterCid = coursePageId || state.wheelCourseId;
    var items = state.plannerItems;
    if (filterCid) {
      items = items.filter(function (i) {
        return String(i.course_id) === String(filterCid);
      });
    }
    var anns = state.announcements;
    if (filterCid) {
      anns = anns.filter(function (a) {
        return String(a.course_id) === String(filterCid);
      });
    }
    return { items: items, announcements: anns, activeCourseId: filterCid };
  }

  async function handleToggleComplete(item, cardEl) {
    var nextComplete = !isItemCompleted(item);
    if (cardEl) cardEl.classList.add('leaving');
    if (nextComplete) fireConfetti(cardEl, 18);

    // Optimistic state update
    item.marked_complete = nextComplete;
    if (!nextComplete) {
      item.submitted = false;
      item.graded = false;
    }

    var crossed = Object.assign({}, state.options.crossed_off);
    if (nextComplete) crossed[item.plannable_id] = true;
    else delete crossed[item.plannable_id];
    saveOptions({ crossed_off: crossed });

    try {
      if (item.type === 'announcement') {
        await apiRequest(
          '/api/v1/courses/' + item.course_id + '/discussion_topics/' + item.plannable_id + '/read',
          { method: 'PUT' }
        );
      } else {
        var method = item.override_id ? 'PUT' : 'POST';
        var url = '/api/v1/planner/overrides' + (item.override_id ? '/' + item.override_id : '');
        var res = await apiRequest(url, {
          method: method,
          body: {
            plannable_type: item.type,
            plannable_id: Number(item.plannable_id) || item.plannable_id,
            marked_complete: nextComplete,
          },
        });
        if (res && res.id) item.override_id = String(res.id);
      }
    } catch (e) {
      // Keep local crossed_off state so offline/custom items still work seamlessly
      console.warn('[OpenLMS Better Canvas] Planner override fallback to local state:', e);
    }

    setTimeout(function () {
      renderTasksWheel();
      if (isDashboardPage()) renderCardAssignments();
    }, 180);
  }

  async function handleDeleteCustomTask(item) {
    state.plannerItems = state.plannerItems.filter(function (x) {
      return x.plannable_id !== item.plannable_id;
    });
    renderTasksWheel();
    try {
      await apiRequest('/api/v1/planner_notes/' + item.plannable_id, { method: 'DELETE' });
    } catch (e) {
      console.warn('[OpenLMS Better Canvas] Delete planner note failed:', e);
    }
  }

  async function handleCreateCustomTask(formEl) {
    var titleInput = formEl.querySelector('[name="title"]');
    var courseSelect = formEl.querySelector('[name="course_id"]');
    var dateInput = formEl.querySelector('[name="date"]');
    var timeInput = formEl.querySelector('[name="time"]');
    var linkInput = formEl.querySelector('[name="link"]');

    var title = (titleInput.value || '').trim();
    if (!title) {
      titleInput.focus();
      return;
    }

    var dateVal = dateInput.value || new Date().toISOString().slice(0, 10);
    var timeVal = timeInput.value || '23:59';
    var isoDate = new Date(dateVal + 'T' + timeVal + ':00').toISOString();
    var cid = courseSelect.value || '';
    var link = (linkInput.value || '').trim();

    var details = 'Created using OpenLMS Tasks\nCustom Task\n' + link;
    var payload = {
      title: title,
      todo_date: isoDate,
      details: details,
    };
    if (cid && cid !== '0') payload.course_id = cid;

    try {
      var created = await apiRequest('/api/v1/planner_notes', {
        method: 'POST',
        body: payload,
      });
      var newItem = normalizePlannerItem({
        plannable_id: (created && created.id) || String(Date.now()),
        plannable_type: 'planner_note',
        course_id: cid || '0',
        plannable_date: isoDate,
        plannable: {
          id: (created && created.id) || String(Date.now()),
          title: title,
          todo_date: isoDate,
          course_id: cid || '0',
          details: details,
        },
        html_url: safeHref(link, cid ? '/courses/' + cid : '/'),
      });
      state.plannerItems.push(newItem);
      state.wheelCreateOpen = false;
      renderTasksWheel();
      if (isDashboardPage()) renderCardAssignments();
    } catch (e) {
      console.warn('[OpenLMS Better Canvas] Create custom task failed:', e);
    }
  }

  async function loadHoverPreviewContent(item, previewBodyEl) {
    var cacheKey = item.type + ':' + item.course_id + ':' + item.plannable_id;
    if (state.previewCache[cacheKey]) {
      previewBodyEl.textContent = state.previewCache[cacheKey];
      return;
    }
    if (item.isCustomNote) {
      previewBodyEl.textContent = 'Personal task created in OpenLMS Tasks.';
      return;
    }
    previewBodyEl.textContent = 'Loading preview…';
    try {
      var url = null;
      if (item.type === 'assignment') {
        url = '/api/v1/courses/' + item.course_id + '/assignments/' + item.plannable_id;
      } else if (item.type === 'quiz') {
        url = '/api/v1/courses/' + item.course_id + '/quizzes/' + item.plannable_id;
      } else if (item.type === 'discussion_topic' || item.type === 'announcement') {
        url = '/api/v1/courses/' + item.course_id + '/discussion_topics/' + item.plannable_id;
      }
      if (!url) {
        previewBodyEl.textContent = 'No preview available.';
        return;
      }
      var data = await apiRequest(url);
      var html = (data && (data.description || data.message)) || '';
      var tmp = document.createElement('div');
      tmp.innerHTML = html;
      var text = (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
      var summary = text || 'No description provided.';
      state.previewCache[cacheKey] = summary;
      previewBodyEl.textContent = summary;
    } catch (e) {
      previewBodyEl.textContent = 'Could not load preview.';
    }
  }

  function renderTasksWheel() {
    var root = ensureTasksMount();
    if (!root) return;

    var o = state.options;
    var coursePageId = getCoursePageId();
    var bounds = computePeriodBounds(o.wheel_period, state.wheelDelta);

    // Filter planner items to active period for the rings
    var periodItems = state.plannerItems.filter(function (item) {
      var ts = new Date(item.due_at).getTime();
      if (isNaN(ts)) return true;
      return ts >= bounds.start.getTime() && ts <= bounds.end.getTime();
    });

    // If on a course page, scope rings to that course
    var ringCourses = coursePageId
      ? state.courses.filter(function (c) {
          return String(c.id) === String(coursePageId);
        })
      : state.courses;
    var ringItems = coursePageId
      ? periodItems.filter(function (i) {
          return String(i.course_id) === String(coursePageId);
        })
      : periodItems;

    var wheelData = buildWheelRings(ringItems, ringCourses, {
      showAllCourses: o.show_all_courses_in_wheel,
    });
    var rings = wheelData.rings;
    var geom = computeRingGeometry(rings.length);

    var scoped = getScopedItems();
    var activeCourseId = scoped.activeCourseId;

    var unfinished = scoped.items
      .filter(function (i) {
        return !isItemCompleted(i);
      })
      .sort(function (a, b) {
        return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
      });

    var completed = scoped.items
      .filter(function (i) {
        return isItemCompleted(i);
      })
      .sort(function (a, b) {
        return new Date(b.due_at).getTime() - new Date(a.due_at).getTime();
      });

    var unreadAnn = scoped.announcements.filter(function (a) {
      return !a.marked_complete;
    }).length;

    // Determine center readout (hovered ring > selected course > all courses)
    var focusRingId = state.wheelHoveredRingId || activeCourseId;
    var focusRing = focusRingId
      ? rings.find(function (r) {
          return String(r.id) === String(focusRingId);
        })
      : null;

    var centerDone = focusRing ? focusRing.done : wheelData.done;
    var centerTotal = focusRing ? focusRing.total : wheelData.total;
    var centerOpen = focusRing ? focusRing.open : wheelData.open;
    var centerPct = centerTotal === 0 ? 100 : Math.round((100 * centerDone) / centerTotal);
    var centerColor = focusRing ? focusRing.color : isDarkActive() ? o.dark_preset['text-0'] : '#2d3b45';
    var centerCaption = focusRing
      ? focusRing.name
      : centerOpen > 0
      ? centerOpen + ' open'
      : 'Complete';

    // Build SVG rings markup
    var svgMarkup = '';
    if (o.show_rings) {
      var ringNodes = '';
      if (rings.length === 0) {
        var g0 = geom.rings[0];
        ringNodes =
          '<g class="olms-tw-ring-group">' +
          '<circle class="olms-tw-ring-bg" cx="' +
          geom.center +
          '" cy="' +
          geom.center +
          '" r="' +
          g0.radius +
          '" stroke="var(--tw-ring-track)" stroke-width="' +
          g0.strokeWidth +
          '"/>' +
          '<circle class="olms-tw-ring-fg" cx="' +
          geom.center +
          '" cy="' +
          geom.center +
          '" r="' +
          g0.radius +
          '" stroke="' +
          escapeHtml(o.dark_preset.links) +
          '" stroke-width="' +
          g0.strokeWidth +
          '" stroke-dasharray="' +
          g0.circumference.toFixed(2) +
          '" stroke-dashoffset="0"/>' +
          '</g>';
      } else {
        // Render outer-to-inner or inner-to-outer: outermost = first course on dashboard
        rings.forEach(function (ring, idx) {
          var g = geom.rings[rings.length - 1 - idx];
          var ratio = ring.total === 0 ? 1 : ring.done / ring.total;
          var targetOffset = (1 - ratio) * g.circumference;
          var isDimmed = activeCourseId && String(activeCourseId) !== String(ring.id);
          ringNodes +=
            '<g class="olms-tw-ring-group' +
            (isDimmed ? ' dimmed' : '') +
            '" data-ring-id="' +
            escapeHtml(ring.id) +
            '">' +
            '<title>' +
            escapeHtml(ring.name + ': ' + ring.done + '/' + ring.total + ' complete (' + ring.open + ' open)') +
            '</title>' +
            '<circle class="olms-tw-ring-bg" cx="' +
            geom.center +
            '" cy="' +
            geom.center +
            '" r="' +
            g.radius.toFixed(2) +
            '" stroke="' +
            escapeHtml(ring.color) +
            '" stroke-opacity="0.16" stroke-width="' +
            g.strokeWidth.toFixed(2) +
            '"/>' +
            '<circle class="olms-tw-ring-fg" cx="' +
            geom.center +
            '" cy="' +
            geom.center +
            '" r="' +
            g.radius.toFixed(2) +
            '" stroke="' +
            escapeHtml(ring.color) +
            '" stroke-width="' +
            g.strokeWidth.toFixed(2) +
            '" stroke-dasharray="' +
            g.circumference.toFixed(2) +
            '" stroke-dashoffset="' +
            g.circumference.toFixed(2) +
            '" data-target-offset="' +
            targetOffset.toFixed(2) +
            '"/>' +
            '</g>';
        });
      }

      var legendChips = '';
      if (!coursePageId && rings.length > 0) {
        legendChips =
          '<div class="olms-tw-legend">' +
          rings
            .map(function (r) {
              var activeCls = String(activeCourseId) === String(r.id) ? ' active' : '';
              return (
                '<button type="button" class="olms-tw-legend-chip' +
                activeCls +
                '" data-legend-id="' +
                escapeHtml(r.id) +
                '" style="color:' +
                escapeHtml(r.color) +
                '" title="' +
                escapeHtml(r.name + ' (' + r.open + ' open)') +
                '">' +
                '<span class="olms-tw-dot" style="background:' +
                escapeHtml(r.color) +
                '"></span>' +
                '<span class="olms-tw-legend-chip-label" style="color:var(--tw-text)">' +
                escapeHtml(r.name) +
                '</span>' +
                '<span style="color:var(--tw-muted);font-size:10px">' +
                r.open +
                '</span>' +
                '</button>'
              );
            })
            .join('') +
          '</div>';
      }

      svgMarkup =
        '<div class="olms-tw-wheel-wrap">' +
        '<svg class="olms-tw-wheel-svg" width="' +
        geom.size +
        '" height="' +
        geom.size +
        '" viewBox="0 0 280 280" role="img" aria-label="Task completion wheel">' +
        ringNodes +
        '</svg>' +
        '<div class="olms-tw-wheel-center">' +
        (state.wheelLoading
          ? '<div class="olms-tw-wheel-sub" style="color:var(--tw-muted)">Loading…</div>'
          : '<div class="olms-tw-wheel-pct" style="color:' +
            escapeHtml(centerColor) +
            '">' +
            centerPct +
            '%</div>' +
            '<div class="olms-tw-wheel-sub" style="color:' +
            escapeHtml(centerColor) +
            '">' +
            centerDone +
            '/' +
            centerTotal +
            '</div>' +
            '<div class="olms-tw-wheel-caption">' +
            escapeHtml(centerCaption) +
            '</div>') +
        '</div>' +
        '</div>' +
        legendChips;
    }

    // Course dropdown markup
    var selectedCourseObj = activeCourseId ? state.courseById[activeCourseId] : null;
    var dropdownMarkup = '';
    if (!coursePageId) {
      var menuItems =
        '<button type="button" class="olms-tw-dropdown-item' +
        (!activeCourseId ? ' selected' : '') +
        '" data-course-id="">' +
        '<span class="olms-tw-dropdown-item-name">All Courses</span>' +
        '<span class="olms-tw-dropdown-count">' +
        wheelData.open +
        ' open</span>' +
        '</button>';

      rings.forEach(function (r) {
        menuItems +=
          '<button type="button" class="olms-tw-dropdown-item' +
          (String(activeCourseId) === String(r.id) ? ' selected' : '') +
          '" data-course-id="' +
          escapeHtml(r.id) +
          '">' +
          '<span class="olms-tw-dropdown-item-name">' +
          '<span class="olms-tw-dot" style="background:' +
          escapeHtml(r.color) +
          '"></span>' +
          '<span>' +
          escapeHtml(r.name) +
          '</span></span>' +
          '<span class="olms-tw-dropdown-count">' +
          r.done +
          '/' +
          r.total +
          '</span>' +
          '</button>';
      });

      dropdownMarkup =
        '<div class="olms-tw-dropdown-wrap">' +
        '<button type="button" class="olms-tw-dropdown-trigger" id="olms-tw-course-btn">' +
        '<span class="olms-tw-dropdown-label">' +
        (selectedCourseObj
          ? '<span class="olms-tw-dot" style="background:' +
            escapeHtml(selectedCourseObj.color) +
            '"></span>' +
            escapeHtml(selectedCourseObj.name)
          : 'All Courses') +
        '</span>' +
        ICONS.chevDown +
        '</button>' +
        '<div class="olms-tw-dropdown-menu' +
        (state.wheelDropdownOpen ? ' open' : '') +
        '">' +
        menuItems +
        '</div>' +
        '</div>';
    }

    // Active tab list
    var tabList =
      state.wheelTab === 'Unfinished'
        ? unfinished
        : state.wheelTab === 'Completed'
        ? completed
        : scoped.announcements;

    var limit = o.wheel_list_limit || 5;
    var visibleItems = state.wheelViewMore ? tabList : tabList.slice(0, limit);
    var remainingCount = tabList.length - visibleItems.length;

    var listHtml = '';
    if (state.wheelLoading) {
      listHtml = '<div class="olms-tw-empty">Loading tasks…</div>';
    } else if (visibleItems.length === 0) {
      listHtml =
        '<div class="olms-tw-empty">' +
        (state.wheelTab === 'Unfinished'
          ? 'All caught up for this period!'
          : state.wheelTab === 'Completed'
          ? 'No completed tasks in this period yet.'
          : 'No announcements.') +
        '</div>';
    } else {
      var groups = o.show_date_headings && state.wheelTab !== 'Announcements'
        ? groupTasksByDate(visibleItems)
        : [{ key: 'all', label: '', isOverdue: false, items: visibleItems }];

      groups.forEach(function (grp) {
        if (grp.label) {
          listHtml +=
            '<div class="olms-tw-date-heading' +
            (grp.isOverdue ? ' overdue' : '') +
            '">' +
            escapeHtml(grp.label) +
            '</div>';
        }
        listHtml += '<div class="olms-tw-list">';
        grp.items.forEach(function (item) {
          var cObj = state.courseById[item.course_id];
          var cColor = (cObj && cObj.color) || '#56caf0';
          var cName = (cObj && cObj.name) || item.context_name || 'Personal';
          var dObj = new Date(item.due_at);
          var done = isItemCompleted(item);
          var isOverdue = !done && !isNaN(dObj.getTime()) && dObj.getTime() < Date.now();
          var metaText = '';

          if (state.wheelTab === 'Announcements') {
            metaText = 'Posted ' + formatDueTime(dObj, o.todo_hr24);
          } else if (done) {
            metaText =
              '<strong>' +
              (item.submitted ? 'Submitted' : 'Completed') +
              '</strong>' +
              (item.points_possible ? ' &nbsp;|&nbsp; ' + item.points_possible + ' pts' : '');
          } else {
            metaText =
              (isOverdue ? '<span class="olms-due-badge">Overdue</span>' : '<strong>Due</strong> ') +
              escapeHtml(formatDueTime(dObj, o.todo_hr24)) +
              (item.points_possible
                ? ' &nbsp;|&nbsp; ' + item.points_possible + (item.points_possible === 1 ? ' pt' : ' pts')
                : '');
          }

          listHtml +=
            '<div class="olms-tw-card" data-pid="' +
            escapeHtml(item.plannable_id) +
            '">' +
            '<div class="olms-hover-preview">' +
            '<p class="olms-hover-preview-title">' +
            escapeHtml(item.title) +
            '</p>' +
            '<p class="olms-hover-preview-body"></p>' +
            '</div>' +
            '<div class="olms-tw-card-bar" style="background:' +
            escapeHtml(cColor) +
            '" data-href="' +
            escapeHtml(item.html_url) +
            '" title="Open ' +
            escapeHtml(item.title) +
            '">' +
            iconForType(item.type) +
            '</div>' +
            '<div class="olms-tw-card-body">' +
            '<div class="olms-tw-card-top">' +
            '<span class="olms-tw-card-course" style="color:' +
            escapeHtml(cColor) +
            '">' +
            escapeHtml(cName) +
            '</span>' +
            '<span class="olms-tw-card-actions">' +
            '<button type="button" class="olms-tw-icon-btn check" data-action="toggle" title="' +
            (done ? 'Mark unfinished' : 'Mark complete') +
            '">' +
            (done ? ICONS.undo : ICONS.check) +
            '</button>' +
            (item.isCustomNote
              ? '<button type="button" class="olms-tw-icon-btn del" data-action="delete" title="Delete custom task">' +
                ICONS.trash +
                '</button>'
              : '') +
            '</span>' +
            '</div>' +
            '<a class="olms-tw-card-title" href="' +
            escapeHtml(item.html_url) +
            '">' +
            escapeHtml(item.title) +
            '</a>' +
            '<div class="olms-tw-card-meta">' +
            metaText +
            '</div>' +
            '</div>' +
            '</div>';
        });
        listHtml += '</div>';
      });
    }

    // Create task form markup
    var todayIso = new Date().toISOString().slice(0, 10);
    var courseOpts = '<option value="0">Personal / No Course</option>';
    state.courses.forEach(function (c) {
      var sel = String(activeCourseId) === String(c.id) ? ' selected' : '';
      courseOpts += '<option value="' + escapeHtml(c.id) + '"' + sel + '>' + escapeHtml(c.name) + '</option>';
    });

    var createMarkup = state.wheelCreateOpen
      ? '<form class="olms-tw-create-form" id="olms-tw-create-form">' +
        '<input type="text" name="title" placeholder="Task title…" required />' +
        '<select name="course_id">' +
        courseOpts +
        '</select>' +
        '<div class="olms-tw-create-row">' +
        '<input type="date" name="date" value="' +
        todayIso +
        '" />' +
        '<input type="time" name="time" value="23:59" />' +
        '</div>' +
        '<input type="url" name="link" placeholder="Optional link (https://…)" />' +
        '<div class="olms-tw-create-actions">' +
        '<button type="button" class="olms-btn" id="olms-tw-cancel-add">Cancel</button>' +
        '<button type="submit" class="olms-btn olms-btn-primary">Add Task</button>' +
        '</div>' +
        '</form>'
      : '<button type="button" class="olms-tw-add-btn" id="olms-tw-open-add">+ Add Task</button>';

    root.innerHTML =
      '<div class="olms-tw-header">' +
      '<h2 class="olms-tw-title">Tasks</h2>' +
      '<div class="olms-tw-period-nav">' +
      '<button type="button" class="olms-tw-nav-btn" id="olms-tw-prev" title="Previous period">' +
      ICONS.chevLeft +
      '</button>' +
      '<span class="olms-tw-range" id="olms-tw-range" title="Click to jump to today">' +
      escapeHtml(bounds.label) +
      '</span>' +
      '<button type="button" class="olms-tw-nav-btn" id="olms-tw-next" title="Next period">' +
      ICONS.chevRight +
      '</button>' +
      '<button type="button" class="olms-tw-nav-btn" id="olms-tw-gear" title="Better Canvas Settings">' +
      ICONS.gear +
      '</button>' +
      '</div>' +
      '</div>' +
      '<div class="olms-tw-toolbar">' +
      '<div class="olms-tw-period-pills">' +
      ['week', '2weeks', 'month']
        .map(function (p) {
          var lbl = p === 'week' ? '1W' : p === '2weeks' ? '2W' : '1M';
          return (
            '<button type="button" class="olms-tw-period-pill' +
            (o.wheel_period === p ? ' active' : '') +
            '" data-period="' +
            p +
            '">' +
            lbl +
            '</button>'
          );
        })
        .join('') +
      '</div>' +
      (state.wheelDelta !== 0
        ? '<button type="button" class="olms-tw-today-btn" id="olms-tw-today">Today</button>'
        : '') +
      '</div>' +
      dropdownMarkup +
      svgMarkup +
      '<div class="olms-tw-tabs">' +
      '<button type="button" class="olms-tw-tab' +
      (state.wheelTab === 'Unfinished' ? ' active' : '') +
      '" data-tab="Unfinished">Open <span class="olms-tw-tab-badge">' +
      unfinished.length +
      '</span></button>' +
      '<button type="button" class="olms-tw-tab' +
      (state.wheelTab === 'Completed' ? ' active' : '') +
      '" data-tab="Completed">Done <span class="olms-tw-tab-badge">' +
      completed.length +
      '</span></button>' +
      '<button type="button" class="olms-tw-tab' +
      (state.wheelTab === 'Announcements' ? ' active' : '') +
      '" data-tab="Announcements">News' +
      (unreadAnn > 0 ? ' <span class="olms-tw-tab-badge">' + unreadAnn + '</span>' : '') +
      '</button>' +
      '</div>' +
      listHtml +
      (remainingCount > 0 || state.wheelViewMore
        ? '<button type="button" class="olms-tw-view-more" id="olms-tw-viewmore">' +
          (state.wheelViewMore ? 'View less' : 'View ' + remainingCount + ' more') +
          '</button>'
        : '') +
      createMarkup;

    // Trigger smooth ring stroke animation on next frame
    window.requestAnimationFrame(function () {
      root.querySelectorAll('.olms-tw-ring-fg[data-target-offset]').forEach(function (circle) {
        circle.style.strokeDashoffset = circle.getAttribute('data-target-offset');
      });
    });

    bindTasksWheelEvents(root, rings, tabList);
  }

  function bindTasksWheelEvents(root, rings, tabList) {
    var prevBtn = root.querySelector('#olms-tw-prev');
    var nextBtn = root.querySelector('#olms-tw-next');
    var rangeBtn = root.querySelector('#olms-tw-range');
    var todayBtn = root.querySelector('#olms-tw-today');
    var gearBtn = root.querySelector('#olms-tw-gear');

    if (prevBtn) {
      prevBtn.addEventListener('click', function () {
        state.wheelDelta -= 1;
        state.wheelViewMore = false;
        loadTasksForPeriod();
      });
    }
    if (nextBtn) {
      nextBtn.addEventListener('click', function () {
        state.wheelDelta += 1;
        state.wheelViewMore = false;
        loadTasksForPeriod();
      });
    }
    if (rangeBtn) {
      rangeBtn.addEventListener('click', function () {
        if (state.wheelDelta !== 0) {
          state.wheelDelta = 0;
          loadTasksForPeriod();
        }
      });
    }
    if (todayBtn) {
      todayBtn.addEventListener('click', function () {
        state.wheelDelta = 0;
        loadTasksForPeriod();
      });
    }
    if (gearBtn) {
      gearBtn.addEventListener('click', function () {
        openDrawer('general');
      });
    }

    root.querySelectorAll('.olms-tw-period-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var p = btn.getAttribute('data-period');
        if (p && p !== state.options.wheel_period) {
          state.wheelDelta = 0;
          saveOptions({ wheel_period: p });
          loadTasksForPeriod();
        }
      });
    });

    // Course dropdown
    var ddBtn = root.querySelector('#olms-tw-course-btn');
    if (ddBtn) {
      ddBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        state.wheelDropdownOpen = !state.wheelDropdownOpen;
        var menu = root.querySelector('.olms-tw-dropdown-menu');
        if (menu) menu.classList.toggle('open', state.wheelDropdownOpen);
      });
    }
    root.querySelectorAll('.olms-tw-dropdown-item').forEach(function (item) {
      item.addEventListener('click', function () {
        state.wheelCourseId = item.getAttribute('data-course-id') || '';
        state.wheelDropdownOpen = false;
        state.wheelViewMore = false;
        renderTasksWheel();
      });
    });

    // Interactive Rings & Legend Chips
    var centerPctEl = root.querySelector('.olms-tw-wheel-pct');
    var centerSubEl = root.querySelector('.olms-tw-wheel-sub');
    var centerCapEl = root.querySelector('.olms-tw-wheel-caption');
    var origPct = centerPctEl ? centerPctEl.textContent : '';
    var origSub = centerSubEl ? centerSubEl.textContent : '';
    var origCap = centerCapEl ? centerCapEl.textContent : '';
    var origCol = centerPctEl ? centerPctEl.style.color : '';

    root.querySelectorAll('.olms-tw-ring-group[data-ring-id]').forEach(function (g) {
      var rid = g.getAttribute('data-ring-id');
      var ringObj = rings.find(function (r) {
        return String(r.id) === String(rid);
      });

      g.addEventListener('click', function () {
        state.wheelCourseId = String(state.wheelCourseId) === String(rid) ? '' : rid;
        state.wheelViewMore = false;
        renderTasksWheel();
      });

      g.addEventListener('mouseenter', function () {
        if (!ringObj || !centerPctEl) return;
        var pct = ringObj.total === 0 ? 100 : Math.round((100 * ringObj.done) / ringObj.total);
        centerPctEl.textContent = pct + '%';
        centerPctEl.style.color = ringObj.color;
        centerSubEl.textContent = ringObj.done + '/' + ringObj.total;
        centerSubEl.style.color = ringObj.color;
        centerCapEl.textContent = ringObj.name;
      });

      g.addEventListener('mouseleave', function () {
        if (!centerPctEl) return;
        centerPctEl.textContent = origPct;
        centerPctEl.style.color = origCol;
        centerSubEl.textContent = origSub;
        centerSubEl.style.color = origCol;
        centerCapEl.textContent = origCap;
      });
    });

    root.querySelectorAll('.olms-tw-legend-chip[data-legend-id]').forEach(function (chip) {
      chip.addEventListener('click', function () {
        var cid = chip.getAttribute('data-legend-id');
        state.wheelCourseId = String(state.wheelCourseId) === String(cid) ? '' : cid;
        state.wheelViewMore = false;
        renderTasksWheel();
      });
    });

    // Tabs
    root.querySelectorAll('.olms-tw-tab').forEach(function (tabBtn) {
      tabBtn.addEventListener('click', function () {
        state.wheelTab = tabBtn.getAttribute('data-tab');
        state.wheelViewMore = false;
        renderTasksWheel();
      });
    });

    // View more
    var vm = root.querySelector('#olms-tw-viewmore');
    if (vm) {
      vm.addEventListener('click', function () {
        state.wheelViewMore = !state.wheelViewMore;
        renderTasksWheel();
      });
    }

    // Add task form
    var openAdd = root.querySelector('#olms-tw-open-add');
    if (openAdd) {
      openAdd.addEventListener('click', function () {
        state.wheelCreateOpen = true;
        renderTasksWheel();
        var inp = root.querySelector('#olms-tw-create-form input[name="title"]');
        if (inp) inp.focus();
      });
    }
    var cancelAdd = root.querySelector('#olms-tw-cancel-add');
    if (cancelAdd) {
      cancelAdd.addEventListener('click', function () {
        state.wheelCreateOpen = false;
        renderTasksWheel();
      });
    }
    var formEl = root.querySelector('#olms-tw-create-form');
    if (formEl) {
      formEl.addEventListener('submit', function (e) {
        e.preventDefault();
        handleCreateCustomTask(formEl);
      });
    }

    // Card actions & hover preview
    var byPid = {};
    tabList.forEach(function (it) {
      byPid[it.plannable_id] = it;
    });

    root.querySelectorAll('.olms-tw-card').forEach(function (card) {
      var pid = card.getAttribute('data-pid');
      var item = byPid[pid];
      if (!item) return;

      var bar = card.querySelector('.olms-tw-card-bar');
      if (bar) {
        bar.addEventListener('click', function () {
          window.location.href = item.html_url;
        });
      }

      var toggleBtn = card.querySelector('[data-action="toggle"]');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          handleToggleComplete(item, card);
        });
      }

      var delBtn = card.querySelector('[data-action="delete"]');
      if (delBtn) {
        delBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          handleDeleteCustomTask(item);
        });
      }

      if (state.options.hover_preview) {
        var previewTimer = null;
        var previewEl = card.querySelector('.olms-hover-preview');
        var previewBody = card.querySelector('.olms-hover-preview-body');
        card.addEventListener('mouseenter', function () {
          previewTimer = setTimeout(function () {
            if (!previewEl || !previewBody) return;
            previewEl.classList.add('visible');
            loadHoverPreviewContent(item, previewBody);
          }, 300);
        });
        card.addEventListener('mouseleave', function () {
          clearTimeout(previewTimer);
          if (previewEl) previewEl.classList.remove('visible');
        });
      }
    });
  }

  // --------------------------------------------------------------------------
  // 9. Better Canvas Dashboard Enhancements
  // --------------------------------------------------------------------------
  function extractCardCourseId(cardEl) {
    var link = cardEl.querySelector('.ic-DashboardCard__link');
    if (!link || !link.href) return null;
    var m = link.href.match(/\/courses\/(\d+)/);
    return m ? m[1] : null;
  }

  function applyCardCustomizations() {
    var cards = document.querySelectorAll('.ic-DashboardCard');
    if (!cards.length) return;
    var o = state.options;

    cards.forEach(function (card) {
      var cid = extractCardCourseId(card);
      if (!cid) return;
      var custom = o.custom_cards[cid] || {};

      card.style.display = custom.hidden ? 'none' : '';

      var titleSpan = card.querySelector('.ic-DashboardCard__header-title span');
      if (titleSpan) {
        if (!titleSpan.dataset.olmsOrig) titleSpan.dataset.olmsOrig = titleSpan.textContent;
        titleSpan.textContent = custom.name ? custom.name : titleSpan.dataset.olmsOrig;
      }

      var subEl = card.querySelector('.ic-DashboardCard__header-subtitle');
      if (subEl) {
        if (!subEl.dataset.olmsOrig) subEl.dataset.olmsOrig = subEl.textContent;
        subEl.textContent = custom.code ? custom.code : subEl.dataset.olmsOrig;
      }

      var hero = card.querySelector('.ic-DashboardCard__header_hero');
      if (hero && custom.img) {
        var imgWrap = card.querySelector('.ic-DashboardCard__header_image');
        if (!imgWrap) {
          imgWrap = document.createElement('div');
          imgWrap.className = 'ic-DashboardCard__header_image';
          card.querySelector('.ic-DashboardCard__header').prepend(imgWrap);
          imgWrap.appendChild(hero);
        }
        imgWrap.style.backgroundImage = 'url("' + custom.img.replace(/"/g, '') + '")';
        hero.style.opacity = o.disable_color_overlay ? '0' : '0.5';
      }

      // Gradient cards
      if (hero) {
        if (o.gradient_cards) {
          var grad = gradientForColor(hero.style.backgroundColor || (state.courseById[cid] && state.courseById[cid].color));
          if (grad) hero.style.backgroundImage = grad;
        } else {
          hero.style.backgroundImage = '';
        }
      }
    });
  }

  function renderDashboardGrades() {
    var cards = document.querySelectorAll('.ic-DashboardCard');
    if (!cards.length) return;
    var o = state.options;

    cards.forEach(function (card) {
      var cid = extractCardCourseId(card);
      var existing = card.querySelector('.olms-card-grade');
      if (!o.dashboard_grades) {
        if (existing) existing.remove();
        return;
      }
      var course = cid && state.courseById[cid];
      if (!course) return;
      var header = card.querySelector('.ic-DashboardCard__header');
      if (!header) return;

      var badge = existing || document.createElement('a');
      badge.className = 'olms-card-grade' + (o.grade_hover ? ' olms-hover-only' : '');
      badge.href = '/courses/' + cid + '/grades';
      badge.textContent =
        course.score !== null && course.score !== undefined
          ? Math.round(course.score * 10) / 10 + '%'
          : '--%';
      if (!existing) header.appendChild(badge);
    });
  }

  function formatCardDueLabel(dueDate) {
    var o = state.options;
    if (o.relative_dues) {
      return formatRelativeTime(dueDate, new Date(), true).text;
    }
    var m = dueDate.getMonth() + 1;
    var d = dueDate.getDate();
    return o.assignment_date_format ? d + '/' + m : m + '/' + d;
  }

  function renderCardAssignments() {
    var cards = document.querySelectorAll('.ic-DashboardCard');
    if (!cards.length) return;
    var o = state.options;

    cards.forEach(function (card) {
      var cid = extractCardCourseId(card);
      var existing = card.querySelector('.olms-card-assignments');
      if (!o.assignments_due) {
        if (existing) existing.remove();
        return;
      }
      if (!cid) return;

      var container = existing || document.createElement('div');
      container.className = 'olms-card-assignments';
      if (!existing) card.appendChild(container);

      var nowTs = Date.now();
      var courseItems = state.plannerItems
        .filter(function (item) {
          if (String(item.course_id) !== String(cid)) return false;
          if (item.type === 'announcement') return false;
          var done = isItemCompleted(item);
          if (o.hide_completed_cards && done) return false;
          var ts = new Date(item.due_at).getTime();
          if (!o.card_overdues && ts < nowTs) return false;
          return true;
        })
        .sort(function (a, b) {
          return new Date(a.due_at).getTime() - new Date(b.due_at).getTime();
        })
        .slice(0, Number(o.num_assignments) || 4);

      if (courseItems.length === 0) {
        container.innerHTML =
          '<div class="olms-card-assignments-hdr">Due</div>' +
          '<div class="olms-card-due-empty">None upcoming</div>';
        return;
      }

      container.innerHTML =
        '<div class="olms-card-assignments-hdr">Due</div>' +
        courseItems
          .map(function (item) {
            var d = new Date(item.due_at);
            var done = isItemCompleted(item);
            var overdue = !done && d.getTime() < nowTs;
            return (
              '<div class="olms-card-due-row' +
              (done ? ' completed' : '') +
              '" data-pid="' +
              escapeHtml(item.plannable_id) +
              '">' +
              '<a class="olms-card-due-link" href="' +
              escapeHtml(item.html_url) +
              '" title="' +
              escapeHtml(item.title) +
              '">' +
              escapeHtml(item.title) +
              '</a>' +
              '<span class="olms-card-due-date' +
              (overdue ? ' overdue' : '') +
              '" title="Click to toggle complete">' +
              escapeHtml(formatCardDueLabel(d)) +
              '</span>' +
              '</div>'
            );
          })
          .join('');

      container.querySelectorAll('.olms-card-due-row').forEach(function (row) {
        var pid = row.getAttribute('data-pid');
        var item = courseItems.find(function (x) {
          return x.plannable_id === pid;
        });
        var dueChip = row.querySelector('.olms-card-due-date');
        if (dueChip && item) {
          dueChip.addEventListener('click', function () {
            handleToggleComplete(item, null);
          });
        }
      });
    });
  }

  function renderDashboardNotes() {
    var dashContainer = document.getElementById('DashboardCard_Container');
    if (!dashContainer) return;
    var existing = document.getElementById('olms-dashboard-notes-wrap');
    if (!state.options.dashboard_notes) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;

    var wrap = document.createElement('div');
    wrap.id = 'olms-dashboard-notes-wrap';
    wrap.className = 'olms-dashboard-notes-wrap';
    wrap.innerHTML =
      '<div class="olms-dashboard-notes-title">Dashboard Notes</div>' +
      '<textarea class="olms-dashboard-notes" placeholder="Jot down study reminders, exam dates, or quick notes…"></textarea>';
    var ta = wrap.querySelector('textarea');
    ta.value = state.options.dashboard_notes_text || '';
    var saveTimer = null;
    ta.addEventListener('input', function () {
      ta.style.height = 'auto';
      ta.style.height = Math.max(68, ta.scrollHeight + 4) + 'px';
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        saveOptions({ dashboard_notes_text: ta.value });
      }, 450);
    });
    dashContainer.prepend(wrap);
  }

  function renderGpaCalculator() {
    var box = document.querySelector('.ic-DashboardCard__box__container');
    if (!box) return;
    var existingCard = document.getElementById('olms-gpa-card');
    var existingEditor = document.getElementById('olms-gpa-editor');

    if (!state.options.gpa_calc) {
      if (existingCard) existingCard.remove();
      if (existingEditor) existingEditor.remove();
      return;
    }

    var o = state.options;
    var rows = state.courses
      .filter(function (c) {
        return !(o.custom_cards[c.id] && o.custom_cards[c.id].hidden);
      })
      .map(function (c) {
        var cc = o.custom_cards[c.id] || {};
        var score =
          cc.customGrade !== undefined && cc.customGrade !== '' && cc.customGrade !== null
            ? cc.customGrade
            : c.score;
        return {
          id: c.id,
          name: c.name,
          score: score,
          credits: cc.credits || 3,
          weight: cc.weight || (score === null || score === undefined ? 'dnc' : 'regular'),
        };
      });

    var res = computeGpa(rows, o.gpa_calc_bounds, o.cumulative_gpa, o.gpa_calc_weighted);

    var card = existingCard || document.createElement('div');
    card.id = 'olms-gpa-card';
    card.className = 'olms-gpa-card';
    card.innerHTML =
      '<div>' +
      '<h3 class="olms-gpa-card-title">GPA Calculator</h3>' +
      '<div class="olms-gpa-metrics">' +
      '<div><div class="olms-gpa-metric-val">' +
      res.unweighted +
      '</div><div class="olms-gpa-metric-lbl">Unweighted</div></div>' +
      (o.gpa_calc_weighted
        ? '<div><div class="olms-gpa-metric-val">' +
          res.weighted +
          '</div><div class="olms-gpa-metric-lbl">Weighted</div></div>'
        : '') +
      (o.gpa_calc_cumulative
        ? '<div><div class="olms-gpa-metric-val">' +
          res.cumulative +
          '</div><div class="olms-gpa-metric-lbl">Cumulative</div></div>'
        : '') +
      '</div>' +
      '</div>' +
      '<button type="button" class="olms-btn" id="olms-gpa-toggle-btn">' +
      (state.gpaEditorOpen ? 'Close Calculator' : 'Edit Calculator') +
      '</button>';

    if (!existingCard) {
      if (o.gpa_calc_prepend) box.prepend(card);
      else box.appendChild(card);
    }

    card.querySelector('#olms-gpa-toggle-btn').addEventListener('click', function () {
      state.gpaEditorOpen = !state.gpaEditorOpen;
      renderGpaCalculator();
    });

    if (!state.gpaEditorOpen) {
      if (existingEditor) existingEditor.remove();
      return;
    }

    var editor = existingEditor || document.createElement('div');
    editor.id = 'olms-gpa-editor';
    editor.className = 'olms-gpa-editor';

    var rowsHtml = rows
      .map(function (r, idx) {
        return (
          '<div class="olms-gpa-row" data-cid="' +
          escapeHtml(r.id) +
          '">' +
          '<span class="olms-gpa-letter">' +
          escapeHtml(res.letters[idx] || '--') +
          '</span>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          escapeHtml(r.name) +
          '</span>' +
          '<input type="number" step="0.1" data-field="customGrade" placeholder="%" value="' +
          (r.score !== null && r.score !== undefined ? escapeHtml(r.score) : '') +
          '" title="Grade %" />' +
          '<input type="number" step="0.5" min="0" data-field="credits" value="' +
          escapeHtml(r.credits) +
          '" title="Credits" />' +
          '<select data-field="weight">' +
          '<option value="dnc"' +
          (r.weight === 'dnc' ? ' selected' : '') +
          '>Do not count</option>' +
          '<option value="regular"' +
          (r.weight === 'regular' ? ' selected' : '') +
          '>Regular</option>' +
          '<option value="honors"' +
          (r.weight === 'honors' ? ' selected' : '') +
          '>Honors (+0.5)</option>' +
          '<option value="ap"' +
          (r.weight === 'ap' ? ' selected' : '') +
          '>AP / IB (+1.0)</option>' +
          '</select>' +
          '</div>'
        );
      })
      .join('');

    var cumRow =
      '<div class="olms-gpa-row" style="margin-top:8px;padding-top:10px;border-top:1px solid rgba(128,128,128,0.3)">' +
      '<span class="olms-gpa-letter">Σ</span>' +
      '<strong>Prior Cumulative GPA</strong>' +
      '<input type="number" step="0.01" min="0" max="5" id="olms-cum-gpa" value="' +
      escapeHtml(o.cumulative_gpa.gpa) +
      '" title="Prior GPA" />' +
      '<input type="number" step="1" min="0" id="olms-cum-cr" value="' +
      escapeHtml(o.cumulative_gpa.credits) +
      '" title="Prior Credits" />' +
      '<span style="font-size:11.5px;opacity:0.7">Prior cr & GPA</span>' +
      '</div>';

    editor.innerHTML =
      '<h3 class="olms-gpa-card-title">Edit Courses & Weights</h3>' +
      (rowsHtml || '<div style="opacity:0.7;font-size:13px">No active courses found yet.</div>') +
      cumRow;

    if (!existingEditor) {
      box.parentElement && box.parentElement.insertBefore(editor, box.nextSibling);
    }

    editor.querySelectorAll('.olms-gpa-row[data-cid]').forEach(function (rowEl) {
      var cid = rowEl.getAttribute('data-cid');
      rowEl.querySelectorAll('input, select').forEach(function (ctrl) {
        ctrl.addEventListener('change', function () {
          var field = ctrl.getAttribute('data-field');
          var nextCards = Object.assign({}, state.options.custom_cards);
          nextCards[cid] = Object.assign({}, nextCards[cid] || {}, { [field]: ctrl.value });
          saveOptions({ custom_cards: nextCards });
          renderGpaCalculator();
        });
      });
    });

    var cumGpa = editor.querySelector('#olms-cum-gpa');
    var cumCr = editor.querySelector('#olms-cum-cr');
    [cumGpa, cumCr].forEach(function (el) {
      if (!el) return;
      el.addEventListener('change', function () {
        saveOptions({
          cumulative_gpa: {
            gpa: parseFloat(cumGpa.value) || 0,
            credits: parseFloat(cumCr.value) || 0,
          },
        });
        renderGpaCalculator();
      });
    });
  }

  function updateTabFavicon() {
    if (!state.options.tab_icons) return;
    var cid = getCoursePageId();
    if (!cid || !state.courseById[cid]) return;
    var color = state.courseById[cid].color;
    if (!color) return;
    var link = document.querySelector('link[rel="icon"], link[rel="shortcut icon"]');
    if (!link) return;
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<rect width="64" height="64" rx="16" fill="' +
      color +
      '"/>' +
      '<circle cx="32" cy="32" r="14" fill="none" stroke="#fff" stroke-width="6"/>' +
      '</svg>';
    link.href = 'data:image/svg+xml,' + encodeURIComponent(svg);
  }

  function checkDueSoonReminders() {
    var existing = document.getElementById('olms-reminders');
    if (!state.options.remind) {
      if (existing) existing.remove();
      return;
    }
    var now = Date.now();
    var sixHours = 6 * 3600 * 1000;
    var urgent = state.plannerItems.filter(function (item) {
      if (item.type === 'announcement' || isItemCompleted(item)) return false;
      if (state.options.dismissed_reminders[item.plannable_id]) return false;
      var ts = new Date(item.due_at).getTime();
      return ts > now && ts <= now + sixHours;
    });

    if (urgent.length === 0) {
      if (existing) existing.remove();
      return;
    }

    var box = existing || document.createElement('div');
    box.id = 'olms-reminders';
    if (!existing) document.body.appendChild(box);

    box.innerHTML = urgent
      .slice(0, 3)
      .map(function (item) {
        var rel = formatRelativeTime(new Date(item.due_at));
        return (
          '<div class="olms-reminder-toast" data-pid="' +
          escapeHtml(item.plannable_id) +
          '">' +
          '<div>' +
          '<a href="' +
          escapeHtml(item.html_url) +
          '" style="font-weight:700;font-size:13px;display:block;text-decoration:none;color:inherit">' +
          escapeHtml(item.title) +
          '</a>' +
          '<span style="font-size:11.5px;opacity:0.75">Due ' +
          escapeHtml(rel.text) +
          '</span>' +
          '</div>' +
          '<button type="button" class="olms-tw-icon-btn" data-dismiss="' +
          escapeHtml(item.plannable_id) +
          '" title="Dismiss">&times;</button>' +
          '</div>'
        );
      })
      .join('');

    box.querySelectorAll('[data-dismiss]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pid = btn.getAttribute('data-dismiss');
        var next = Object.assign({}, state.options.dismissed_reminders);
        next[pid] = true;
        saveOptions({ dismissed_reminders: next });
        checkDueSoonReminders();
      });
    });
  }

  async function applyCardPalette(colors) {
    if (!colors || !colors.length || !state.courses.length) return;
    // Remember previous colors for one-click revert
    var prev = {};
    state.courses.forEach(function (c) {
      prev[c.id] = c.color;
    });
    if (!state.options.previous_colors) {
      saveOptions({ previous_colors: prev });
    }

    for (var i = 0; i < state.courses.length; i++) {
      var c = state.courses[i];
      var hex = colors[i % colors.length];
      c.color = hex;
      // Update DOM card immediately
      document.querySelectorAll('.ic-DashboardCard').forEach(function (card) {
        if (extractCardCourseId(card) !== String(c.id)) return;
        var hero = card.querySelector('.ic-DashboardCard__header_hero');
        var title = card.querySelector('.ic-DashboardCard__header-title span');
        var btnBg = card.querySelector('.ic-DashboardCard__header-button-bg');
        if (hero) hero.style.backgroundColor = hex;
        if (title) title.style.color = hex;
        if (btnBg) btnBg.style.backgroundColor = hex;
      });
      // Persist via Canvas API
      try {
        await apiRequest('/api/v1/users/self/colors/course_' + c.id, {
          method: 'PUT',
          body: { hexcode: hex },
        });
      } catch (e) {
        console.warn('[OpenLMS Better Canvas] Color update failed for course ' + c.id, e);
      }
    }
    applyCardCustomizations();
    renderTasksWheel();
  }

  async function revertCardColors() {
    var prev = state.options.previous_colors;
    if (!prev) return;
    for (var i = 0; i < state.courses.length; i++) {
      var c = state.courses[i];
      var hex = prev[c.id];
      if (!hex) continue;
      c.color = hex;
      document.querySelectorAll('.ic-DashboardCard').forEach(function (card) {
        if (extractCardCourseId(card) !== String(c.id)) return;
        var hero = card.querySelector('.ic-DashboardCard__header_hero');
        var title = card.querySelector('.ic-DashboardCard__header-title span');
        if (hero) hero.style.backgroundColor = hex;
        if (title) title.style.color = hex;
      });
      try {
        await apiRequest('/api/v1/users/self/colors/course_' + c.id, {
          method: 'PUT',
          body: { hexcode: hex },
        });
      } catch (e) {}
    }
    saveOptions({ previous_colors: null });
    applyCardCustomizations();
    renderTasksWheel();
  }

  // --------------------------------------------------------------------------
  // 10. Global Navigation Button & Settings Slide-Over Drawer
  // --------------------------------------------------------------------------
  function injectNavButton() {
    var menu = document.getElementById('menu');
    if (!menu || document.getElementById('olms-nav-better-canvas')) return;

    var li = document.createElement('li');
    li.id = 'olms-nav-better-canvas';
    li.className = 'menu-item ic-app-header__menu-list-item';
    li.innerHTML =
      '<a href="#" role="button" class="ic-app-header__menu-list-link" title="Better Canvas & Tasks Settings (⌘,)">' +
      '<div class="menu-item-icon-container" aria-hidden="true">' +
      ICONS.sparkle +
      '</div>' +
      '<div class="menu-item__text">Better</div>' +
      '</a>';
    li.querySelector('a').addEventListener('click', function (e) {
      e.preventDefault();
      openDrawer();
    });
    menu.appendChild(li);
  }

  function ensureDrawerElements() {
    var backdrop = document.getElementById('olms-bc-backdrop');
    var drawer = document.getElementById('olms-bc-drawer');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'olms-bc-backdrop';
      backdrop.addEventListener('click', closeDrawer);
      document.body.appendChild(backdrop);
    }
    if (!drawer) {
      drawer = document.createElement('aside');
      drawer.id = 'olms-bc-drawer';
      drawer.setAttribute('aria-label', 'Better Canvas Settings');
      document.body.appendChild(drawer);
    }
    return { backdrop: backdrop, drawer: drawer };
  }

  function openDrawer(tab) {
    if (tab) state.drawerTab = tab;
    state.drawerOpen = true;
    var els = ensureDrawerElements();
    renderDrawerContent(els.drawer);
    window.requestAnimationFrame(function () {
      els.backdrop.classList.add('open');
      els.drawer.classList.add('open');
    });
  }

  function closeDrawer() {
    state.drawerOpen = false;
    var backdrop = document.getElementById('olms-bc-backdrop');
    var drawer = document.getElementById('olms-bc-drawer');
    if (backdrop) backdrop.classList.remove('open');
    if (drawer) drawer.classList.remove('open');
  }

  function switchHtml(key, label, desc, checked) {
    return (
      '<div class="olms-dr-row">' +
      '<div><div class="olms-dr-label">' +
      escapeHtml(label) +
      '</div>' +
      (desc ? '<div class="olms-dr-desc">' + escapeHtml(desc) + '</div>' : '') +
      '</div>' +
      '<label class="olms-switch">' +
      '<input type="checkbox" data-opt="' +
      escapeHtml(key) +
      '"' +
      (checked ? ' checked' : '') +
      ' />' +
      '<span class="olms-switch-track"></span>' +
      '</label>' +
      '</div>'
    );
  }

  function renderDrawerContent(drawer) {
    var o = state.options;
    var bodyHtml = '';

    if (state.drawerTab === 'general') {
      bodyHtml =
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Appearance & Dark Mode</h4>' +
        switchHtml('dark_mode', 'Dark Mode', 'Force dark theme across all Canvas pages', o.dark_mode) +
        switchHtml('device_dark', 'Follow macOS Appearance', 'Automatically match system Light/Dark mode', o.device_dark) +
        switchHtml('auto_dark', 'Scheduled Dark Mode', 'Enable dark mode automatically at night', o.auto_dark) +
        (o.auto_dark
          ? '<div class="olms-dr-row"><span class="olms-dr-label">Schedule</span>' +
            '<div style="display:flex;gap:6px;align-items:center">' +
            '<input type="time" id="olms-sched-start" class="olms-dr-input" style="width:105px!important" value="' +
            escapeHtml(o.auto_dark_start.hour + ':' + o.auto_dark_start.minute) +
            '"/>' +
            '<span>to</span>' +
            '<input type="time" id="olms-sched-end" class="olms-dr-input" style="width:105px!important" value="' +
            escapeHtml(o.auto_dark_end.hour + ':' + o.auto_dark_end.minute) +
            '"/>' +
            '</div></div>'
          : '') +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Tasks Wheel & Assignment Tracker</h4>' +
        switchHtml('tasks_wheel', 'Enable Tasks Wheel Sidebar', 'Interactive task tracker & completion wheel', o.tasks_wheel) +
        switchHtml('show_rings', 'Concentric Subject Rings', 'Show color-coded progress ring for each course', o.show_rings) +
        switchHtml('show_all_courses_in_wheel', 'Show All Dashboard Subjects', 'Include subjects with 0 due tasks in the wheel', o.show_all_courses_in_wheel) +
        switchHtml('show_overdue_in_wheel', 'Include Overdue Tasks', 'Surface past-due unsubmitted tasks in Open tab', o.show_overdue_in_wheel) +
        switchHtml('show_date_headings', 'Group by Date Headings', 'Show Overdue, Today, Tomorrow, and date groups', o.show_date_headings) +
        switchHtml('hover_preview', 'Hover Assignment Previews', 'Preview assignment instructions on hover', o.hover_preview) +
        switchHtml('todo_hr24', '24-Hour Clock', 'Format due times in 24-hour format', o.todo_hr24) +
        switchHtml('show_confetti', 'Completion Confetti', 'Celebrate when checking off tasks', o.show_confetti) +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Dashboard Cards & Tools</h4>' +
        switchHtml('assignments_due', 'Card Assignments Due', 'Show upcoming tasks right under each course card', o.assignments_due) +
        (o.assignments_due
          ? '<div class="olms-dr-row"><span class="olms-dr-label">Max items per card</span>' +
            '<div class="olms-dr-range-row" style="width:150px">' +
            '<input type="range" min="1" max="8" id="olms-num-assign" value="' +
            escapeHtml(o.num_assignments) +
            '"/><strong id="olms-num-assign-val">' +
            escapeHtml(o.num_assignments) +
            '</strong></div></div>' +
            switchHtml('relative_dues', 'Relative Due Times', 'Show "in 2d" instead of date on cards', o.relative_dues) +
            switchHtml('card_overdues', 'Show Overdue on Cards', 'Include overdue tasks on course cards', o.card_overdues) +
            switchHtml('hide_completed_cards', 'Hide Completed on Cards', 'Hide submitted assignments from card list', o.hide_completed_cards)
          : '') +
        switchHtml('dashboard_grades', 'Dashboard Grade Badges', 'Show current percentage pill on each course card', o.dashboard_grades) +
        (o.dashboard_grades
          ? switchHtml('grade_hover', 'Reveal Grades on Hover Only', 'Keep grades private until you hover a card', o.grade_hover)
          : '') +
        switchHtml('gpa_calc', 'GPA Calculator', 'Show interactive Unweighted/Weighted/Cumulative GPA card', o.gpa_calc) +
        (o.gpa_calc
          ? switchHtml('gpa_calc_weighted', 'Show Weighted GPA', 'Include Honors (+0.5) & AP/IB (+1.0) GPA', o.gpa_calc_weighted) +
            switchHtml('gpa_calc_cumulative', 'Show Cumulative GPA', 'Combine with prior credits & GPA', o.gpa_calc_cumulative)
          : '') +
        switchHtml('dashboard_notes', 'Dashboard Notes', 'Persistent scratchpad at the top of the dashboard', o.dashboard_notes) +
        switchHtml('remind', 'Due-Soon Reminders', 'Toast alerts for tasks due within 6 hours', o.remind) +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Layout & Visual Polish</h4>' +
        switchHtml('condensed_cards', 'Condensed Course Cards', 'Shorter card banners and cleaner headers', o.condensed_cards) +
        switchHtml('gradient_cards', 'Gradient Course Cards', 'Apply smooth HSL gradients to card headers', o.gradient_cards) +
        switchHtml('disable_color_overlay', 'Disable Card Color Overlay', 'Show crisp card cover images without tint', o.disable_color_overlay) +
        switchHtml('full_width', 'Full-Width Layout', 'Expand Canvas content to full window width', o.full_width) +
        switchHtml('remlogo', 'Hide Sidebar Logo', 'Remove top-left logo from navigation rail', o.remlogo) +
        switchHtml('hide_feedback', 'Hide Recent Feedback', 'Hide Recent Feedback in the right sidebar', o.hide_feedback) +
        switchHtml('tab_icons', 'Color-Coded Tab Icons', 'Tint browser favicon to match current course color', o.tab_icons) +
        '</div>';
    } else if (state.drawerTab === 'themes') {
      var darkPresetsHtml = Object.keys(DARK_PRESETS)
        .map(function (key) {
          var p = DARK_PRESETS[key];
          return (
            '<button type="button" class="olms-preset-btn" data-dark-preset="' +
            key +
            '">' +
            '<span>' +
            escapeHtml(p.name) +
            '</span>' +
            '<div class="olms-swatches">' +
            '<span class="olms-swatch" style="background:' +
            p.colors['background-0'] +
            '"></span>' +
            '<span class="olms-swatch" style="background:' +
            p.colors['background-1'] +
            '"></span>' +
            '<span class="olms-swatch" style="background:' +
            p.colors.sidebar +
            '"></span>' +
            '<span class="olms-swatch" style="background:' +
            p.colors.links +
            '"></span>' +
            '</div></button>'
          );
        })
        .join('');

      var palettesHtml = CARD_PALETTES.map(function (pal, idx) {
        return (
          '<button type="button" class="olms-preset-btn" data-card-palette="' +
          idx +
          '">' +
          '<span>' +
          escapeHtml(pal.name) +
          '</span>' +
          '<div class="olms-swatches">' +
          pal.colors
            .map(function (c) {
              return '<span class="olms-swatch" style="background:' + c + '"></span>';
            })
            .join('') +
          '</div></button>'
        );
      }).join('');

      var colorPickersHtml = Object.keys(o.dark_preset)
        .map(function (k) {
          return (
            '<label class="olms-color-item">' +
            '<span>' +
            escapeHtml(k) +
            '</span>' +
            '<input type="color" data-dark-color="' +
            escapeHtml(k) +
            '" value="' +
            escapeHtml(o.dark_preset[k]) +
            '" />' +
            '</label>'
          );
        })
        .join('');

      var fontOpts = FONT_PRESETS.map(function (f) {
        var sel = o.custom_font && o.custom_font.id === f.id ? ' selected' : '';
        return '<option value="' + f.id + '"' + sel + '>' + escapeHtml(f.name) + '</option>';
      }).join('');

      bodyHtml =
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Dark Mode Presets</h4>' +
        '<div class="olms-preset-grid">' +
        darkPresetsHtml +
        '</div>' +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Dashboard & Wheel Color Palettes</h4>' +
        '<div class="olms-preset-grid">' +
        palettesHtml +
        '</div>' +
        (o.previous_colors
          ? '<button type="button" class="olms-btn" id="olms-revert-colors" style="margin-top:8px;width:100%">Revert Previous Card Colors</button>'
          : '') +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Custom Font</h4>' +
        '<select class="olms-dr-select" id="olms-font-select">' +
        fontOpts +
        '</select>' +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Fine-Tune Dark Theme Colors</h4>' +
        '<div class="olms-color-grid">' +
        colorPickersHtml +
        '</div>' +
        '<button type="button" class="olms-btn" id="olms-run-fixer" style="margin-top:10px;width:100%">Run Dark Mode Fixer on This Page</button>' +
        '</div>';
    } else if (state.drawerTab === 'cards') {
      var cardsHtml =
        state.courses.length === 0
          ? '<div style="font-size:13px;opacity:0.75">No courses loaded yet. Create or enroll in a course to customize its dashboard card and wheel color.</div>'
          : state.courses
              .map(function (c) {
                var cc = o.custom_cards[c.id] || {};
                return (
                  '<div class="olms-card-edit-item" data-edit-cid="' +
                  escapeHtml(c.id) +
                  '">' +
                  '<div class="olms-card-edit-top">' +
                  '<span style="display:flex;align-items:center;gap:7px;overflow:hidden">' +
                  '<input type="color" data-card-color="' +
                  escapeHtml(c.id) +
                  '" value="' +
                  escapeHtml(rgbToHex(c.color) || '#56caf0') +
                  '" style="width:26px!important;height:22px!important;padding:0!important;border:none!important;cursor:pointer"/>' +
                  '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
                  escapeHtml(c.originalName) +
                  '</span></span>' +
                  '<label style="font-size:11.5px;display:flex;align-items:center;gap:4px;cursor:pointer">' +
                  '<input type="checkbox" data-card-field="hidden"' +
                  (cc.hidden ? ' checked' : '') +
                  '/> Hide</label>' +
                  '</div>' +
                  '<input class="olms-dr-input" type="text" data-card-field="name" placeholder="Custom course name" value="' +
                  escapeHtml(cc.name || '') +
                  '"/>' +
                  '<input class="olms-dr-input" type="text" data-card-field="code" placeholder="Custom subtitle / code" value="' +
                  escapeHtml(cc.code || '') +
                  '"/>' +
                  '<input class="olms-dr-input" type="url" data-card-field="img" placeholder="Custom banner image URL (https://…)" value="' +
                  escapeHtml(cc.img || '') +
                  '"/>' +
                  '</div>'
                );
              })
              .join('');

      bodyHtml =
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Per-Course Card & Ring Customization</h4>' +
        cardsHtml +
        '</div>';
    } else {
      bodyHtml =
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Custom CSS</h4>' +
        '<textarea class="olms-dr-textarea" id="olms-custom-css" placeholder="/* Add custom CSS rules here */">' +
        escapeHtml(o.custom_styles || '') +
        '</textarea>' +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Export / Import Settings</h4>' +
        '<textarea class="olms-dr-textarea" id="olms-io-json" placeholder="Paste exported JSON here to import…"></textarea>' +
        '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button type="button" class="olms-btn" id="olms-export-btn" style="flex:1">Export JSON</button>' +
        '<button type="button" class="olms-btn olms-btn-primary" id="olms-import-btn" style="flex:1">Import JSON</button>' +
        '</div>' +
        '</div>' +
        '<div class="olms-dr-section">' +
        '<h4 class="olms-dr-section-title">Reset</h4>' +
        '<button type="button" class="olms-btn" id="olms-reset-btn" style="width:100%;color:var(--olms-danger)!important">Reset All Better Canvas Settings</button>' +
        '</div>';
    }

    drawer.innerHTML =
      '<div class="olms-dr-header">' +
      '<h3 class="olms-dr-title">Better Canvas <span class="olms-dr-badge">OpenLMS</span></h3>' +
      '<button type="button" class="olms-dr-close" id="olms-dr-close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<div class="olms-dr-tabs">' +
      [
        ['general', 'General'],
        ['themes', 'Themes'],
        ['cards', 'Cards'],
        ['advanced', 'Advanced'],
      ]
        .map(function (t) {
          return (
            '<button type="button" class="olms-dr-tab' +
            (state.drawerTab === t[0] ? ' active' : '') +
            '" data-dr-tab="' +
            t[0] +
            '">' +
            t[1] +
            '</button>'
          );
        })
        .join('') +
      '</div>' +
      '<div class="olms-dr-body">' +
      bodyHtml +
      '</div>';

    bindDrawerEvents(drawer);
  }

  function bindDrawerEvents(drawer) {
    drawer.querySelector('#olms-dr-close').addEventListener('click', closeDrawer);

    drawer.querySelectorAll('[data-dr-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.drawerTab = btn.getAttribute('data-dr-tab');
        renderDrawerContent(drawer);
      });
    });

    // Boolean option toggles
    drawer.querySelectorAll('input[data-opt]').forEach(function (cb) {
      cb.addEventListener('change', function () {
        var key = cb.getAttribute('data-opt');
        var patch = {};
        patch[key] = cb.checked;
        if (key === 'dark_mode' && cb.checked) {
          patch.device_dark = false;
          patch.auto_dark = false;
        }
        saveOptions(patch);
        renderDrawerContent(drawer);
      });
    });

    // Schedule inputs
    var schedStart = drawer.querySelector('#olms-sched-start');
    var schedEnd = drawer.querySelector('#olms-sched-end');
    if (schedStart) {
      schedStart.addEventListener('change', function () {
        var parts = schedStart.value.split(':');
        saveOptions({ auto_dark_start: { hour: parts[0], minute: parts[1] } });
      });
    }
    if (schedEnd) {
      schedEnd.addEventListener('change', function () {
        var parts = schedEnd.value.split(':');
        saveOptions({ auto_dark_end: { hour: parts[0], minute: parts[1] } });
      });
    }

    // Num assignments slider
    var numSlider = drawer.querySelector('#olms-num-assign');
    if (numSlider) {
      numSlider.addEventListener('input', function () {
        var v = parseInt(numSlider.value, 10);
        var valEl = drawer.querySelector('#olms-num-assign-val');
        if (valEl) valEl.textContent = String(v);
        saveOptions({ num_assignments: v });
      });
    }

    // Dark presets
    drawer.querySelectorAll('[data-dark-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.getAttribute('data-dark-preset');
        var preset = DARK_PRESETS[k];
        if (!preset) return;
        saveOptions({
          dark_mode: true,
          device_dark: false,
          auto_dark: false,
          dark_preset: Object.assign({}, preset.colors),
        });
        renderDrawerContent(drawer);
      });
    });

    // Dark color pickers
    drawer.querySelectorAll('[data-dark-color]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var key = inp.getAttribute('data-dark-color');
        var next = Object.assign({}, state.options.dark_preset);
        next[key] = inp.value;
        saveOptions({ dark_preset: next, dark_mode: true, device_dark: false });
      });
    });

    // Card palettes
    drawer.querySelectorAll('[data-card-palette]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = parseInt(btn.getAttribute('data-card-palette'), 10);
        var pal = CARD_PALETTES[idx];
        if (pal) {
          applyCardPalette(pal.colors).then(function () {
            renderDrawerContent(drawer);
          });
        }
      });
    });

    var revertBtn = drawer.querySelector('#olms-revert-colors');
    if (revertBtn) {
      revertBtn.addEventListener('click', function () {
        revertCardColors().then(function () {
          renderDrawerContent(drawer);
        });
      });
    }

    // Font selector
    var fontSel = drawer.querySelector('#olms-font-select');
    if (fontSel) {
      fontSel.addEventListener('change', function () {
        var preset = FONT_PRESETS.find(function (f) {
          return f.id === fontSel.value;
        });
        if (preset) saveOptions({ custom_font: preset });
      });
    }

    // Dark mode fixer
    var fixerBtn = drawer.querySelector('#olms-run-fixer');
    if (fixerBtn) {
      fixerBtn.addEventListener('click', function () {
        var count = runDarkModeFixer();
        var list = state.options.dark_mode_fix.slice();
        if (list.indexOf(window.location.pathname) === -1) {
          list.push(window.location.pathname);
          saveOptions({ dark_mode_fix: list });
        }
        fixerBtn.textContent = 'Fixed ' + count + ' elements on this page';
      });
    }

    // Per-card customization
    drawer.querySelectorAll('.olms-card-edit-item').forEach(function (itemEl) {
      var cid = itemEl.getAttribute('data-edit-cid');
      itemEl.querySelectorAll('[data-card-field]').forEach(function (ctrl) {
        var evt = ctrl.type === 'checkbox' ? 'change' : 'input';
        ctrl.addEventListener(evt, function () {
          var field = ctrl.getAttribute('data-card-field');
          var val = ctrl.type === 'checkbox' ? ctrl.checked : ctrl.value;
          var next = Object.assign({}, state.options.custom_cards);
          next[cid] = Object.assign({}, next[cid] || {}, { [field]: val });
          saveOptions({ custom_cards: next });
          if (state.courseById[cid] && field === 'name') {
            state.courseById[cid].name = val || state.courseById[cid].originalName;
          }
          applyCardCustomizations();
          renderTasksWheel();
        });
      });

      var colorPicker = itemEl.querySelector('[data-card-color]');
      if (colorPicker) {
        colorPicker.addEventListener('change', function () {
          var hex = colorPicker.value;
          if (state.courseById[cid]) state.courseById[cid].color = hex;
          document.querySelectorAll('.ic-DashboardCard').forEach(function (card) {
            if (extractCardCourseId(card) !== String(cid)) return;
            var hero = card.querySelector('.ic-DashboardCard__header_hero');
            var title = card.querySelector('.ic-DashboardCard__header-title span');
            if (hero) hero.style.backgroundColor = hex;
            if (title) title.style.color = hex;
          });
          apiRequest('/api/v1/users/self/colors/course_' + cid, {
            method: 'PUT',
            body: { hexcode: hex },
          }).catch(function () {});
          applyCardCustomizations();
          renderTasksWheel();
        });
      }
    });

    // Custom CSS
    var cssArea = drawer.querySelector('#olms-custom-css');
    if (cssArea) {
      cssArea.addEventListener('input', function () {
        saveOptions({ custom_styles: cssArea.value });
      });
    }

    // Export / Import / Reset
    var expBtn = drawer.querySelector('#olms-export-btn');
    var impBtn = drawer.querySelector('#olms-import-btn');
    var ioArea = drawer.querySelector('#olms-io-json');
    var resetBtn = drawer.querySelector('#olms-reset-btn');

    if (expBtn && ioArea) {
      expBtn.addEventListener('click', function () {
        ioArea.value = JSON.stringify(state.options, null, 2);
        ioArea.select();
      });
    }
    if (impBtn && ioArea) {
      impBtn.addEventListener('click', function () {
        try {
          var parsed = JSON.parse(ioArea.value);
          saveOptions(parsed);
          renderDrawerContent(drawer);
        } catch (e) {
          ioArea.value = 'Invalid JSON: ' + e.message;
        }
      });
    }
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        state.options = deepMergeOptions(DEFAULT_OPTIONS, {});
        saveOptions(state.options);
        renderDrawerContent(drawer);
      });
    }
  }

  // --------------------------------------------------------------------------
  // 11. Bootstrap & Live DOM Observers
  // --------------------------------------------------------------------------
  function onAllDashboardEnhancements() {
    if (!isDashboardPage()) return;
    applyCardCustomizations();
    renderDashboardGrades();
    renderCardAssignments();
    renderDashboardNotes();
    renderGpaCalculator();
  }

  function bootstrap() {
    // Only run inside Canvas application pages
    if (!document.getElementById('application')) return;

    applyThemeAndAesthetics();
    injectNavButton();

    // React to system dark mode changes live
    if (systemDarkMql && systemDarkMql.addEventListener) {
      systemDarkMql.addEventListener('change', function () {
        applyThemeAndAesthetics();
        renderTasksWheel();
      });
    }

    // Scheduled auto-dark checker
    setInterval(function () {
      if (state.options.auto_dark) applyThemeAndAesthetics();
    }, 60000);

    // Close course dropdown on outside click
    document.addEventListener('click', function () {
      if (state.wheelDropdownOpen) {
        state.wheelDropdownOpen = false;
        var menu = document.querySelector('#olms-tasks-root .olms-tw-dropdown-menu');
        if (menu) menu.classList.remove('open');
      }
    });

    // Keyboard shortcuts: Cmd/Ctrl+, opens settings; Escape closes drawer
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        var tag = document.activeElement && document.activeElement.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        e.preventDefault();
        if (state.drawerOpen) closeDrawer();
        else openDrawer();
      } else if (e.key === 'Escape' && state.drawerOpen) {
        closeDrawer();
      }
    });

    // Subscribe to live option updates
    onOptionsChanged(function (patch) {
      applyThemeAndAesthetics();
      renderTasksWheel();
      onAllDashboardEnhancements();
      checkDueSoonReminders();
      if (patch && ('show_overdue_in_wheel' in patch || 'wheel_period' in patch)) {
        loadTasksForPeriod();
      }
    });

    // Observe dynamic Canvas React dashboard / sidebar rendering
    var debounceTimer = null;
    var observer = new MutationObserver(function () {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(function () {
        injectNavButton();
        if (document.getElementById('right-side') && !document.getElementById('olms-tasks-root') && state.options.tasks_wheel) {
          renderTasksWheel();
        }
        onAllDashboardEnhancements();
      }, 150);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Initial async data load
    pullOptionsFromCanvas()
      .then(loadCoursesAndMetadata)
      .then(function () {
        onAllDashboardEnhancements();
        if (document.getElementById('right-side') || isDashboardPage() || getCoursePageId()) {
          return loadTasksForPeriod();
        }
      });

    // Expose public API for Electron menu & console debugging
    rootScope.OpenLMSBetterCanvas = {
      openSettings: function (tab) {
        openDrawer(tab);
      },
      closeSettings: closeDrawer,
      toggleDarkMode: function () {
        var next = !isDarkActive();
        saveOptions({ dark_mode: next, device_dark: false, auto_dark: false });
        if (state.drawerOpen) {
          var dr = document.getElementById('olms-bc-drawer');
          if (dr) renderDrawerContent(dr);
        }
      },
      refreshTasks: loadTasksForPeriod,
      getOptions: function () {
        return Object.assign({}, state.options);
      },
      setOptions: function (patch) {
        saveOptions(patch);
        if (state.drawerOpen) {
          var dr = document.getElementById('olms-bc-drawer');
          if (dr) renderDrawerContent(dr);
        }
      },
      _core: coreExports,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})(typeof window !== 'undefined' ? window : globalThis);
