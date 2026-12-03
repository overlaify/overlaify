# Overlaify Overlay Spec — v1

An Overlaify overlay is one HTML document that runs as an OBS Browser Source. Anything that follows this spec
— written in Overlaify Studio, by another AI, or by hand — can be hosted on Overlaify, previewed with simulated
events, configured from a properties panel and controlled live from a control page.

The spec has three parts:

1. **The document**: what the HTML file may contain.
2. **The runtime**: the `Overlaify` SDK the overlay talks to, and the events it receives.
3. **The manifest**: a JSON block in which the overlay declares its properties and live actions.

`src/lib/validate.js` checks an overlay against this spec. Each rule below names the code it reports.
**Errors** break the overlay on Overlaify and must be fixed. **Warnings** are quality problems.

---

## 1. The document

| Rule | Code |
|---|---|
| One complete HTML document (`<!doctype html><html>…</html>`). | `not_html` (warning) |
| A short overlay name in `<title>`. | `title_missing` (warning) |
| At most 80 KB (80,000 bytes), so that Studio can still edit it. | `too_large` |
| All CSS and JS inline. The one `<script src>` allowed is the SDK, `https://www.overlaify.com/sdk/v1/overlaify.js` (or `/sdk/v1/overlaify.js`), so the file also runs on its own; Overlaify replaces it with its own copy when hosting. | `external_script` |
| No external files: stylesheets, images, audio, video, iframes, CSS `url()`/`@import`. The only hosts allowed are Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`) and Twitch emotes (`static-cdn.jtvnw.net`). Images uploaded in Studio are allowed too, at their `https://www.overlaify.com/api/asset/<user>/<id>` URL. Use `data:` URLs, inline SVG, canvas or emoji for anything else. | `external_resource` |
| No `<iframe>`, `<object>` or `<embed>`. | `embedded_frame` |
| Other URLs in the code (outside tags) point only at those hosts. | `external_url` (warning) |
| No network calls (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`): events come from the SDK. | `network_access` (warning) |
| No user interaction or dialogs (`alert`, `confirm`, `prompt`): the overlay just runs. | `blocking_dialog` (warning) |

Guidelines (not checked):

- The canvas is 1920×1080. `html` and `body`: `margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent`.
  Paint a full-screen background only for full scenes (Starting soon, BRB).
- Never insert user text as raw HTML. Use `Overlaify.escape(str)` or `textContent`, and `Overlaify.renderMessage(text, emotes)` for chat with emotes.
- Keep live state that should survive a refresh in the store (section 2, "State"), not in `localStorage`: hosted
  overlays run in a sandboxed, opaque origin where storage throws. Wrap any other `localStorage`/`sessionStorage`
  use in `try/catch`.
- Animate with `transform` and `opacity`. Keep text readable over gameplay (contrast, outline or shadow, large sizes).

## 2. The runtime

Overlaify injects the SDK before the overlay's own scripts, so a global `Overlaify` object is always there.
Each spec version has its own SDK URL, `/sdk/v1/overlaify.js` for this one, so overlays written for it keep
working when a later spec changes the runtime. `Overlaify.spec` is the version the loaded SDK implements.

```
Overlaify.on(type, handler)           subscribe; returns an unsubscribe function. '*' receives every event once.
Overlaify.off(type, handler)
Overlaify.queue(handler, { gap })     returns enqueue(event); runs handler one event at a time. handler may be
                                      async or return ms to wait. Use it for alerts so they never overlap.
Overlaify.param(key, fallback)        a property's value; number and boolean fallbacks coerce the type.
Overlaify.media(key)                  the URL of the picture set for a manifest media slot, or '' (see Media).
Overlaify.action(name, fn)            handle a manifest action; fn(value, event) gets the action's input value.
Overlaify.dispatch(name, value?)      run an action from the overlay's own code (e.g. a chat command).
Overlaify.escape(str)                 HTML-escape.
Overlaify.renderMessage(text, emotes) safe HTML with Twitch emote <img class="ov-emote">.
Overlaify.chime(kind, volume?)        built-in sound: 'alert' | 'pop' | 'coin' | 'fanfare' | 'low'. Respects mute.
Overlaify.sleep(ms)                   Promise delay.
Overlaify.simulate(type, overrides?)  emit a fake event (used by previews).
Overlaify.channel                     Twitch channel login ('' in previews).
Overlaify.sources                     the connected sources: [{ platform, channel, connected }].
Overlaify.isTest                      true when random test events are running.
Overlaify.store(def)                  the overlay's live state; see "State" below.
Overlaify.now() / random()            in a store handler: the event's time / seeded randomness. Elsewhere: local.
Overlaify.fx(name, data?)             a one-shot effect; Overlaify.on('fx:<name>', e => …) gets { data }.
Overlaify.after(ms, name, data?)      in a store handler: run timers[name] later. Overlaify.cancel(name) drops it.
```

### Events

Events have the same shape whatever platform they come from, so an overlay works on every platform
Overlaify connects to without knowing which one it is on. Today that is Twitch; more will follow without a new
spec version.

Every event has `type`, `id`, `timestamp`, `platform` (`'twitch'`), `user` (login), `userId` (`''` when
unknown), `name` (display name), `color` (hex or `null`) and `simulated` (boolean). Simulated events look like
Twitch events. `timestamp` is when the platform sent it (Twitch's own send time), so it is the same in every
running copy; a key pressed on the control page has the live room's time. Platform events and pressed keys also
carry `key`, the same in every copy, so a store never runs one twice.

| Type | Extra fields |
|---|---|
| `chat` | `message`, `emotes`, `badges: string[]`, `isMod`, `isSub`, `isVip`, `isBroadcaster`, `bits`, `action` |
| `follow` | — |
| `sub` | `months`, `tier: 'prime' \| '1' \| '2' \| '3'`, `message` |
| `gift` | `recipient`, `recipientName`, `tier`, `anonymous` |
| `giftbomb` | `count`, `tier` (Twitch also sends one `gift` per recipient afterwards) |
| `tip` | `amount`, `currency`, `kind`, `usd`, `display`, `message`, `emotes` |
| `cheer` | `bits`, `message`, `emotes` (Twitch only) |
| `raid` | `viewers` |

`tip` is money from a viewer on any platform. `amount` is in `currency`, which is `'bits'` for Twitch bits or an
ISO code such as `'USD'`; `kind` names the platform's feature (`'bits'` on Twitch); `usd` is the approximate
value in US dollars, for thresholds and sizing; `display` is ready to show, such as `"500 bits"`. Twitch bits
fire both `cheer` and `tip`. Handle `tip` in new overlays so they also count tips from other platforms, and
never both, or bits count twice (`cheer_and_tip`, warning). `'*'` gets Twitch bits once, as the `cheer`.

Lifecycle events, not included in `'*'`: `connected`, `disconnected`, with `platform` and `channel`; they fire
for each source. Besides those, `action:<name>` and `fx:<name>`, subscribing to any other name (or a store
`events` handler for one) is reported as `unknown_event` (warning).

### Where values come from

- **Properties** saved by the streamer arrive as `window.OVERLAIFY_CONFIG`. URL query parameters override them.
  Both are read with `Overlaify.param`.
- Reserved keys, always provided by the platform: `channel`, `sources`, `volume`, `mute`, `test`.
- **Sources** say where events come from: `OVERLAIFY_CONFIG.sources`, a list of `{ platform, channel }`,
  plus `?channel=` as a Twitch source. One overlay can listen to several at once.
- **Actions** come from the control page (`/c/:id`), the preview's keys, or `Overlaify.dispatch`.

### State

Overlays with live state (scores, counters, goals, timers, rounds, players) keep it in one store, so it
survives an OBS refresh and the same file works in a browser, in `overlaify dev` and on Overlaify. Its handlers
are grouped like the manifest:

```js
const store = Overlaify.store({
  version: 1,                                   // bump when the state's shape changes; older saves are dropped
  state: () => ({ count: Overlaify.param('start', 0), endsAt: 0 }),   // the starting state
  actions: {                                    // (state, value, event), one per manifest action
    add: (s, n) => { s.count += Number(n) || 1; Overlaify.fx('bump'); },
    start: s => { s.endsAt = Overlaify.now() + 60000; Overlaify.after(60000, 'end'); },
    reset: s => { s.count = 0; }
  },
  events: {                                     // (state, event), platform events by type
    sub: s => { store.actions.add(s, 5); },      // handlers are plain functions and can call each other
    chat(s, e) { if (e.isMod && e.message === '!reset') store.actions.reset(s); }
  },
  timers: {                                     // (state, data), run by Overlaify.after
    end: s => { s.endsAt = 0; }
  }
});

store.render((s, prev) => { /* draw s; prev is null the first time */ });
Overlaify.on('fx:bump', () => Overlaify.chime('pop'));
```

- The store gets every event and action before `Overlaify.on` listeners. `events['*']` gets the events without
  their own handler, as `Overlaify.on('*')` does: Twitch bits once, as `cheer`.
- Handlers change `s` in place, or return a new state. They run on a copy: one that throws changes nothing.
- **Handlers are pure.** No DOM, no network, and no `Date.now()` or `Math.random()`. Inside a handler,
  `Overlaify.now()` is the event's time, `Overlaify.random()` is seeded and saved with the state, and
  `Overlaify.fx()` fires once the change is applied. That way the same events give the same state wherever
  they run. Outside handlers, as in `render`, `now()` and `random()` are the local clock and plain randomness.
  The validator warns (`store_impure`) about `Math.random()`, `Date.now()`, `new Date()` and `performance.now()`
  inside the `Overlaify.store(…)` call.
- Keep the state plain JSON (objects, arrays, numbers, strings, booleans). Store times as absolute
  timestamps (`endsAt`) and draw countdowns from `endsAt - Overlaify.now()`.
- Things that happen later are timers, not `setTimeout`: `Overlaify.after(ms, name, data)` in a handler runs
  `timers[name]` at that time, also after a refresh. `Overlaify.cancel(name)` drops it.
- `render(state, prev)` must draw any state from scratch, because a refresh starts from a saved state. Compare
  with `prev` to pick an animation. Play sounds and one-off animations from `fx`, not from `render`.
- Handle chat commands in `events.chat`. Don't call `Overlaify.dispatch` from listeners to change state.
- The store runs its actions for their keys itself. An `Overlaify.action` with the name of a store action runs it a
  second time on every key press (`action_twice`).
- Draw with `store.render(fn)` (or `store.subscribe(fn)`): a `render` key inside `Overlaify.store({ … })` is
  not read, so a store that is never rendered draws nothing (`store_unrendered`). The store has no `state`
  property; `store.state` is an error (`store_state`): use `store.getState()`.
- `store` also has `getState()` (a copy of the state: changing it changes nothing), `subscribe(fn)` (no first call), `actions`, `dispatch(name, value)` and
  `reset()` (back to the starting state).
- One store per overlay. Overlays that don't call `Overlaify.store` work as before.
- **Status for the control page** (optional): `status: s => …` next to `actions` and `timers` returns any JSON
  value, which the streamer sees on the overlay's live control page and in the Control tab of its page in My
  overlays (from OBS once it runs there, from the preview before that): the current round, the answer, a
  leaderboard. It runs on a copy of the state after every change, stays pure like a handler, and is sent only
  when it changes, at most once a second. `null` (or `undefined`) shows nothing.

  The page draws it by its shape, as text: an object as named lines (its keys are the labels), an array of
  arrays or of flat objects as a table (an object's keys are the column heads), other arrays as a list, and plain
  values as text (`null` as —, booleans as Yes / No). The only limits are 8,000 characters of JSON and 16 levels
  of nesting; a bigger status is not sent (the console says so). Only people who may control the overlay see it,
  so it may show what the stream must not, such as the answer.

  ```js
  status: s => ({
    round: s.round,
    answer: s.word,
    leaderboard: s.top.map((p, i) => ({ rank: i + 1, name: p.name, wins: p.wins }))
  })
  ```
- **Several copies, one state.** The same overlay can run in more than one place: two scenes in OBS, a browser
  tab, the mirror on its control page. One copy leads: the first in OBS, else the first to connect. While
  anything follows it, the leader sends its whole state (seed and timers included) through the live room, when
  it changes (at most twice a second) and every 15 seconds; the others take it over. They still run every
  event and key themselves, so alerts play at once in each, and the leader's state corrects any difference. Only
  the leader's status reaches the control page. A state over 32,000 characters of JSON is not sent (the console
  says so); copies then run on their own. Nothing about the state is kept on the server.
- Today the state is saved in `localStorage` where the page has it (`overlaify dev`, a local file) and kept in
  memory on hosted overlays. Saving on Overlaify itself is planned; overlays need no changes for it.

## 3. The manifest

The overlay declares itself in a JSON block in `<head>`, before its own scripts:

```html
<script type="application/json" id="overlaify-manifest">
{
  "spec": 1,
  "properties": [ ... ],
  "actions": [ ... ]
}
</script>
```

| Rule | Code |
|---|---|
| Overlays that read properties or handle actions have a manifest. Without one, the streamer gets no properties panel or keys. | `manifest_missing` (warning) |
| At most one manifest block. | `manifest_duplicate` |
| `type="application/json"`, so the browser does not run it. | `manifest_type` |
| Valid JSON object: double quotes, no comments, no trailing commas. | `manifest_json` |
| `"spec": 1`. | `spec_missing` (warning), `spec_version` |
| `properties`, `actions` and `media` are arrays when present. | `manifest_shape` |
| `properties` was called `settings` before; an old manifest with `settings` and no `properties` still works. | `manifest_settings` (warning) |
| No other top-level keys. | `manifest_unknown_key` (warning) |

### Properties

Properties are the overlay's starting state. The streamer edits them in a panel; the overlay reads each one with
`Overlaify.param(key, fallback)`, using the manifest's default as the fallback.

```json
{ "key": "color", "label": "Fill color", "type": "color", "default": "#ff4f8b",
  "swatches": ["#ff4f8b", "#ffb547", "#c6ff3d"], "group": "Look", "desc": "Bar and glow." }
```

| Field | Rule | Code |
|---|---|---|
| `key` | Required. Letters, digits, `_` or `-`, starting with a letter, at most 40 characters. Unique. | `property_key`, `property_duplicate` |
| | Not a reserved key (`channel`, `volume`, `mute`, `test`). | `property_reserved` |
| `label` | Short name shown in the panel. | `property_label` (warning) |
| `type` | `text`, `number`, `toggle`, `color`, `select`, `segmented` or `range`. | `property_type` |
| `default` | Required, and matching the type (see below). | `property_default_missing` (warning), `property_default` |
| `desc`, `group` | Optional strings. `group` puts properties under a heading; use groups once there are more than about 4 properties. | `property_field` (warning) |

By type:

| Type | Default | Other fields |
|---|---|---|
| `text` | string | — |
| `number` | number | — |
| `toggle` | boolean; read with a boolean fallback | — |
| `color` | `#rrggbb` | `swatches`: optional array of `#rrggbb` presets (`property_swatches`) |
| `select` | one of the option values | `options`: non-empty array (`property_options`) |
| `segmented` | one of the option values | `options`: 2–4 short choices (`property_options`; more than 4 is a warning) |
| `range` | number within `min`–`max` | `min` and `max` required, `min < max`, `step > 0`, optional `unit` (`property_range`) |

Options are plain values (`"subs"`) or `{ "value": "subs", "label": "Subs" }`.

Consistency with the code:

- Every property is read with `Overlaify.param('key', …)`. → `property_unused` (warning)
- Every `Overlaify.param('key', …)`, other than reserved keys, is declared as a property. → `param_undeclared` (warning)

### Actions

Actions change the overlay while it runs (pause, add time, reset, show a message). They appear as keys on the
control page. Add them only when the overlay has state worth controlling live: timers, counters, goals, queues
or toggled scenes.

```json
{ "name": "add", "label": "Add", "input": { "type": "number", "label": "Amount", "default": 1, "step": 1, "min": 1 } }
```

| Field | Rule | Code |
|---|---|---|
| `name` | Required, same format as property keys, unique. | `action_name`, `action_duplicate` |
| `label` | The key's text. | `action_label` (warning) |
| `group` | Optional heading. | `action_field` (warning) |
| `style` | `primary` (default), `secondary` (less used half of a pair) or `danger` (resets and clears). | `action_style` |
| `confirm` | `true` or a short question. The key asks for a second press. Use it on anything that throws away progress. | `action_confirm` |
| `wide` | `true` makes the key take a full row. | `action_field` (warning) |
| `input` | `{ type: number \| text \| select, label, default, min?, max?, step?, options? }`: a value sent with the action. `select` needs `options`, and a `number` default must be a number. | `action_input` |

Consistency with the code:

- Every action has a handler: `Overlaify.action('name', fn)`, or `actions.name` in the store. Otherwise its key does
  nothing. → `action_unhandled`
- Every handler is declared in the manifest, unless it is only dispatched from the overlay's own code. → `action_undeclared` (warning)

### Media

Media are the graphics an overlay draws that the streamer can swap for their own picture without changing the
overlay: the scene background and each panel's background, a mascot, a logo, objects (a trophy, a rocket), decorative
icons. Text, live content (names, counts, a progress fill) and particles made in code are not media. The streamer sets each one in the Media panel (Studio and My overlays). A Media resource belongs to the streamer and has
versions, so one picture can serve several overlays and an older version can come back. The overlay reads the
current picture's URL with `Overlaify.media(key)`, which is `''` until one is set.

```json
{ "key": "background", "label": "Background", "type": "image", "aspect": "16:9",
  "prompt": "neon cyberpunk city at night, rain" }
```

| Field | Rule | Code |
|---|---|---|
| `key` | Required, same format as property keys, unique among media. | `media_key`, `media_duplicate` |
| `label` | Short name shown in the Media panel. | `media_label` (warning) |
| `type` | `image`. (`video` is reserved for a later version.) | `media_type` |
| `aspect` | Optional: `16:9`, `9:16`, `1:1`, `4:3`, `3:4` or `21:9`, the shape the picture is shown at. | `media_aspect` |
| `transparent` | Optional `true` for a cut-out picture (mascot, logo) that sits on the scene. | `media_field` |
| `prompt` | Optional string: a description of a picture that suits the design, the starting point for generating one. | `media_field` (warning) |

A slot is an element with `data-media="key"` whose children are the overlay's own drawing of the subject (CSS,
inline SVG). That drawing is the default look, so the overlay looks finished with no picture set. When the streamer
sets one, the SDK hides the children (they keep the box's size) and shows the picture over the whole box: `cover`,
or `contain` for a `transparent` slot; `data-fit="cover|contain"` on the element overrides. A picture that fails to
load leaves the drawing showing. Slots added to the page later are filled too.

```html
<div class="trophy" data-media="trophy"><svg viewBox="0 0 100 100">…</svg></div>
```

The slot element has its size and position in CSS. The drawing is its children, or its own `background` and
`::before`/`::after`, which the SDK also hides (with its `box-shadow`) once a picture is set; a border stays.
`border-radius` and `overflow: hidden` shape the picture; animations on it move the picture too. A slot holds only its drawing, never text, live content or another slot: a panel's background is a slot
layer behind the panel's content, its sibling. For anything else, `Overlaify.media(key)` returns the
picture's URL, `''` while none is set. Viewers see the overlay too, so it never shows a broken image or an "upload a
picture" message. Text over a picture has its own semi-transparent backing or a strong shadow.

Consistency with the code:

- Every media slot is used, by a `data-media="key"` element or `Overlaify.media('key')`. → `media_unused` (warning)
- Every slot used in the code is declared in the manifest's media. → `media_undeclared` (warning)
- A `data-media` element has the overlay's own drawing, inside it or in CSS on it. → `media_fallback` (warning)
- A `data-media` element has no other `data-media` element inside it. → `media_nested` (warning)

---

## Versioning

This is spec version 1. Additions that old overlays can ignore (new event types, new property types, new
optional fields) keep the version number. Changes that would break an existing overlay raise it and
get a new SDK URL (`/sdk/v2/…`); `/sdk/v1/overlaify.js` stays as it is for v1 overlays.
