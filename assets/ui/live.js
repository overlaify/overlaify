/*
 * Live control of one overlay project: a controller socket on its LiveRoom (/api/live/:projectId?role=controller),
 * shared by the project's publish & control page /c/:id and the Control page (/control), which holds one per overlay.
 *
 * LiveControl.load(projectId, key) → its newest version { projectId, id, title, html, live }, 'forbidden' or null.
 * LiveControl.connect({ projectId, key, name?, onStatus(opened, presence), onSent(pending, to, { id, at })?, onState(state)?,
 *   onSimulated(pending, handled)?, onForbidden() }) — onState gets the leading overlay copy's store state, for a mirror to follow (post it to the
 *   mirror's frame as { __overlaify: 'state', state }; an action posted with the id and at given to onSent runs there
 *   as it did in OBS).
 *   → { send(name, value, action), simulate(type, data), setKey(key), close() }. simulate sends a fake Twitch event
 *   (follow, sub, chat…) to every running copy; onSent reports it as { simulate: type } and onSimulated says whether
 *   a copy reacted to it. name prefixes its toasts, for pages with several overlays.
 * LiveControl.describe(opened, presence) → { on, title, text } for a status line.
 * LiveControl.renderSources(box, presence) fills box with how the running overlay reaches its platforms (its Twitch
 * socket): a line per channel, styled by .src-status in actions.css. Hidden when no overlay has reported.
 * LiveControl.renderStatus(box, presence) fills box with what the running overlay reports about itself (any JSON from
 * its store's status), drawn as text and styled by .live-status. Hidden when there is none.
 * LiveControl.renderLeds(box, opened, presence) draws the OBS and Twitch lights; LiveControl.screen(box) makes the
 * status screen → { paint(opened, presence), receipt(text) }.
 */
(function () {
  var PLATFORMS = { twitch: 'Twitch' };

  function sourceLines(presence) {
    var sources = presence.sources;
    if (!presence.overlays || !sources) return [];
    if (!sources.length) return [{ state: 'unset', text: 'No Twitch channel set' }];
    return sources.map(function (s) {
      var name = PLATFORMS[s.platform] || s.platform, chan = ' · #' + s.channel;
      if (s.up === s.of) return { state: 'up', text: name + ' connected' + chan };
      if (s.up) return { state: 'partial', text: name + ' connected on ' + s.up + ' of ' + s.of + ' copies' + chan };
      return { state: 'down', text: name + ' not connected' + chan };
    });
  }

  function renderSources(box, presence) {
    var lines = sourceLines(presence);
    box.innerHTML = '';
    box.hidden = !lines.length;
    lines.forEach(function (l) {
      var row = box.appendChild(document.createElement('div'));
      row.className = 'src-status ' + l.state;
      row.title = l.text;
      row.appendChild(document.createElement('i'));
      row.appendChild(document.createTextNode(l.text));
    });
  }

  // Only text: the status comes from the overlay, which anyone could have written. Any JSON is drawn by its
  // shape: an object as named lines, an array of rows (arrays, or objects of plain values) as a table, other
  // arrays as a list, and plain values as text. Nesting past STATUS_DEPTH (the room's own limit) shows as "…".
  var STATUS_DEPTH = 16;
  function plain(v) { return v === null || typeof v !== 'object'; }
  function plainText(v) {
    if (v === null) return '—';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    return String(v);
  }
  function node(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function cell(row, tag, v) {
    var c = row.appendChild(node(tag, typeof v === 'number' ? 'num' : null, plainText(v === undefined ? null : v)));
    return c;
  }
  function statusView(v, depth) {
    if (plain(v)) return node('span', 'ls-val', plainText(v));
    if (depth >= STATUS_DEPTH) return node('span', 'ls-empty', '…');
    if (Array.isArray(v)) {
      if (!v.length) return node('span', 'ls-empty', 'None');
      if (v.every(plain)) return node('span', 'ls-val', v.map(plainText).join(', '));
      var table = node('table', 'ls-table');
      if (v.every(function (r) { return Array.isArray(r) && r.every(plain); })) {
        v.forEach(function (r) {
          var tr = table.appendChild(node('tr'));
          r.forEach(function (c) { cell(tr, 'td', c); });
        });
        return table;
      }
      var rows = v.every(function (r) {
        return r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).every(function (k) { return plain(r[k]); });
      });
      if (rows) {
        var keys = [];
        v.forEach(function (r) { Object.keys(r).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); }); });
        var head = table.appendChild(node('tr'));
        keys.forEach(function (k) {
          head.appendChild(node('th', v.every(function (r) { return typeof r[k] === 'number'; }) ? 'num' : null, k));
        });
        v.forEach(function (r) {
          var tr = table.appendChild(node('tr'));
          keys.forEach(function (k) { cell(tr, 'td', r[k]); });
        });
        return table;
      }
      var list = node('ol', 'ls-list');
      v.forEach(function (item) { list.appendChild(node('li')).appendChild(statusView(item, depth + 1)); });
      return list;
    }
    var keys2 = Object.keys(v);
    if (!keys2.length) return node('span', 'ls-empty', 'None');
    var dl = node('dl', 'ls-lines');
    keys2.forEach(function (k) {
      var wide = !plain(v[k]) && !(Array.isArray(v[k]) && v[k].every(plain));
      dl.appendChild(node('dt', wide ? 'wide' : null, k));
      dl.appendChild(node('dd', wide ? 'wide' : null)).appendChild(statusView(v[k], depth + 1));
    });
    return dl;
  }
  function renderStatus(box, presence) {
    var v = presence.overlays ? presence.status : undefined;
    box.innerHTML = '';
    box.hidden = v === undefined || v === null;
    if (!box.hidden) box.appendChild(statusView(v, 0));
  }

  // The two lights on a control panel (.leds in actions.css): OBS (a copy runs in OBS) and Twitch (its chat is
  // connected). Green fine, amber trying or partly there, grey not; the details are in their tooltips.
  function lights(opened, presence) {
    // Only a copy in OBS lights it: one open in a browser tab doesn't count.
    var obs = opened && presence.obs ? { state: 'on', text: presence.obs === 1 ? 'Running in OBS' : presence.obs + ' copies in OBS' }
      : { state: '', text: 'Not running in OBS' };
    var lines = sourceLines(presence), tw;
    if (!lines.length) tw = { state: '', text: opened && presence.overlays ? 'Twitch: waiting for the overlay' : 'Twitch: not connected' };
    else tw = {
      state: lines.every(function (l) { return l.state === 'up'; }) ? 'on' : lines.some(function (l) { return l.state === 'unset'; }) ? '' : 'warn',
      text: lines.map(function (l) { return l.text; }).join('\n')
    };
    return { obs: obs, twitch: tw };
  }
  function renderLeds(box, opened, presence) {
    var l = lights(opened, presence);
    box.className = 'leds';
    box.innerHTML = '';
    [['OBS', l.obs], ['TWITCH', l.twitch]].forEach(function (x) {
      var s = box.appendChild(node('span', x[1].state || null));
      s.title = x[1].text;
      s.appendChild(node('i'));
      s.appendChild(document.createTextNode(x[0]));
    });
    box.setAttribute('aria-label', l.obs.text + '. ' + l.twitch.text.replace(/\n/g, '. '));
    box.setAttribute('role', 'img');
  }

  // The status screen (.screen in actions.css) in box: a line on how the overlay runs, a receipt for the last key
  // that reached it, and what it reports about itself, else one big word. → { paint(opened, presence), receipt(text) }
  function screen(box) {
    box.classList.add('screen');
    box.innerHTML = '';
    var top = box.appendChild(node('div', 'screen-top'));
    var state = top.appendChild(node('span', 'state'));
    var rcpt = top.appendChild(node('span', 'rcpt'));
    rcpt.setAttribute('aria-live', 'polite');
    // The OBS and Twitch lights, in the screen's top corner.
    var leds = top.appendChild(node('span', 'leds'));
    renderLeds(leds, false, { overlays: 0, obs: 0 });
    var big = box.appendChild(node('div', 'screen-big'));
    var stat = box.appendChild(node('div', 'live-status'));
    var timer = null;
    return {
      // note and word replace the state line and the big word.
      paint: function (opened, presence, note, word) {
        var s = describe(opened, presence), on = s.on;
        box.classList.toggle('idle', !on);
        // On stream it just says LIVE: the OBS light tells where it runs.
        state.textContent = note || (on ? 'LIVE' : s.text);
        renderStatus(stat, presence);
        big.hidden = !stat.hidden;
        big.textContent = word || (!opened ? '…' : on ? 'ON AIR' : 'OFFLINE');
      },
      // Nothing to show (the overlay isn't connected): an empty screen with only its lights.
      blank: function () {
        box.classList.add('idle');
        state.textContent = '';
        stat.hidden = big.hidden = true;
      },
      lights: function (opened, presence) { renderLeds(leds, opened, presence); },
      receipt: function (text) {
        clearTimeout(timer);
        rcpt.textContent = '✓ ' + text;
        rcpt.classList.add('show');
        timer = setTimeout(function () { rcpt.classList.remove('show'); }, 2500);
      }
    };
  }

  function load(projectId, key) {
    return fetch('/api/live/' + encodeURIComponent(projectId), { headers: key ? { 'x-control-key': key } : {}, credentials: 'same-origin' })
      .then(function (r) {
        if (r.status === 403) return 'forbidden';
        if (r.status === 404) return null;
        if (!r.ok) throw 0;
        return r.json();
      });
  }

  function describe(opened, presence) {
    var n = presence.overlays;
    if (!opened) return { on: false, title: 'Connecting…', text: 'Reaching your overlay' };
    if (!n) return { on: false, title: 'Not on stream', text: 'Not running in OBS right now' };
    return {
      on: true, title: 'Live',
      text: n === presence.obs ? (n === 1 ? 'Your overlay in OBS' : n + ' copies in OBS')
        : n + (n === 1 ? ' copy' : ' copies') + ' running' + (presence.obs ? ' · ' + presence.obs + ' in OBS' : '')
    };
  }

  function connect(opts) {
    var key = opts.key || '', ws = null, opened = false, backoff = 1000, ping = null, timer = null;
    var presence = { overlays: 0, obs: 0 }, pending = {}, seq = 0, kicked = false, closed = false;
    var who = opts.name ? opts.name + ': ' : '';

    function status() { opts.onStatus(opened, presence); }
    function open() {
      var url = (location.protocol === 'http:' ? 'ws:' : 'wss:') + '//' + location.host + '/api/live/' +
        encodeURIComponent(opts.projectId) + '?role=controller' + (key ? '&k=' + encodeURIComponent(key) : '');
      ws = new WebSocket(url);
      ws.onopen = function () {
        opened = true; backoff = 1000;
        ping = setInterval(function () { ws.send('ping'); }, 30000);
        status();
      };
      ws.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'presence') { presence = m; status(); }
        else if (m.t === 'sent') sent(m);
        else if (m.t === 'acted') acted(m);
        else if (m.t === 'simulated') simulated(m);
        else if (m.t === 'state') { if (opts.onState) opts.onState(m.state); }
        else if (m.t === 'error') toast(who + m.error);
        // The control key changed: reconnect, which checks this page still may control the overlay.
        else if (m.t === 'kicked') { kicked = true; ws.close(); }
      };
      ws.onclose = function (e) {
        clearInterval(ping);
        var wasOpen = opened;
        opened = false; presence = { overlays: 0, obs: 0 };
        status();
        // A refused socket gives no reason; ask the API whether this page may still control the overlay.
        if (e.code === 4001 || kicked || !wasOpen) {
          kicked = false;
          load(opts.projectId, key).then(function (d) {
            if (d !== 'forbidden') return retry();
            closed = true;
            opts.onForbidden();
          }).catch(retry);
        } else retry();
      };
    }
    function retry() {
      if (closed) return;
      timer = setTimeout(open, backoff);
      backoff = Math.min(backoff * 2, 30000);
    }

    function send(name, value, a) {
      if (!ws || ws.readyState !== 1) return toast(who + 'Not connected yet — try again in a moment');
      // Acks reach every control page on the room, so ids must not repeat across them.
      var id = Math.random().toString(36).slice(2, 10) + (++seq).toString(36);
      pending[id] = { name: name, label: (a && a.label) || name, value: value, missed: false };
      ws.send(JSON.stringify({ t: 'action', id: id, name: name, value: value === undefined ? null : value }));
    }
    function simulate(type, data) {
      if (!ws || ws.readyState !== 1) return toast(who + 'Not connected yet — try again in a moment');
      var id = Math.random().toString(36).slice(2, 10) + (++seq).toString(36);
      pending[id] = { simulate: type, data: data, label: type, missed: false };
      ws.send(JSON.stringify({ t: 'simulate', id: id, type: type, data: data || null }));
    }
    function simulated(m) {
      var p = pending[m.id];
      if (!p || p.seen) return;
      p.seen = true;
      if (opts.onSimulated) opts.onSimulated(p, !!m.handled);
    }
    function sent(m) {
      var p = pending[m.id];
      if (!p) return;
      if (opts.onSent) opts.onSent(p, m.to, { id: m.id, at: m.at });
      if (!m.to) { delete pending[m.id]; return toast(who + 'Not on stream — nothing received "' + p.label + '"'); }
      setTimeout(function () { delete pending[m.id]; }, 10000);
    }
    function acted(m) {
      var p = pending[m.id];
      if (!p || m.handled || p.missed) return;
      p.missed = true;
      toast(who + 'Your overlay didn\'t handle "' + p.label + '" — refresh its OBS source');
    }

    open();
    return {
      send: send,
      simulate: simulate,
      setKey: function (k) { key = k; },
      close: function () {
        closed = true;
        clearTimeout(timer); clearInterval(ping);
        if (ws) { ws.onclose = null; ws.close(); }
      }
    };
  }

  window.LiveControl = {
    load: load, connect: connect, describe: describe, renderSources: renderSources, renderStatus: renderStatus,
    renderLeds: renderLeds, screen: screen
  };
})();
