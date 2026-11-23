/*!
 * Overlaify SDK v0.1.0 — https://www.overlaify.com
 * Connects an OBS Browser Source overlay to live-stream events.
 * Runtime for Overlay Spec v1 (docs/overlay-spec.md), served at /sdk/v1/overlaify.js. A later spec that
 * would break v1 overlays gets its own /sdk/vN/ path; this one keeps working for them.
 *
 *   Sources: each { platform, channel } in OVERLAIFY_CONFIG.sources, plus ?channel= as a Twitch source.
 *   A connector per platform turns that platform's events into the events below, tagged with `platform`.
 *   Platforms: twitch (chat, anonymous and read-only).
 *
 *   URL params:
 *     ?channel=name   connect to this Twitch channel's chat
 *     ?test=1         emit random simulated events (for previews)
 *     ?mute=1         silence Overlaify.chime()
 *     anything else   read with Overlaify.param(name, fallback)
 *   Properties saved for an installed overlay arrive as window.OVERLAIFY_CONFIG and act as defaults.
 *   window.OVERLAIFY_LIVE = { room } (set by /o/:id) connects it to its live control page, /c/:room,
 *   whose action keys arrive as Overlaify.dispatch(name, value, { live: true }). Previews in a frame don't connect.
 *
 *   Events: chat, follow, sub, gift, giftbomb, cheer, tip, raid  ('*' = all, each once)
 *     tip is money from any platform; Twitch bits fire cheer and tip, and reach '*' as the cheer.
 *   Lifecycle: connected, disconnected  ({ platform, channel })
 *
 *   An overlay can describe itself in <script type="application/json" id="overlaify-manifest">:
 *     { "properties": [{ key, label, type: text|number|color|toggle|select|segmented|range, default, desc?, group?,
 *                      options? (select/segmented: values or { value, label }), min?, max?, step?, unit? (range),
 *                      swatches? (color: preset hex colors) }],
 *       "actions":  [{ name, label, group?, style?: primary|secondary|danger, confirm?: true|text, wide?,
 *                      input?: { type: number|text|select, label, default, min?, max?, step?, options? } }] }
 *   Properties are its starting state (read them with Overlaify.param). Actions change that state while it
 *   runs: Overlaify.action('pause', fn) handles one, Overlaify.dispatch('pause') runs it (e.g. from chat).
 *
 *   State that should survive a refresh goes in a store: Overlaify.store({ version, state, actions, events,
 *   timers }) runs the matching handler for every action and event, and store.render(fn) redraws after each change.
 */
(function () {
  'use strict';
  if (window.Overlaify) return;

  // Saved properties (window.OVERLAIFY_CONFIG, set by /o/:id) are the defaults; the URL's own params win.
  // Structured config (sources) stays out of params.
  var params = new URLSearchParams(location.search);
  var saved = window.OVERLAIFY_CONFIG || {};
  Object.keys(saved).forEach(function (k) {
    if (!params.has(k) && (saved[k] === null || typeof saved[k] !== 'object')) params.set(k, saved[k]);
  });
  var listeners = {};
  var seq = 0;
  var inFrame = false;
  try { inFrame = window.top !== window.self; } catch (e) { inFrame = true; }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function uid() { return Date.now().toString(36) + '-' + (++seq).toString(36); }
  function cleanChannel(s) { return String(s || '').toLowerCase().replace(/^#/, '').trim(); }

  // Twitch bits are both a cheer and a tip. '*' gets them once, as the cheer, as it always has.
  function emitBits(emit, d) {
    var bits = Number(d.bits) || 0;
    var tip = Object.assign({}, d, {
      amount: bits, currency: 'bits', kind: 'bits', usd: bits / 100,
      display: bits.toLocaleString('en-US') + (bits === 1 ? ' bit' : ' bits')
    });
    delete tip.bits;
    if (d.key) tip.key = d.key + ':tip';
    return { cheer: emit('cheer', d), tip: emit('tip', tip, { wildcard: false }) };
  }

  function escapeHTML(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // emotes: { "25": [[0,4],[12,16]] }  (Twitch code-point offsets)
  function renderMessage(text, emotes) {
    var chars = Array.from(String(text || ''));
    var repl = [];
    if (emotes) {
      Object.keys(emotes).forEach(function (id) {
        (emotes[id] || []).forEach(function (r) { repl.push({ s: r[0], e: r[1], id: id }); });
      });
    }
    repl.sort(function (a, b) { return a.s - b.s; });
    var out = '', i = 0;
    repl.forEach(function (r) {
      if (r.s < i || r.s >= chars.length) return;
      out += escapeHTML(chars.slice(i, r.s).join(''));
      var name = chars.slice(r.s, r.e + 1).join('');
      out += '<img class="ov-emote" alt="' + escapeHTML(name) + '" src="https://static-cdn.jtvnw.net/emoticons/v2/' +
        encodeURIComponent(r.id) + '/default/dark/2.0" style="height:1.4em;vertical-align:middle">';
      i = r.e + 1;
    });
    return out + escapeHTML(chars.slice(i).join(''));
  }

  var O = {
    version: '0.1.0',
    spec: 1,
    params: params,
    channel: cleanChannel(params.get('channel')),
    sources: [],
    isTest: params.get('test') === '1',
    connected: false,

    param: function (name, fallback) {
      var v = params.get(name);
      if (v === null || v === '') return fallback;
      if (typeof fallback === 'number') { var n = Number(v); return isNaN(n) ? fallback : n; }
      if (typeof fallback === 'boolean') return v === '1' || v === 'true';
      return v;
    },

    on: function (type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
      return function () { O.off(type, fn); };
    },
    off: function (type, fn) {
      listeners[type] = (listeners[type] || []).filter(function (f) { return f !== fn; });
    },
    // opts.wildcard === false keeps the event from '*' (it duplicates one '*' already got).
    emit: function (type, data, opts) {
      var ev = Object.assign({ type: type, id: uid(), timestamp: Date.now(), user: '', name: '', color: null }, data || {});
      var own = type === 'connected' || type === 'disconnected' || type.indexOf('action:') === 0 || type.indexOf('fx:') === 0 ||
        (opts && opts.wildcard === false);
      // The store handles every platform event and action first, so listeners read the new state.
      if (store && isInput(type)) store._apply(ev, !own);
      var fns = (listeners[type] || []).concat(own ? [] : (listeners['*'] || []));
      fns.forEach(function (fn) { try { fn(ev); } catch (e) { console.error('[overlaify] handler error', e); } });
      return ev;
    },

    // Sequential runner: handler(ev) may return a Promise or a number (ms to wait).
    queue: function (handler, opts) {
      var gap = (opts && opts.gap != null) ? opts.gap : 300;
      var items = [], busy = false;
      function pump() {
        if (busy) return;
        busy = true;
        (function next() {
          if (!items.length) { busy = false; return; }
          var ev = items.shift();
          Promise.resolve().then(function () { return handler(ev); })
            .then(function (r) { return typeof r === 'number' ? sleep(r) : null; })
            .catch(function (e) { console.error('[overlaify] queue error', e); })
            .then(function () { return sleep(gap); })
            .then(next);
        })();
      }
      return function (ev) { items.push(ev); pump(); };
    },

    escape: escapeHTML,
    renderMessage: renderMessage,
    sleep: sleep,

    // Tiny built-in synth so overlays can have sound without audio files.
    chime: function (kind, volume) {
      if (params.get('mute') === '1') return;
      try {
        var C = O._ac || (O._ac = new (window.AudioContext || window.webkitAudioContext)());
        var v = volume == null ? Number(params.get('volume') || 0.25) : volume;
        var notes = { alert: [660, 880, 1320], pop: [880], coin: [988, 1319], fanfare: [523, 659, 784, 1047], low: [220, 165] }[kind || 'alert'] || [660];
        var t = C.currentTime;
        notes.forEach(function (f, i) {
          var o = C.createOscillator(), g = C.createGain(), at = t + i * 0.1;
          o.type = kind === 'coin' ? 'square' : (kind === 'low' ? 'sawtooth' : 'sine');
          o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, at);
          g.gain.exponentialRampToValueAtTime(Math.max(v, 0.0002), at + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, at + 0.35);
          o.connect(g); g.connect(C.destination);
          o.start(at); o.stop(at + 0.4);
        });
      } catch (e) { /* audio not available */ }
    },

    // Simulated events look like Twitch's: a simulated tip is bits, so it fires cheer too.
    simulate: function (type, overrides) {
      var d = Object.assign(fake(type), overrides || {});
      if (type === 'cheer' || type === 'tip') {
        if (type === 'tip' && overrides && overrides.amount != null) d.bits = Number(overrides.amount);
        var fired = emitBits(O.emit, d);
        return type === 'tip' ? fired.tip : fired.cheer;
      }
      return O.emit(type, d);
    },

    // fn(value, ev) runs when the action is dispatched; value is its input, if it takes one.
    action: function (name, fn) {
      return O.on('action:' + name, function (ev) { return fn(ev.value, ev); });
    },
    dispatch: function (name, value, extra) {
      return O.emit('action:' + name, Object.assign({ value: value }, extra || {}));
    },

    // Live state: store({ version, state, actions, events, timers }). See "State store" below.
    store: function (def) {
      if (store) throw new Error('[overlaify] Overlaify.store can only be called once');
      store = makeStore(def || {});
      if (store.status) { store.api.subscribe(function () { reportStatus(); }); reportStatus(); }
      store.api.subscribe(function () { reportState(); });
      if (frameState) { store._adopt(frameState); frameState = null; }
      return store.api;
    },

    // Inside a store handler these follow the event being handled, so the same events give the same state
    // wherever they run. Elsewhere (rendering) they are the local clock and plain randomness.
    now: function () { return run ? run.now : Date.now(); },
    random: function () { return run ? nextRandom(run.meta) : Math.random(); },
    // A one-shot effect: Overlaify.on('fx:<name>', e => …) gets { data } once the change is applied.
    fx: function (name, data) {
      if (run) run.fx.push([String(name), data]);
      else O.emit('fx:' + name, { data: data });
    },
    // Runs store.timers[name](state, data) ms from now (state handlers only; the plan is part of the state).
    after: function (ms, name, data) {
      if (!run) return console.warn('[overlaify] Overlaify.after only works inside a store handler');
      run.meta.schedule.push({ at: run.now + Math.max(0, Number(ms) || 0), name: String(name), data: data === undefined ? null : data });
      run.meta.schedule.sort(function (a, b) { return a.at - b.at; });
    },
    cancel: function (name) {
      if (!run) return console.warn('[overlaify] Overlaify.cancel only works inside a store handler');
      run.meta.schedule = run.meta.schedule.filter(function (s) { return s.name !== name; });
    }
  };

  /* ------------------------------------------------------------------ */
  /* State store                                                         */
  /* ------------------------------------------------------------------ */
  // One JSON state per overlay, changed only by its handlers, grouped like the manifest:
  //   Overlaify.store({
  //     version: 1,                       bump when the state's shape changes; older saves are dropped
  //     state: () => ({ … }),             the starting state (may read Overlaify.param)
  //     actions: { add(s, value, ev) },   one per manifest action
  //     events:  { chat(s, ev), '*'(s, ev) },  platform events; '*' gets those without their own handler
  //     timers:  { roundEnd(s, data) },   run by Overlaify.after(ms, 'roundEnd', data)
  //     status:  s => ({ … })            optional: any JSON its live control pages show
  //   })
  // Handlers change `s` in place (or return a new state) and stay pure, so the same events give the same
  // state wherever they run: no DOM, and Overlaify.now() / random() instead of Date.now() / Math.random().
  // Effects are declared with Overlaify.fx(name, data) and fire after the change. A handler that throws
  // changes nothing. store.render(fn) calls fn(state, prev) now and after every change.
  //
  // Saved between loads in window.OVERLAIFY_STATE (injected by the host) or localStorage, per overlay by
  // its file under `overlaify dev` and its <title> elsewhere; previews, test mode and sandboxed pages
  // without storage keep it in memory only.
  var store = null;
  var run = null; // the handler run in progress: { now, meta, fx }

  // Everything but the SDK's own signals goes to the store, so event types a new platform adds to the
  // spec flow in without changing the SDK or the overlay.
  function isInput(type) {
    return type !== 'connected' && type !== 'disconnected' && type !== '*' &&
      type.indexOf('fx:') !== 0 && type.indexOf('timer:') !== 0;
  }

  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }

  // mulberry32: small seeded PRNG whose whole state is one number, so it lives in the snapshot.
  function nextRandom(meta) {
    var t = (meta.rng = (meta.rng + 0x6D2B79F5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function stateBackend() {
    // Every `overlaify dev` overlay is room "local" on one path, so the host names the overlay (its file);
    // elsewhere the title tells apart overlays that share a path.
    var live = window.OVERLAIFY_LIVE || {};
    var shared = 'overlaify:state:' + (live.room || location.pathname) + ':' + O.channel;
    var id = live.overlay || String(document.title || '').trim();
    var key = id ? shared + ':' + id : shared;
    var memory = { load: function () { return window.OVERLAIFY_STATE || null; }, save: function () {} };
    if (inFrame || O.isTest) return { load: function () { return null; }, save: function () {} };
    try {
      localStorage.setItem(key + ':probe', '1');
      localStorage.removeItem(key + ':probe');
    } catch (e) { return memory; } // sandboxed /o/:id: no storage yet
    return {
      // A save from before titles were in the key could be any overlay's, so it moves here only if it fits.
      load: function (fits) {
        try {
          var own = JSON.parse(localStorage.getItem(key));
          if (own) return own;
          var old = key === shared ? null : JSON.parse(localStorage.getItem(shared));
          if (old && fits(old)) {
            localStorage.setItem(key, JSON.stringify(old));
            localStorage.removeItem(shared);
            return old;
          }
          return window.OVERLAIFY_STATE || null;
        } catch (e) { return null; }
      },
      save: function (snap) {
        try { localStorage.setItem(key, JSON.stringify(snap)); } catch (e) { /* full or blocked */ }
      }
    };
  }

  function makeStore(def) {
    var version = def.version == null ? 1 : def.version;
    var actions = def.actions || {}, events = def.events || {}, timers = def.timers || {};
    var backend = stateBackend();
    var subs = [];
    var timer = null, saveTimer = null;
    var data, meta;
    var changedAt = 0, adopted = false; // when this copy last changed its state itself; whether it ever followed one

    // The handler for an input, or null. '*' only gets what reaches Overlaify.on('*') (bits once, as cheer).
    function handlerFor(type, wildcard) {
      if (type.indexOf('action:') === 0) return own(actions, type.slice(7));
      if (type.indexOf('timer:') === 0) return own(timers, type.slice(6));
      return own(events, type) || (wildcard ? own(events, '*') : null);
    }
    function own(group, name) { return Object.prototype.hasOwnProperty.call(group, name) ? group[name] : null; }

    // Runs fn with Overlaify.now/random/fx/after bound to this change.
    function within(m, now, fx, fn) {
      var outer = run;
      run = { now: now, meta: m, fx: fx };
      try { return fn(); } finally { run = outer; }
    }

    function fresh() {
      var m = { rng: (Math.random() * 4294967296) | 0, schedule: [], seq: 0 };
      var init = within(m, Date.now(), [], function () { return typeof def.state === 'function' ? def.state() : def.state; });
      return { data: clone(init === undefined ? {} : init), meta: m };
    }

    function keysOf(v) { return JSON.stringify(Object.keys(v).sort()); }
    var saved = backend.load(function (old) {
      return old.v === version && old.meta && keysOf(old.data) === keysOf(fresh().data);
    });
    if (saved && saved.v === version && saved.meta) { data = saved.data; meta = saved.meta; }
    else { var f = fresh(); data = f.data; meta = f.meta; }

    function persist() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 300);
    }
    function flush() {
      clearTimeout(saveTimer);
      backend.save({ v: version, seq: meta.seq, data: data, meta: meta });
    }
    window.addEventListener('pagehide', flush);

    // Runs the handler on a copy; one that throws leaves state, schedule and effects untouched.
    // ev.key names an event the same way in every copy (a Twitch message, a pressed key): the last SEEN of them
    // are kept with the state, so one this copy already has from the leader's snapshot doesn't run again.
    var SEEN = 64;
    function apply(ev, now, wildcard) {
      var fn = handlerFor(ev.type, wildcard);
      if (!fn) return;
      if (ev.key && meta.seen && meta.seen.indexOf(ev.key) !== -1) return;
      var m = clone(meta), draft = clone(data), fx = [];
      var input = Object.assign({}, ev);
      var arg = ev.type.indexOf('action:') === 0 ? ev.value : ev.type.indexOf('timer:') === 0 ? ev.data : input;
      var out;
      try { out = within(m, now, fx, function () { return fn(draft, arg, input); }); } catch (e) {
        console.error('[overlaify] store handler error on ' + ev.type, e);
        return;
      }
      var prev = data;
      data = clone(out === undefined ? draft : out);
      m.seq++;
      if (ev.key) m.seen = (m.seen || []).concat(String(ev.key)).slice(-SEEN);
      meta = m;
      changedAt = Date.now();
      persist();
      armTimer();
      subs.slice().forEach(function (fn) { try { fn(data, prev); } catch (e) { console.error('[overlaify] subscriber error', e); } });
      fx.forEach(function (f) { O.emit('fx:' + f[0], { data: f[1] }); });
    }

    // Due timers run in order, each at its own scheduled time, then the next one is armed.
    function armTimer() {
      clearTimeout(timer);
      if (!meta.schedule.length) return;
      timer = setTimeout(function () {
        while (meta.schedule.length && meta.schedule[0].at <= Date.now()) {
          var s = meta.schedule[0];
          meta = Object.assign({}, meta, { schedule: meta.schedule.slice(1) });
          apply({ type: 'timer:' + s.name, data: s.data, timestamp: s.at }, s.at);
        }
        armTimer();
      }, Math.max(0, meta.schedule[0].at - Date.now()));
    }
    armTimer();

    function subscribe(fn) {
      subs.push(fn);
      return function () { subs = subs.filter(function (f) { return f !== fn; }); };
    }

    return {
      // What the control pages show: def.status(state) on a copy, or null without one.
      status: typeof def.status === 'function' ? function () { return def.status(clone(data)); } : null,
      _apply: function (ev, wildcard) { apply(ev, ev.timestamp || Date.now(), wildcard); },
      // The whole state as it is saved, for the copies and mirrors that follow this one.
      _snapshot: function () { return { v: version, seq: meta.seq, data: data, meta: meta }; },
      // Follows the leading copy's state, seed and timers included, so the same events give the same results here.
      // It ran the same events itself, so an older snapshot is skipped while this copy is ahead, unless it has been
      // ahead for a while (it saw something the leader didn't). No fx: they already played where they happened.
      _adopt: function (snap) {
        if (!snap || snap.v !== version || !snap.meta || typeof snap.meta.seq !== 'number' ||
          typeof snap.meta.rng !== 'number' || !Array.isArray(snap.meta.schedule) || snap.data === undefined) return false;
        if (adopted && snap.meta.seq < meta.seq && Date.now() - changedAt < 2000) return false;
        adopted = true;
        if (JSON.stringify(snap.data) === JSON.stringify(data) && JSON.stringify(snap.meta) === JSON.stringify(meta)) return true;
        var prev = data;
        data = clone(snap.data);
        meta = clone(snap.meta);
        persist();
        armTimer();
        subs.slice().forEach(function (fn) { try { fn(data, prev); } catch (e) { console.error('[overlaify] subscriber error', e); } });
        return true;
      },
      _handles: function (type) { return !!handlerFor(type, true); },
      api: {
        getState: function () { return data; },
        // The handlers as plain functions, so one can call another: store.actions.reset(s).
        actions: actions,
        subscribe: subscribe,
        // fn(state, prev) now (prev = null) and after every change.
        render: function (fn) {
          var off = subscribe(fn);
          fn(data, null);
          return off;
        },
        dispatch: function (name, value) { return O.dispatch(name, value); },
        // Back to the starting state, dropping scheduled timers.
        reset: function () {
          var prev = data, f = fresh();
          data = f.data; meta = f.meta;
          flush();
          armTimer();
          subs.slice().forEach(function (fn) { fn(data, prev); });
        }
      }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Simulation data                                                     */
  /* ------------------------------------------------------------------ */
  var NAMES = ['PixelPanda', 'nightowl_gg', 'CaptainCrit', 'mochi_bytes', 'LagLord', 'SpeedySloth', 'xX_Quokka_Xx', 'RetroRaven', 'kindofabigdeal', 'ByteSizedBard', 'ZeroGravityZoe', 'TacoTuesday'];
  var COLORS = ['#ff4f8b', '#c6ff3d', '#5ce1ff', '#ffb547', '#b48bff', '#ff6b4a', '#4dffa6', '#ffd23f'];
  var LINES = ['LETS GOOO', 'that was insane 😂', 'gg', 'how long have you been playing this?', 'POG', 'chat is so cozy today', 'first time here, love the vibe!', 'no way he hit that', 'hydrate check 💧', 'one more run!', 'W streamer', 'what keyboard is that?'];
  function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
  function rnd(a, b) { return a + Math.floor(Math.random() * (b - a + 1)); }
  function fake(type) {
    var name = pick(NAMES);
    var base = { platform: 'twitch', user: name.toLowerCase(), name: name, color: pick(COLORS), simulated: true };
    switch (type) {
      case 'chat': return Object.assign(base, { message: pick(LINES), emotes: null, badges: Math.random() < .3 ? ['subscriber'] : [], isMod: Math.random() < .1, isSub: Math.random() < .3, isVip: false, isBroadcaster: false, bits: 0 });
      case 'sub': return Object.assign(base, { months: pick([1, 1, 3, 6, 12, 24]), tier: pick(['1', '1', '1', '2', '3', 'prime']), message: Math.random() < .5 ? pick(LINES) : '' });
      case 'gift': var r = pick(NAMES); return Object.assign(base, { recipient: r.toLowerCase(), recipientName: r, tier: '1' });
      case 'giftbomb': return Object.assign(base, { count: pick([5, 10, 20, 50]), tier: '1' });
      case 'cheer': case 'tip': return Object.assign(base, { bits: pick([100, 250, 500, 1000, 5000]), message: pick(LINES), emotes: null });
      case 'raid': return Object.assign(base, { viewers: rnd(8, 900) });
      default: return base; // follow, custom
    }
  }

  /* ------------------------------------------------------------------ */
  /* Connectors                                                          */
  /* ------------------------------------------------------------------ */
  // One per platform. start(source, hub) connects to source.channel and keeps reconnecting.
  //   hub.emit(type, data, opts)  emit an event; `platform` is added for you
  //   hub.status(connected)       report the connection going up or down
  // Events must have the shapes in the spec, so overlays never need to know the platform.
  var CONNECTORS = {
    twitch: { start: startTwitch }
  };

  function readSources() {
    var list = Array.isArray(saved.sources) ? saved.sources : [];
    var out = [];
    list.forEach(function (s) {
      if (!s || typeof s.platform !== 'string' || typeof s.channel !== 'string') return;
      var src = { platform: s.platform.toLowerCase(), channel: cleanChannel(s.channel) };
      if (src.channel) out.push(src);
    });
    if (O.channel && !out.some(function (s) { return s.platform === 'twitch' && s.channel === O.channel; })) {
      out.unshift({ platform: 'twitch', channel: O.channel });
    }
    if (!O.channel) {
      var tw = out.filter(function (s) { return s.platform === 'twitch'; })[0];
      if (tw) O.channel = tw.channel;
    }
    return out;
  }

  function startSources() {
    if (!('WebSocket' in window)) return;
    O.sources.forEach(function (src) {
      var c = CONNECTORS[src.platform];
      if (!c) { console.warn('[overlaify] no connector for ' + src.platform); return; }
      src.connected = false;
      c.start(src, {
        emit: function (type, data, opts) { return O.emit(type, Object.assign({ platform: src.platform }, data), opts); },
        status: function (up) {
          if (src.connected === up) return;
          src.connected = up;
          O.connected = O.sources.some(function (s) { return s.connected; });
          O.emit(up ? 'connected' : 'disconnected', { platform: src.platform, channel: src.channel });
          reportSources();
        }
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Twitch: IRC chat (anonymous, read-only)                             */
  /* ------------------------------------------------------------------ */
  function unescapeTag(v) {
    return v.replace(/\\(.)/g, function (_, c) { return ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' })[c] || c; });
  }
  function parseLine(line) {
    var tags = {}, prefix = '', rest = line;
    if (rest[0] === '@') {
      var sp = rest.indexOf(' ');
      rest.slice(1, sp).split(';').forEach(function (kv) {
        var i = kv.indexOf('=');
        if (i === -1) tags[kv] = ''; else tags[kv.slice(0, i)] = unescapeTag(kv.slice(i + 1));
      });
      rest = rest.slice(sp + 1);
    }
    if (rest[0] === ':') { var sp2 = rest.indexOf(' '); prefix = rest.slice(1, sp2); rest = rest.slice(sp2 + 1); }
    var trailing = '', ti = rest.indexOf(' :');
    if (ti !== -1) { trailing = rest.slice(ti + 2); rest = rest.slice(0, ti); }
    var parts = rest.split(' ');
    return { tags: tags, prefix: prefix, command: parts.shift(), params: parts, trailing: trailing };
  }
  function parseEmotes(s) {
    if (!s) return null;
    var out = {};
    s.split('/').forEach(function (part) {
      var c = part.indexOf(':'); if (c === -1) return;
      out[part.slice(0, c)] = part.slice(c + 1).split(',').map(function (r) { var p = r.split('-'); return [Number(p[0]), Number(p[1])]; });
    });
    return out;
  }
  function tierOf(plan) { return plan === 'Prime' ? 'prime' : plan === '2000' ? '2' : plan === '3000' ? '3' : '1'; }
  function badgesOf(s) { return s ? s.split(',').map(function (b) { return b.split('/')[0]; }) : []; }

  // Twitch's own message id, the same in every copy, so a store never runs one event twice.
  function keyOf(t, part) { return t.id ? 'twitch:' + t.id + (part ? ':' + part : '') : undefined; }
  // Twitch's own send time, so every copy gives an event the same Overlaify.now().
  function sentAt(t) {
    var at = Number(t['tmi-sent-ts']);
    return isFinite(at) && at > 0 ? at : Date.now();
  }

  function handleTwitch(m, ws, hub) {
    var t = m.tags;
    switch (m.command) {
      case 'PING': ws.send('PONG :' + (m.trailing || 'tmi.twitch.tv')); break;
      case 'RECONNECT': ws.close(); break;
      case 'JOIN': hub.status(true); break;
      case 'PRIVMSG': {
        var text = m.trailing, action = false;
        if (text.indexOf('\u0001ACTION ') === 0) { text = text.slice(8, -1); action = true; }
        var login = m.prefix.split('!')[0];
        var badges = badgesOf(t.badges);
        var bits = Number(t.bits || 0);
        var common = { user: login, userId: t['user-id'] || '', name: t['display-name'] || login, color: t.color || null, timestamp: sentAt(t) };
        hub.emit('chat', Object.assign({ key: keyOf(t) }, common, {
          message: text, emotes: parseEmotes(t.emotes), badges: badges, action: action, bits: bits,
          isMod: t.mod === '1' || badges.indexOf('moderator') !== -1, isSub: t.subscriber === '1',
          isVip: badges.indexOf('vip') !== -1, isBroadcaster: badges.indexOf('broadcaster') !== -1
        }));
        if (bits > 0) emitBits(hub.emit, Object.assign({ key: keyOf(t, 'bits') }, common, { bits: bits, message: text, emotes: parseEmotes(t.emotes) }));
        break;
      }
      case 'USERNOTICE': {
        var id = t['msg-id'];
        var c = { user: t.login || '', userId: t['user-id'] || '', name: t['display-name'] || t.login || '', color: t.color || null, timestamp: sentAt(t), key: keyOf(t) };
        if (id === 'sub' || id === 'resub') {
          hub.emit('sub', Object.assign(c, { months: Number(t['msg-param-cumulative-months'] || 1), tier: tierOf(t['msg-param-sub-plan']), message: m.trailing || '', emotes: parseEmotes(t.emotes) }));
        } else if (id === 'subgift' || id === 'anonsubgift') {
          hub.emit('gift', Object.assign(c, { recipient: t['msg-param-recipient-user-name'] || '', recipientName: t['msg-param-recipient-display-name'] || '', tier: tierOf(t['msg-param-sub-plan']), anonymous: id === 'anonsubgift' }));
        } else if (id === 'submysterygift' || id === 'anonsubmysterygift') {
          hub.emit('giftbomb', Object.assign(c, { count: Number(t['msg-param-mass-gift-count'] || 1), tier: tierOf(t['msg-param-sub-plan']) }));
        } else if (id === 'raid') {
          hub.emit('raid', Object.assign(c, { user: t['msg-param-login'] || c.user, name: t['msg-param-displayName'] || c.name, viewers: Number(t['msg-param-viewerCount'] || 0) }));
        }
        break;
      }
    }
  }

  function startTwitch(src, hub) {
    var backoff = 1000;
    (function connect() {
      var ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
      ws.onopen = function () {
        backoff = 1000;
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
        ws.send('PASS SCHMOOPIIE');
        ws.send('NICK justinfan' + rnd(10000, 99999));
        ws.send('JOIN #' + src.channel);
      };
      ws.onmessage = function (e) {
        String(e.data).split('\r\n').forEach(function (line) {
          if (!line) return;
          try { handleTwitch(parseLine(line), ws, hub); } catch (err) { console.warn('[overlaify] parse error', err, line); }
        });
      };
      ws.onclose = function () {
        hub.status(false);
        setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 30000);
      };
    })();
  }

  /* ------------------------------------------------------------------ */
  /* Live control: actions pressed on /c/:room                           */
  /* ------------------------------------------------------------------ */
  var liveBackoff = 1000;
  var liveWs = null;
  // Set by the room: whether this copy leads (its store is the one the others follow) and how many follow it.
  // Without a room (or before it says) a copy leads alone.
  var liveRole = { leader: true, watchers: 0 };
  var frameState = null; // a snapshot the control page sent before the store was made
  // Tells the control page how this copy's platform connections are doing.
  function reportSources() {
    if (!liveWs || liveWs.readyState !== 1) return;
    liveWs.send(JSON.stringify({
      t: 'sources',
      sources: O.sources.filter(function (s) { return CONNECTORS[s.platform]; }).map(function (s) {
        return { platform: s.platform, channel: s.channel, connected: !!s.connected };
      })
    }));
  }
  // What the overlay shows its control pages: whatever JSON its store's status(state) returns. The room keeps it
  // when it is at most 8000 characters of JSON nested at most 16 deep (src/lib/live-status.js), so a bigger
  // one is not sent. Sent when it changes, at most once a second; undefined is sent as null (nothing to show).
  var STATUS_CHARS = 8000;
  var statusSent = null, statusAt = 0, statusTimer = null, statusWarned = false;
  function statusJson() {
    var json;
    try { json = JSON.stringify(store.status()); } catch (e) { console.error('[overlaify] status error', e); return null; }
    if (json === undefined) json = 'null';
    if (json.length > STATUS_CHARS) {
      if (!statusWarned) console.warn('[overlaify] status is ' + json.length + ' characters of JSON; the control page only takes ' + STATUS_CHARS);
      statusWarned = true;
      return null;
    }
    return json;
  }
  function reportStatus(fresh) {
    if (!store || !store.status || !liveRole.leader || !liveWs || liveWs.readyState !== 1) return;
    clearTimeout(statusTimer);
    var wait = statusAt + 1000 - Date.now();
    if (wait > 0) { statusTimer = setTimeout(reportStatus, wait); return; }
    var json = statusJson();
    if (json === null || (json === statusSent && fresh !== true)) return;
    statusSent = json; statusAt = Date.now();
    liveWs.send('{"t":"status","status":' + json + '}');
  }
  // The leader's whole store state, for the other copies and the control pages' mirrors: sent only while anyone
  // watches, when it changes (at most twice a second) and whenever the room says who watches. One over
  // STATE_CHARS of JSON is not sent; those copies and mirrors run on their own.
  var STATE_CHARS = 32000;
  var stateSent = null, stateAt = 0, stateTimer = null, stateWarned = false;
  function reportState(fresh) {
    if (!store || !liveRole.leader || !liveRole.watchers || !liveWs || liveWs.readyState !== 1) return;
    clearTimeout(stateTimer);
    var wait = stateAt + 500 - Date.now();
    if (wait > 0) { stateTimer = setTimeout(function () { reportState(fresh); }, wait); return; }
    var json;
    try { json = JSON.stringify(store._snapshot()); } catch (e) { return; }
    if (json.length > STATE_CHARS) {
      if (!stateWarned) console.warn('[overlaify] the state is ' + json.length + ' characters of JSON; copies and control pages only follow up to ' + STATE_CHARS);
      stateWarned = true;
      return;
    }
    if (json === stateSent && fresh !== true) return;
    stateSent = json; stateAt = Date.now();
    liveWs.send('{"t":"state","state":' + json + '}');
  }
  // A key pressed on a control page runs at the room's time, under the room's id, in every copy and mirror.
  function actionExtra(m, extra) {
    if (isFinite(m.at) && m.at > 0) extra.timestamp = m.at;
    if (typeof m.id === 'string' && m.id) extra.key = 'action:' + m.id;
    return extra;
  }
  // While anyone follows, the leader resends its state now and then, so a copy that got ahead of it comes back.
  var stateBeat = null;
  function connectLive() {
    var live = window.OVERLAIFY_LIVE;
    if (!live || !live.room || inFrame || O.isTest || !('WebSocket' in window)) return;
    var ws, ping;
    try {
      ws = new WebSocket((location.protocol === 'http:' ? 'ws:' : 'wss:') + '//' + location.host + '/api/live/' +
        encodeURIComponent(live.room) + '?role=overlay' + (/\bOBS\//.test(navigator.userAgent) ? '&obs=1' : ''));
    } catch (e) { return; }
    liveWs = ws;
    liveRole = { leader: true, watchers: 0 };
    ws.onopen = function () {
      liveBackoff = 1000;
      ping = setInterval(function () { ws.send('ping'); }, 30000);
      clearInterval(stateBeat);
      stateBeat = setInterval(function () { reportState(true); }, 15000);
      reportSources();
      statusAt = 0;
      reportStatus(true);
    };
    ws.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m) return;
      if (m.t === 'role') {
        var was = liveRole.leader;
        liveRole = { leader: !!m.leader, watchers: Number(m.watchers) || 0 };
        if (liveRole.leader && !was) { statusAt = 0; reportStatus(true); }
        stateAt = 0;
        reportState(true);
        return;
      }
      if (m.t === 'state') { if (store && !liveRole.leader) store._adopt(m.state); return; }
      if (m.t !== 'action' || typeof m.name !== 'string') return;
      O.dispatch(m.name, m.value, actionExtra(m, { live: true }));
      ws.send(JSON.stringify({ t: 'acted', id: m.id, name: m.name, handled: hasHandler('action:' + m.name) }));
    };
    ws.onclose = function () {
      clearInterval(ping);
      clearInterval(stateBeat);
      setTimeout(connectLive, liveBackoff);
      liveBackoff = Math.min(liveBackoff * 2, 30000);
    };
  }

  /* ------------------------------------------------------------------ */
  /* Editor bridge + test mode                                           */
  /* ------------------------------------------------------------------ */
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (d && d.__overlaify === 'action' && typeof d.name === 'string') {
      O.dispatch(d.name, d.value, actionExtra(d, {}));
      if (e.source) e.source.postMessage({ __overlaify: 'acted', name: d.name, handled: hasHandler('action:' + d.name) }, '*');
      return;
    }
    // The control page's mirror follows the overlay running in OBS.
    if (d && d.__overlaify === 'state' && inFrame && e.source === window.parent) {
      if (store) store._adopt(d.state); else frameState = d.state;
      return;
    }
    if (!d || d.__overlaify !== 'simulate' || typeof d.type !== 'string') return;
    O.simulate(d.type, d.data);
    // Tell the editor whether anything listened, so it can flag events this overlay ignores.
    var types = d.type === 'cheer' || d.type === 'tip' ? ['cheer', 'tip', '*'] : [d.type, '*'];
    var handled = types.some(hasHandler);
    if (e.source) e.source.postMessage({ __overlaify: 'simulated', type: d.type, handled: handled }, '*');
  });

  // An action or event the store has a handler for counts as handled.
  function hasHandler(type) {
    return (listeners[type] || []).length > 0 || (!!store && store._handles(type));
  }

  function startTestMode() {
    var weights = [['chat', 10], ['follow', 2], ['sub', 2], ['cheer', 2], ['gift', 1], ['giftbomb', .5], ['raid', .5]];
    var total = weights.reduce(function (s, w) { return s + w[1]; }, 0);
    (function tick() {
      var r = Math.random() * total, type = 'chat';
      for (var i = 0; i < weights.length; i++) { r -= weights[i][1]; if (r <= 0) { type = weights[i][0]; break; } }
      O.simulate(type);
      setTimeout(tick, type === 'chat' ? rnd(900, 2200) : rnd(2500, 4500));
    })();
  }

  function hint() {
    if (O.sources.length || O.isTest || inFrame) return;
    var el = document.createElement('div');
    el.textContent = 'Overlaify: add ?channel=YOUR_TWITCH_NAME to this URL';
    el.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;font:600 16px system-ui,sans-serif;color:#0b0a10;background:#c6ff3d;padding:10px 14px;border-radius:8px';
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 15000);
  }

  O.sources = readSources();
  window.Overlaify = O;

  function boot() {
    // Let overlay code register listeners first.
    setTimeout(function () {
      startSources();
      connectLive();
      if (O.isTest) startTestMode();
      if (document.body) hint();
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
