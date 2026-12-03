/*
 * Action keys from an overlay's manifest, shared by its page in My overlays (where they act on the preview),
 * the Library's and the AI Studio's previews, and the live control pages /c/:id and /control (where they act on
 * the overlay running in OBS). Styled by actions.css as one controller everywhere: raised keys with a round cap,
 * primary keys in four fixed colours in the order they are declared, steppers, a segmented switch for short
 * choices, and danger keys behind a striped guard.
 *
 * Actions change the overlay while it runs: { name, label, group?, style?: primary|secondary|danger,
 * confirm?: true|text, wide?, input?: { type: number|text|select, label, default, min?, max?, step?, options? } }.
 */
(function () {
  var SVG = 'http://www.w3.org/2000/svg';
  var PAD = '<path d="M6 11h4M8 9v4M15 12h.01M18 10h.01"/><path d="M17.3 5H6.7a4 4 0 0 0-3.98 3.59l-.61 6.1A2.5 2.5 0 0 0 6.5 17l1.9-2h7.2l1.9 2a2.5 2.5 0 0 0 4.39-2.31l-.61-6.1A4 4 0 0 0 17.3 5z"/>';

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  // A stroke icon from our own markup only (never from an overlay).
  function icon(paths, size) {
    var s = document.createElementNS(SVG, 'svg');
    s.setAttribute('width', size || 16); s.setAttribute('height', size || 16);
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = paths;
    return s;
  }
  // The controller mark on every control panel.
  function padIcon(size) {
    var s = icon(PAD, size || 20);
    s.classList.add('pad-icon');
    return s;
  }

  // The manifest an overlay describes itself with, from its HTML: { properties, actions, sound }. Overlays from
  // before the rename list their properties under "settings". sound says whether it can play any.
  function manifestOf(html) {
    var m = new DOMParser().parseFromString(html || '', 'text/html').getElementById('overlaify-manifest');
    try { m = m && JSON.parse(m.textContent); } catch (e) { m = null; }
    if (!m || typeof m !== 'object') return null;
    if (!('properties' in m) && 'settings' in m) m.properties = m.settings;
    m.sound = /Overlaify\.chime\s*\(|new\s+Audio\s*\(|<audio[\s>]|AudioContext|speechSynthesis/.test(html || '');
    return m;
  }

  // Options are plain values or { value, label }.
  function optionsOf(list) {
    return (list || []).map(function (o) {
      return o && typeof o === 'object' ? { value: String(o.value), label: String(o.label == null ? o.value : o.label) } : { value: String(o), label: String(o) };
    });
  }

  // Items with a group go under its heading, in the order the groups first appear.
  function grouped(list) {
    var out = [], by = {};
    list.forEach(function (x) {
      var g = x.group ? String(x.group) : '';
      if (!by[g]) out.push(by[g] = { name: g, items: [] });
      by[g].items.push(x);
    });
    return out;
  }

  // The key's cap: a sign for the common verbs, else the label's first letter, like a controller's face buttons.
  var GLYPHS = [
    [/\b(reset|clear|restart|again|undo)\b/, '↺'],
    [/\b(pause|stop|freeze|hold)\b/, '❚❚'],
    [/\b(start|play|resume|go|begin|run)\b/, '▶'],
    [/^\+|\b(add|plus|more|increase|inc|up)\b/, '+'],
    [/^[−-]|\b(minus|remove|less|decrease|dec|down|subtract)\b/, '−'],
    [/\b(next|skip|forward)\b/, '»'],
    [/\b(prev|previous|back)\b/, '«'],
    [/\b(send|say|message|post|announce)\b/, '➤'],
    [/\b(lap|round|loop|cycle|shuffle|roll)\b/, '⟳'],
    [/\b(win|winner|boss|star|celebrate|party|cheer|hype)\b/, '★']
  ];
  function glyph(a) {
    var words = ((a.label || '') + ' ' + String(a.name || '').replace(/[_-]+/g, ' ')).toLowerCase();
    for (var i = 0; i < GLYPHS.length; i++) if (GLYPHS[i][0].test(words)) return GLYPHS[i][1];
    var ch = String(a.label || a.name || '?').replace(/^[^0-9a-z]+/i, '').charAt(0);
    return (ch || '•').toUpperCase();
  }

  // A raised key: its cap and label. color is 1–4 for primary keys, else its style.
  function key(box, a, color) {
    var cls = 'test k ' + (a.style === 'secondary' ? 'ks' : a.style === 'danger' ? 'kd' : 'k' + color);
    var b = box.appendChild(el('button', cls));
    b.type = 'button';
    var cap = b.appendChild(el('span', 'g'));
    cap.setAttribute('aria-hidden', 'true');
    cap.textContent = glyph(a);
    b.appendChild(el('span', 'l', a.label || a.name));
    b.title = a.label || a.name;
    return b;
  }
  function setLabel(b, text) { b.querySelector('.l').textContent = text; }

  // A short choice (up to 5 options) is a switch whose options send at once; a longer one a menu and a key.
  function segmented(spec) {
    var opts = optionsOf(spec.options);
    return opts.length >= 2 && opts.length <= 5 && opts.every(function (o) { return o.label.length <= 14; });
  }

  function stepper(row, input, spec) {
    var step = Number(spec.step) || 1, box = row.appendChild(el('span', 'stepper'));
    var bump = function (d) {
      var n = (Number(input.value) || 0) + d * step;
      if (spec.min != null) n = Math.max(Number(spec.min), n);
      if (spec.max != null) n = Math.min(Number(spec.max), n);
      input.value = String(Math.round(n * 1e6) / 1e6);
    };
    var minus = box.appendChild(el('button', null, '−'));
    box.appendChild(input);
    var plus = box.appendChild(el('button', null, '+'));
    [[minus, -1], [plus, 1]].forEach(function (p) {
      p[0].type = 'button'; p[0].tabIndex = -1;
      p[0].setAttribute('aria-label', (p[1] < 0 ? 'Less ' : 'More ') + (spec.label || ''));
      p[0].onclick = function () { bump(p[1]); };
    });
  }

  function actionInput(row, a) {
    var spec = a.input, input;
    if (spec.type === 'select') {
      input = el('select');
      optionsOf(spec.options).forEach(function (o) { input.appendChild(el('option', null, o.label)).value = o.value; });
      if (spec.default != null) input.value = String(spec.default);
      row.appendChild(input);
    } else {
      input = el('input');
      input.type = 'text'; input.value = spec.default == null ? '' : spec.default;
      input.autocomplete = 'off'; input.spellcheck = false;
      if (spec.type !== 'number') {
        input.className = 'txt';
        input.placeholder = spec.label || '';
        row.appendChild(input);
      } else {
        input.inputMode = 'decimal';
        // Number inputs with a step get − and + around them, kept within min and max.
        if (spec.step == null) row.appendChild(input); else stepper(row, input, spec);
      }
    }
    input.setAttribute('aria-label', spec.label || a.name);
    input.title = spec.label || '';
    return input;
  }

  // Keys that ask to confirm: held for a second with a pointer (a bar fills along the key), or pressed twice
  // within 3 s from the keyboard, where holding is awkward.
  var HOLD = 1000;
  function confirming(b, a, fire) {
    var label = a.label || a.name, armed = null, held = null, usedPointer = false;
    var ask = typeof a.confirm === 'string' ? a.confirm : 'Press again';
    b.classList.add('hold');
    b.title = 'Hold to ' + label.toLowerCase();
    b.appendChild(el('span', 'fill')).setAttribute('aria-hidden', 'true');
    function stop() {
      clearTimeout(held); held = null;
      b.classList.remove('holding');
      setLabel(b, label);
    }
    b.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      usedPointer = true;
      b.classList.add('holding');
      setLabel(b, 'Keep holding…');
      held = setTimeout(function () { stop(); fire(); }, HOLD);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (t) { b.addEventListener(t, function () { if (held) stop(); }); });
    b.addEventListener('contextmenu', function (e) { if (held) e.preventDefault(); });
    b.addEventListener('click', function (e) {
      if (usedPointer && e.detail) { usedPointer = false; return; }
      if (!armed) {
        b.classList.add('armed');
        setLabel(b, ask);
        armed = setTimeout(disarm, 3000);
        return;
      }
      disarm();
      fire();
    });
    function disarm() {
      clearTimeout(armed); armed = null;
      b.classList.remove('armed');
      setLabel(b, label);
    }
  }

  function action(box, a, send, color) {
    var seg = a.input && a.input.type === 'select' && segmented(a.input);
    var row = box.appendChild(el('div', 'act' + (a.input || a.wide ? ' wide' : '') + (seg ? ' seg' : '') + (a.style === 'danger' ? ' guard' : '')));
    if (seg) return switchRow(row, a, send);
    var b = key(row, a, color);
    var input = a.input ? actionInput(row, a) : null;
    // The input sits before the key it goes with, like "− 5 +  Add".
    if (input) row.appendChild(b);
    function fire() {
      send(a.name, input ? (a.input.type === 'number' ? Number(input.value) || 0 : input.value) : undefined, a);
      flash(b);
    }
    if (input && input.tagName === 'INPUT') input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); b.click(); }
    });
    if (a.confirm) confirming(b, a, fire); else b.onclick = fire;
  }

  // A pressed key stays lit for a moment, so a press from a phone is easy to see.
  function flash(b) {
    b.classList.remove('sent');
    void b.offsetWidth;
    b.classList.add('sent');
    setTimeout(function () { b.classList.remove('sent'); }, 600);
  }

  function switchRow(row, a, send) {
    var spec = a.input;
    row.appendChild(el('span', 'seg-l', a.label || a.name));
    var box = row.appendChild(el('div', 'switch'));
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', a.label || a.name);
    var current = spec.default == null ? null : String(spec.default);
    optionsOf(spec.options).forEach(function (o) {
      var b = box.appendChild(el('button', 'opt' + (o.value === current ? ' on' : ''), o.label));
      b.type = 'button';
      b.setAttribute('aria-pressed', o.value === current ? 'true' : 'false');
      b.onclick = function () {
        box.querySelectorAll('.opt').forEach(function (x) { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
        b.classList.add('on');
        b.setAttribute('aria-pressed', 'true');
        send(a.name, o.value, a);
      };
    });
  }

  // Appends the keys for `actions` to box, grouped; send(name, value, action) runs when one is pressed.
  function renderKeys(box, actions, send) {
    var color = 0;
    grouped((actions || []).filter(function (a) { return a && a.name; })).forEach(function (g) {
      if (g.name) box.appendChild(el('h3', null, g.name));
      var keys = box.appendChild(el('div', 'keys'));
      g.items.forEach(function (a) {
        var primary = a.style !== 'secondary' && a.style !== 'danger' && !(a.input && a.input.type === 'select' && segmented(a.input));
        action(keys, a, send, primary ? (color++ % 4) + 1 : 0);
      });
    });
  }

  window.OverlayActions = { manifestOf: manifestOf, optionsOf: optionsOf, grouped: grouped, renderKeys: renderKeys, padIcon: padIcon };
})();
