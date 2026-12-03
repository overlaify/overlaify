/*
 * The form for an overlay's properties, shared by its page in My overlays and the Studio.
 * Load after actions.js.
 */
(function () {
  var optionsOf = window.OverlayActions.optionsOf, grouped = window.OverlayActions.grouped;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // Properties are the overlay's starting state: { key, label, type: text|number|color|toggle|select|segmented|range,
  // default, desc?, group?, options? (select, segmented), min/max/step/unit? (range), swatches? (color) }. They come from its manifest, else (older library copies) from the catalog's params.
  // An empty field means the default; values are saved as strings, which the overlay reads with Overlaify.param().
  var SOUND = [
    { key: 'volume', label: 'Volume', type: 'range', min: 0, max: 1, step: 0.05, default: 0.25, group: 'Sound' },
    { key: 'mute', label: 'Mute sounds', type: 'toggle', default: false, group: 'Sound' }
  ];
  // Volume and Mute only show for overlays that can play sound (manifest.sound, set by manifestOf and the API).
  function listFor(manifest, libParams, config) {
    var silent = !!manifest && manifest.sound === false;
    var list = manifest && Array.isArray(manifest.properties)
      ? manifest.properties.filter(function (s) { return s && s.key; }).concat(silent ? [] : SOUND)
      : libParams.map(function (p) {
        var ph = p.example || ''; try { ph = decodeURIComponent(ph); } catch (e) {}
        return { key: p.name, label: p.name, type: 'text', placeholder: ph, desc: (p.desc || '').replace(/\s*\(URL-encode[^)]*\)/, '') };
      });
    // Anything else already saved on it stays editable. The channel is the profile's.
    Object.keys(config).forEach(function (k) {
      if (k !== 'channel' && !(silent && (k === 'volume' || k === 'mute')) && !list.some(function (s) { return s.key === k; })) list.push({ key: k, label: k, type: 'text' });
    });
    return list;
  }

  // Draws the form into box. onChange(config) runs with the new values on every edit; saving is up to the page.
  // emptyText, if any, shows when there are no properties.
  function render(box, properties, config, onChange, emptyText) {
    var current = config;
    var HEX = /^#[0-9a-f]{6}$/i;
    var uid = 0;
    function field(s) {
      var row = el('div', 'set');
      var lab = row.appendChild(el('label'));
      lab.appendChild(el('span', null, s.label || s.key));
      if (s.desc) lab.appendChild(el('small', null, s.desc));
      var ctl = row.appendChild(el('div', 'ctl'));
      var v = current[s.key] || '', def = s.default == null ? '' : String(s.default), i;
      // Custom controls keep their value in a hidden input; matching the default saves nothing.
      function hidden() {
        i = ctl.appendChild(el('input'));
        i.type = 'hidden'; i.value = v;
      }
      function set(value) {
        i.value = value === def ? '' : value;
        i.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (s.type === 'toggle') {
        i = ctl.appendChild(el('button', 'sw'));
        i.type = 'button'; i.setAttribute('role', 'switch');
        var paint = function () { i.setAttribute('aria-checked', String(i.value ? i.value === '1' : !!s.default)); };
        i.value = v; paint();
        i.onclick = function () {
          var on = i.getAttribute('aria-checked') !== 'true';
          i.value = on === !!s.default ? '' : on ? '1' : '0';
          paint(); i.dispatchEvent(new Event('input', { bubbles: true }));
        };
      } else if (s.type === 'select') {
        i = ctl.appendChild(el('select'));
        var opts = optionsOf(s.options);
        if (!opts.some(function (o) { return o.value === def; })) i.appendChild(el('option', null, 'Default' + (def ? ' (' + def + ')' : ''))).value = '';
        opts.forEach(function (o) { i.appendChild(el('option', null, o.value === def ? o.label + ' (default)' : o.label)).value = o.value === def ? '' : o.value; });
        i.value = v === def ? '' : v;
      } else if (s.type === 'segmented') {
        row.classList.add('stack');
        var seg = ctl.appendChild(el('div', 'seg'));
        seg.setAttribute('role', 'radiogroup');
        seg.setAttribute('aria-label', s.label || s.key);
        hidden();
        optionsOf(s.options).forEach(function (o) {
          var b = seg.appendChild(el('button', null, o.label));
          b.type = 'button'; b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', String(o.value === (v || def)));
          b.onclick = function () {
            seg.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-checked', String(x === b)); });
            set(o.value);
          };
        });
      } else if (s.type === 'range') {
        row.classList.add('stack');
        var min = Number(s.min) || 0, max = s.max == null ? 100 : Number(s.max), step = s.step == null ? 1 : Number(s.step);
        var out = row.insertBefore(el('output', 'out'), ctl);
        var slide = ctl.appendChild(el('input'));
        slide.type = 'range'; slide.min = min; slide.max = max; slide.step = step;
        slide.value = v || def || min;
        slide.setAttribute('aria-label', s.label || s.key);
        hidden();
        var show = function () { out.textContent = slide.value + (s.unit ? ' ' + s.unit : ''); };
        show();
        slide.oninput = function () { show(); set(slide.value); };
      } else {
        i = el('input');
        i.type = 'text'; i.value = v; i.placeholder = s.placeholder || def;
        i.autocomplete = 'off'; i.spellcheck = false;
        if (s.type === 'number') { i.inputMode = 'decimal'; i.className = 'num'; }
        if (s.type === 'color') {
          var pick = ctl.appendChild(el('input'));
          pick.type = 'color'; pick.value = HEX.test(v || def) ? v || def : '#ffffff';
          pick.setAttribute('aria-label', (s.label || s.key) + ' picker');
          pick.oninput = function () { i.value = pick.value; i.dispatchEvent(new Event('input', { bubbles: true })); };
          var marks = [];
          if (Array.isArray(s.swatches) && s.swatches.length) {
            row.classList.add('wide');
            var sw = row.appendChild(el('div', 'swatches'));
            s.swatches.filter(function (c) { return HEX.test(c); }).forEach(function (c) {
              var b = sw.appendChild(el('button'));
              b.type = 'button'; b.style.background = c; b.title = c; b.dataset.c = c.toLowerCase();
              b.setAttribute('aria-label', 'Use ' + c);
              b.onclick = function () { i.value = c; i.dispatchEvent(new Event('input', { bubbles: true })); };
              marks.push(b);
            });
          }
          var sync = function () {
            var c = (HEX.test(i.value) ? i.value : def).toLowerCase();
            pick.value = HEX.test(c) ? c : '#ffffff';
            marks.forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.c === c)); });
          };
          i.addEventListener('input', sync);
          sync();
        }
        ctl.appendChild(i);
      }
      i.id = 'set-' + (++uid);
      if (i.type !== 'hidden') lab.htmlFor = i.id;
      i.dataset.param = s.key;
      // Back to the default: clears the saved value.
      var rst = row.insertBefore(el('button', 'rst', '↺'), ctl);
      rst.type = 'button'; rst.title = 'Reset to default'; rst.setAttribute('aria-label', 'Reset ' + (s.label || s.key));
      rst.onclick = function () {
        i.value = '';
        i.dispatchEvent(new Event('input', { bubbles: true }));
        row.replaceWith(field(s));
      };
      row.classList.toggle('changed', !!v);
      i.addEventListener('input', function () { row.classList.toggle('changed', !!i.value.trim()); });
      return row;
    }
    box.innerHTML = '';
    // Properties with a group go under a collapsible heading.
    grouped(properties).forEach(function (g) {
      var parent = box;
      if (g.name) {
        parent = box.appendChild(el('details', 'grp'));
        parent.open = true;
        parent.appendChild(el('summary', null, g.name));
      }
      g.items.forEach(function (s) { parent.appendChild(field(s)); });
    });
    if (!properties.length && emptyText) box.appendChild(el('small', 'saved', emptyText));
    box.oninput = function (e) {
      if (!e.target.dataset.param) return;
      var next = Object.assign({}, current);
      box.querySelectorAll('[data-param]').forEach(function (x) { next[x.dataset.param] = x.value.trim(); });
      Object.keys(next).forEach(function (k) { if (!next[k]) delete next[k]; });
      current = next;
      onChange(next);
    };
  }

  window.OverlayProperties = { listFor: listFor, render: render };
})();
