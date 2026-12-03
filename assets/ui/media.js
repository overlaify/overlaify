/*
 * The Media panel, shared by Studio and My overlays: a tile per graphic the overlay's manifest declares (a background,
 * a mascot), showing its picture or, with none set, what the overlay draws there, and its name. A tile opens its dialog:
 * what it is, uploading or replacing its picture, its history, and (with onEdit) an AI edit of the drawing. Each
 * picture is a resource of the user's own with versions (src/lib/media.js), served to the overlay as its media.
 *
 *   var panel = OverlayMedia.mount(box, { onChange, toast, readOnly, previewUrl, onEdit });
 *   panel.load(projectId)   shows that project's media (null: nothing to show yet, with `emptyText`)
 * onChange() runs after every change, so the page can reload its preview. previewUrl() is the overlay's address
 * (/o/:id); with it, a slot with no picture shows what the overlay draws there. onEdit(slot, text) makes a new version
 * with the slot's drawing changed and resolves once it is saved.
 */
(function () {
  'use strict';
  var MAX_BYTES = 3 * 1024 * 1024, MAX_SIDE = 1920;
  var TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Scene backgrounds are shown at 1920 wide, so pictures are kept up to that, keeping transparency. A GIF stays as it
  // is: a canvas would stop its animation.
  function shrink(file) {
    if (file.type === 'image/gif') return Promise.resolve(file);
    return new Promise(function (resolve, reject) {
      var img = new Image(), src = URL.createObjectURL(file);
      img.onerror = function () { URL.revokeObjectURL(src); reject(new Error('Could not read that image.')); };
      img.onload = function () {
        URL.revokeObjectURL(src);
        var scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        if (scale === 1 && file.size <= MAX_BYTES) return resolve(file);
        var c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        c.toBlob(function (b) { b ? resolve(b) : reject(new Error('Could not read that image.')); }, 'image/webp', 0.9);
      };
      img.src = src;
    });
  }

  function upload(file) {
    if (TYPES.indexOf(file.type) === -1) return Promise.reject(new Error('Use a PNG, JPEG, WebP or GIF image.'));
    return shrink(file).then(function (blob) {
      if (blob.size > MAX_BYTES) throw new Error('That image is too big (3 MB at most).');
      return fetch('/api/asset', { method: 'PUT', headers: { 'content-type': blob.type, 'x-asset-name': encodeURIComponent(file.name || 'image') }, body: blob });
    }).then(answer);
  }

  function answer(r) {
    return r.json().catch(function () { return {}; }).then(function (d) {
      if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
      return d;
    });
  }

  var STAGE_W = 1920;
  function fitLive(thumb, frame) {
    // The frame's page is as tall as the box at that scale, so the slot view centers in what is seen.
    var fit = function () {
      var w = thumb.clientWidth, h = thumb.clientHeight;
      if (!w || !h) return;
      frame.style.height = Math.round(h * STAGE_W / w) + 'px';
      frame.style.transform = 'scale(' + w / STAGE_W + ')';
    };
    if (window.ResizeObserver) new ResizeObserver(fit).observe(thumb);
    requestAnimationFrame(fit);
  }

  function when(iso) {
    var d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function mount(box, opts) {
    opts = opts || {};
    var toast = opts.toast || function () {};
    var projectId = null, slots = [], busy = {}, turn = 0;

    function api(body) {
      var url = '/api/my/overlays/' + encodeURIComponent(projectId) + '/media';
      return fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then(answer);
    }

    function note(text) {
      box.innerHTML = '';
      box.appendChild(el('p', 'media-none', text));
    }

    function load(id, emptyText) {
      var t = ++turn;
      // Another overlay: its dialog closes. A new version of this one keeps it open, showing the new drawing.
      if (id !== projectId && dlg && dlg.classList.contains('open')) closeSlot();
      projectId = id;
      busy = {};
      viewKey = null;
      if (!id) return note(emptyText || 'Save this overlay to set its pictures.');
      note('Loading…');
      api().then(function (d) {
        if (t !== turn) return;
        slots = d.slots || [];
        render();
      }).catch(function () { if (t === turn) note('Could not load the media. Reload the page to try again.'); });
    }

    function change(key, body, done) {
      busy[key] = true;
      render();
      var pid = projectId, t = turn;
      return (body.then ? body : Promise.resolve(body))
        .then(function (b) { return api(b); })
        .then(function (d) {
          if (t !== turn || pid !== projectId) return;
          slots = d.slots || [];
          toast(done);
          if (opts.onChange) opts.onChange();
        })
        .catch(function (e) { toast(e instanceof TypeError ? 'Could not reach Overlaify. Please try again.' : e.message); })
        .then(function () { delete busy[key]; if (t === turn) render(); });
    }

    function pickFile(slot) {
      var input = el('input');
      input.type = 'file';
      input.accept = TYPES.join(',');
      input.onchange = function () {
        var f = input.files && input.files[0];
        if (!f) return;
        change(slot.key, upload(f).then(function (d) { return { key: slot.key, asset: d.id }; }),
          slot.label + ' updated. OBS shows it within seconds.');
      };
      input.click();
    }

    // The list shows each slot as its picture (or the overlay's own drawing) and its name; everything else about it
    // is in its dialog.
    function thumbOf(slot, cls) {
      var m = slot.media;
      var thumb = el('div', 'media-thumb' + (slot.transparent ? ' cutout' : '') + (cls ? ' ' + cls : ''));
      thumb.style.aspectRatio = (slot.aspect || '16:9').replace(':', ' / ');
      var url = opts.previewUrl && opts.previewUrl();
      if (m && m.url) {
        var img = thumb.appendChild(el('img'));
        img.src = m.url; img.alt = slot.label; img.loading = 'lazy';
      } else if (url) {
        // What the overlay draws in this slot now: the SDK shows just that drawing (?media_slot=key), laid out at
        // the overlay's real 1920 width and scaled down to the box.
        var live = thumb.appendChild(el('iframe', 'media-live'));
        live.src = url + (url.indexOf('?') === -1 ? '?' : '&') + 'mute=1&media_slot=' + encodeURIComponent(slot.key);
        live.setAttribute('sandbox', 'allow-scripts');
        live.setAttribute('tabindex', '-1');
        live.setAttribute('aria-hidden', 'true');
        live.setAttribute('loading', 'lazy');
        fitLive(thumb, live);
      } else {
        thumb.appendChild(el('span', 'media-empty', 'The overlay draws this itself.'));
      }
      return thumb;
    }

    function card(slot) {
      var c = el('button', 'media-card' + (busy[slot.key] ? ' busy' : ''));
      c.type = 'button';
      c.setAttribute('aria-label', 'Open ' + slot.label);
      c.appendChild(thumbOf(slot));
      c.appendChild(el('span', 'media-label', slot.label));
      c.onclick = function () { openSlot(slot.key); };
      return c;
    }

    /* ---------- the slot's dialog: what it is, its picture, its history and an AI edit of its drawing ---------- */
    var dlg = null, shown = null, viewKey = null;
    function slotByKey(key) { for (var i = 0; i < slots.length; i++) if (slots[i].key === key) return slots[i]; return null; }

    function openSlot(key) {
      if (!dlg) {
        dlg = el('div', 'login-modal media-dlg');
        dlg.innerHTML = '<form class="login-card media-dlg-card" role="dialog" aria-modal="true" aria-labelledby="mediaDlgTitle" novalidate>' +
          '<button class="x" type="button" aria-label="Close">×</button>' +
          '<h2 id="mediaDlgTitle"></h2><p class="media-meta"></p>' +
          '<div class="media-dlg-view"></div><p class="media-dlg-state"></p>' +
          '<div class="media-dlg-body"></div></form>';
        document.body.appendChild(dlg);
        dlg.addEventListener('click', function (e) {
          if (e.target === dlg || e.target.classList.contains('x') || e.target.hasAttribute('data-no')) closeSlot();
        });
        document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && dlg.classList.contains('open')) closeSlot(); });
        dlg.querySelector('form').onsubmit = function (e) { e.preventDefault(); applyEdit(); };
      }
      shown = key; viewKey = null;
      dlg._note = null;
      dlg.querySelector('.media-dlg-body').innerHTML = '';
      renderSlot();
      dlg.classList.add('open');
    }
    function closeSlot() { dlg.classList.remove('open'); shown = null; }

    function renderSlot() {
      if (!dlg || shown == null) return;
      var slot = slotByKey(shown);
      if (!slot) return closeSlot();
      var m = slot.media, isBusy = !!busy[slot.key];
      dlg.querySelector('h2').textContent = slot.label;

      var bits = [slot.type === 'video' ? 'Video' : 'Image', slot.aspect || null, slot.transparent ? 'transparent' : null];
      var meta = dlg.querySelector('.media-meta');
      meta.textContent = bits.filter(Boolean).join(' · ');

      // The big view is rebuilt only when what it shows changed, so the drawing doesn't reload on every change.
      var vk = (m && m.url) || ('drawn:' + (opts.previewUrl && opts.previewUrl()));
      if (vk !== viewKey) {
        viewKey = vk;
        var view = dlg.querySelector('.media-dlg-view');
        view.innerHTML = '';
        view.appendChild(thumbOf(slot, 'media-dlg-thumb'));
      }
      var used = m ? m.usedBy.length : 0;
      dlg.querySelector('.media-dlg-state').textContent = m
        ? 'Showing your picture, v' + m.version + ' of ' + m.versions.length + '.' +
          (used > 1 ? ' Also in ' + m.usedBy.filter(function (u) { return u.projectId !== projectId; })
            .map(function (u) { return '"' + (u.title || 'Untitled') + '"'; }).join(', ') + ': a change here changes them too.' : '')
        : 'The overlay draws this itself. Upload a picture to show it instead.';

      var body = dlg.querySelector('.media-dlg-body');
      var keep = body.querySelector('textarea');
      var typed = keep ? keep.value : '';
      body.innerHTML = '';
      if (opts.readOnly) return;

      var row = body.appendChild(el('div', 'media-dlg-row'));
      var up = row.appendChild(el('button', 'btn btn-sm', busy[slot.key] ? 'Saving…' : m ? 'Replace picture' : 'Upload picture'));
      up.type = 'button'; up.disabled = isBusy;
      up.onclick = function () { pickFile(slot); };
      if (m) {
        if (used > 1) {
          var sep = row.appendChild(el('button', 'btn btn-sm btn-ghost', 'Use a separate copy'));
          sep.type = 'button'; sep.disabled = isBusy;
          sep.title = 'Changes to it here will no longer change the other overlays that use it';
          sep.onclick = function () { change(slot.key, { key: slot.key, separate: true }, 'This overlay has its own copy of ' + slot.label + ' now.'); };
        }
        var rm = row.appendChild(el('button', 'btn btn-sm btn-ghost media-danger', 'Back to the drawing'));
        rm.type = 'button'; rm.disabled = isBusy;
        rm.title = 'Take the picture out of this overlay; it shows its own drawing again';
        rm.onclick = function () { change(slot.key, { key: slot.key, clear: true }, slot.label + ' removed. The overlay shows its own look again.'); };
      }

      if (m && m.versions.length > 1) {
        body.appendChild(el('div', 'media-sub', 'HISTORY'));
        var list = body.appendChild(el('div', 'media-history'));
        m.versions.slice().reverse().forEach(function (v, j) {
          var i = m.versions.length - 1 - j, cur = i === m.current;
          var b = list.appendChild(el('button', 'media-ver' + (cur ? ' current' : '')));
          b.type = 'button';
          b.disabled = cur || isBusy;
          b.title = cur ? 'In use now' : 'Use this version again (free)';
          var im = b.appendChild(el('img'));
          im.src = v.url; im.alt = ''; im.loading = 'lazy';
          im.style.aspectRatio = (slot.aspect || '16:9').replace(':', ' / ');
          b.appendChild(el('span', null, 'v' + (i + 1) + (cur ? ' · in use' : ' · ' + when(v.at))));
          b.onclick = function () { change(slot.key, { key: slot.key, use: i }, slot.label + ' is back to v' + (i + 1) + '.'); };
        });
      }

      if (opts.onEdit) {
        body.appendChild(el('div', 'media-sub', 'CHANGE THE DRAWING WITH AI'));
        if (m) body.appendChild(el('p', 'media-dlg-hint', 'The overlay shows your picture; this changes the drawing it shows without one.'));
        var area = body.appendChild(el('textarea'));
        area.rows = 3; area.maxLength = 1000; area.value = typed;
        area.placeholder = 'For example: make it bright yellow and add a small flame trail';
        var n = body.appendChild(el('p', 'media-edit-note' + (dlg._note && dlg._note.bad ? ' bad' : '')));
        n.setAttribute('role', 'status');
        n.textContent = dlg._note ? dlg._note.text : 'Only this part is redrawn, as a new version of the overlay.';
        var acts = body.appendChild(el('div', 'confirm-acts'));
        var ap = acts.appendChild(el('button', 'btn btn-primary btn-sm', 'Redraw'));
        ap.type = 'submit'; ap.disabled = isBusy;
      }
    }

    function editNote(text, bad) { dlg._note = text ? { text: text, bad: !!bad } : null; renderSlot(); }
    // The edit runs as a chat message, so the dialog closes once it starts and the chat shows its progress.
    // onEdit throws at once when it cannot start (busy, not your overlay): the dialog stays open and says why.
    function applyEdit() {
      var slot = slotByKey(shown), area = dlg.querySelector('.media-dlg-body textarea');
      if (!slot || !area) return;
      var text = area.value.trim();
      if (text.length < 3) { editNote('Say what to change first.', true); return area.focus(); }
      var run;
      try { run = opts.onEdit(slot, text); } catch (e) { return editNote((e && e.message) || String(e), true); }
      area.value = '';
      editNote(null);
      viewKey = null; // the new version draws it anew
      closeSlot();
      Promise.resolve(run).catch(function (e) {
        if (opts.toast) opts.toast((e && e.message) || 'The edit did not finish.');
      });
    }

    function render() {
      box.innerHTML = '';
      if (!slots.length) {
        return note(opts.readOnly ? 'This overlay has no media.'
          : 'No media yet. Ask the AI for a background or a mascot you can swap, like "use a picture background I can change".');
      }
      var grid = box.appendChild(el('div', 'media-grid'));
      slots.forEach(function (s) { grid.appendChild(card(s)); });
      renderSlot();
    }

    return { load: load, count: function () { return slots.length; } };
  }

  window.OverlayMedia = { mount: mount };
})();
