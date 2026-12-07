/* OpenLMS Better Canvas — Early Paint Bootstrap
 * Runs synchronously in <head> before first paint to prevent dark-mode flicker
 * and apply layout/aesthetic flags from localStorage.
 */
(function () {
  var STORAGE_KEY = 'openlms_better_canvas_v1';
  var DEFAULT_DARK_PRESET = {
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
  };

  function isWithinSchedule(start, end) {
    if (!start || !end) return false;
    var now = new Date();
    var mins = now.getHours() * 60 + now.getMinutes();
    var s = parseInt(start.hour, 10) * 60 + parseInt(start.minute, 10);
    var e = parseInt(end.hour, 10) * 60 + parseInt(end.minute, 10);
    if (isNaN(s) || isNaN(e)) return false;
    if (s <= e) return mins >= s && mins <= e;
    return mins >= s || mins <= e;
  }

  try {
    var raw = window.localStorage.getItem(STORAGE_KEY);
    var cfg = raw ? JSON.parse(raw) : {};
    var root = document.documentElement;

    var deviceDark =
      cfg.device_dark !== undefined ? !!cfg.device_dark : true;
    var darkMode = !!cfg.dark_mode;
    var autoDark = !!cfg.auto_dark;

    var shouldBeDark = false;
    if (autoDark) {
      shouldBeDark = isWithinSchedule(cfg.auto_dark_start, cfg.auto_dark_end);
    } else if (darkMode) {
      shouldBeDark = true;
    } else if (
      deviceDark &&
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: dark)').matches
    ) {
      shouldBeDark = true;
    }

    var preset = Object.assign({}, DEFAULT_DARK_PRESET, cfg.dark_preset || {});
    Object.keys(preset).forEach(function (k) {
      root.style.setProperty('--olms-' + k, preset[k]);
    });

    if (shouldBeDark) {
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
      if (cfg[pair[0]]) root.setAttribute(pair[1], 'true');
    });
  } catch (e) {
    // Ignore storage errors in restricted contexts
  }
})();
