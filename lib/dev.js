// `overlaify dev <file>`: a local Overlaify for one overlay file.
//   /           the dev page: preview with simulated events, properties panel, action keys, spec check
//   /overlay    the overlay as OBS should load it: SDK and saved properties injected, reloads on save
//   /api/live/  the SDK's live-control socket, so action keys reach every copy running in OBS
//   /assets/    the site's own panel scripts and styles (assets/ui, copied by `npm run sync`)
//   /media/     pictures picked in the Media panel for the overlay's media slots
// Properties are saved next to the file in .overlaify/<name>.json; media in .overlaify/<name>.media.json, with the
// pictures in .overlaify/<name>-media/.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, watch } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateOverlay, overlayManifest, mediaOf, MEDIA_TYPES, MEDIA_ASPECTS } from './validate.js';
import { acceptWebSocket } from './ws.js';

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..');
const SDK_PATH = join(PKG, 'assets/sdk/v1/overlaify.js');
const DEV_PAGE = join(PKG, 'lib/dev.html');
const UI_DIR = join(PKG, 'assets/ui');
const TYPES = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif' };
const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_VERSIONS = 30;
// The Media panel (assets/ui/media.js) asks the site's address for a project's media; here there is one project.
const MEDIA_API = /^\/api\/my\/overlays\/[^/]+\/media$/;
const ROOM = 'local';

export function dev(file, { port = 4545, host = '127.0.0.1', channel } = {}) {
  file = resolve(file);
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  const base = join(dirname(file), '.overlaify', basename(file).replace(/\.html?$/i, ''));
  const settingsFile = base + '.json';
  const mediaFile = base + '.media.json';
  const mediaDir = base + '-media';

  const overlays = new Set(); // live sockets from running copies of the overlay
  const streams = new Set(); // server-sent event streams: dev pages and overlays waiting to reload

  const readSettings = () => {
    try { return JSON.parse(readFileSync(settingsFile, 'utf8')); } catch { return {}; }
  };
  if (channel) saveSettings({ ...readSettings(), channel });

  function saveSettings(values) {
    mkdirSync(dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, JSON.stringify(values, null, 2) + '\n');
  }

  // Media: { [slotKey]: { versions: [{ file, at, source }], current } }, like the site's resources but one per slot.
  const readMedia = () => {
    try { return JSON.parse(readFileSync(mediaFile, 'utf8')) || {}; } catch { return {}; }
  };
  function saveMedia(m) {
    mkdirSync(dirname(mediaFile), { recursive: true });
    writeFileSync(mediaFile, JSON.stringify(m, null, 2) + '\n');
  }
  // What Overlaify.media(key) returns: { key: url } for each filled slot.
  function mediaUrls() {
    const out = {};
    for (const [key, m] of Object.entries(readMedia())) {
      const v = m?.versions?.[m.current];
      if (v) out[key] = '/media/' + encodeURIComponent(v.file);
    }
    return out;
  }
  function slotsOf(html) {
    return mediaOf(overlayManifest(html)).filter((x) => x && typeof x.key === 'string' && MEDIA_TYPES.includes(x.type)).map((x) => {
      const slot = { key: x.key, label: String(x.label || x.key), type: x.type };
      if (MEDIA_ASPECTS.includes(x.aspect)) slot.aspect = x.aspect;
      if (x.transparent === true) slot.transparent = true;
      if (typeof x.prompt === 'string' && x.prompt.trim()) slot.prompt = x.prompt.trim();
      return slot;
    });
  }
  // The Media panel's list, in the shape the site's GET /api/my/overlays/:id/media answers.
  function mediaSlots() {
    const media = readMedia();
    return slotsOf(readFileSync(file, 'utf8')).map((slot) => {
      const m = media[slot.key];
      if (!m?.versions?.length) return { ...slot, media: null };
      const url = (v) => '/media/' + encodeURIComponent(v.file);
      return {
        ...slot,
        media: {
          id: slot.key,
          url: m.versions[m.current] ? url(m.versions[m.current]) : null,
          version: m.current + 1,
          current: m.current,
          versions: m.versions.map((v) => ({ url: url(v), at: v.at, source: v.source })),
          usedBy: [{ projectId: 'local', title: basename(file) }]
        }
      };
    });
  }
  function changeMedia(body) {
    const slot = slotsOf(readFileSync(file, 'utf8')).find((x) => x.key === body?.key);
    if (!slot) return { error: 'This overlay has no media by that name.', status: 404 };
    const media = readMedia();
    const m = media[slot.key] || { versions: [], current: 0 };
    if (typeof body.asset === 'string') {
      if (!/^[a-z0-9]+\.(png|jpg|webp|gif)$/.test(body.asset) || !existsSync(join(mediaDir, body.asset))) {
        return { error: 'Upload the image first.', status: 400 };
      }
      m.versions.push({ file: body.asset, at: new Date().toISOString(), source: 'upload' });
      if (m.versions.length > MAX_VERSIONS) m.versions.splice(0, m.versions.length - MAX_VERSIONS);
      m.current = m.versions.length - 1;
      media[slot.key] = m;
    } else if (Number.isInteger(body.use)) {
      if (!m.versions[body.use]) return { error: 'That version is gone.', status: 404 };
      m.current = body.use;
      media[slot.key] = m;
    } else if (body.clear === true) {
      delete media[slot.key];
    } else if (body.separate === true) {
      // One overlay here: its pictures are already its own.
    } else {
      return { error: 'Say what to change: asset, use or clear.', status: 400 };
    }
    saveMedia(media);
    return null;
  }

  function broadcast(event, data = {}) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of streams) res.write(msg);
  }

  function presence() {
    const list = [...overlays];
    return { overlays: list.length, obs: list.filter((o) => o.obs).length };
  }

  function state() {
    const html = readFileSync(file, 'utf8');
    const { ok, errors, warnings } = validateOverlay(html);
    // As the site's panels read it: properties, actions, media, and whether it plays sound.
    const manifest = overlayManifest(html);
    return {
      file,
      name: basename(file),
      bytes: Buffer.byteLength(html),
      check: { ok, errors, warnings },
      manifest,
      settings: readSettings(),
      ...presence()
    };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, 'text/html', readFileSync(DEV_PAGE));
      if (req.method === 'GET' && url.pathname === '/overlay') {
        // The Media panel's thumbnails (?media_slot=) are only pictures: they don't join the live room.
        const thumb = url.searchParams.has('media_slot');
        return send(res, 200, 'text/html', serveOverlay(readFileSync(file, 'utf8'), readSettings(), mediaUrls(), !thumb), { 'cache-control': 'no-store' });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
        const name = url.pathname.slice('/assets/'.length);
        if (!/^[\w.-]+$/.test(name) || !existsSync(join(UI_DIR, name))) return send(res, 404, 'text/plain', 'Not found');
        return send(res, 200, TYPES[extname(name)] || 'application/octet-stream', readFileSync(join(UI_DIR, name)), { 'cache-control': 'no-store' });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
        const name = decodeURIComponent(url.pathname.slice('/media/'.length));
        if (!/^[a-z0-9]+\.(png|jpg|webp|gif)$/.test(name) || !existsSync(join(mediaDir, name))) return send(res, 404, 'text/plain', 'Not found');
        return send(res, 200, TYPES[extname(name)], readFileSync(join(mediaDir, name)), { 'cache-control': 'public, max-age=31536000, immutable' });
      }
      if (req.method === 'PUT' && url.pathname === '/api/asset') {
        const ext = IMAGE_EXT[String(req.headers['content-type'] || '').split(';')[0].trim()];
        if (!ext) return sendJson(res, { error: 'Use a PNG, JPEG, WebP or GIF image.' }, 400);
        const bytes = await readBody(req, MAX_IMAGE);
        if (!bytes) return sendJson(res, { error: 'That image is too big (3 MB at most).' }, 413);
        const id = randomBytes(8).toString('hex') + ext;
        mkdirSync(mediaDir, { recursive: true });
        writeFileSync(join(mediaDir, id), bytes);
        return sendJson(res, { id });
      }
      if (MEDIA_API.test(url.pathname) && req.method === 'GET') return sendJson(res, { slots: mediaSlots() });
      if (MEDIA_API.test(url.pathname) && req.method === 'POST') {
        const fail = changeMedia(await readJson(req));
        if (fail) return sendJson(res, { error: fail.error }, fail.status);
        broadcast('reload');
        return sendJson(res, { slots: mediaSlots() });
      }
      if (req.method === 'GET' && /^\/sdk\/(v1\/)?overlaify\.js$/.test(url.pathname)) {
        return send(res, 200, 'text/javascript', readFileSync(SDK_PATH));
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return sendJson(res, state());
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const body = await readJson(req);
        const values = {};
        for (const [k, v] of Object.entries(body.settings || {})) {
          if (v !== '' && v != null) values[k] = String(v);
        }
        saveSettings(values);
        broadcast('reload');
        return sendJson(res, { settings: values });
      }
      if (req.method === 'POST' && url.pathname === '/api/action') {
        const { name, value } = await readJson(req);
        if (typeof name !== 'string' || !name) return sendJson(res, { error: 'name is required' }, 400);
        const id = Math.random().toString(36).slice(2, 10);
        const msg = JSON.stringify({ t: 'action', id, name, value: value ?? null });
        for (const o of overlays) o.ws.send(msg);
        return sendJson(res, { id, to: overlays.size });
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: presence\ndata: ${JSON.stringify(presence())}\n\n`);
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }
      send(res, 404, 'text/plain', 'Not found');
    } catch (err) {
      sendJson(res, { error: err.message }, 500);
    }
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== `/api/live/${ROOM}` || url.searchParams.get('role') !== 'overlay') {
      return socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    }
    const entry = { obs: url.searchParams.get('obs') === '1', ws: null };
    entry.ws = acceptWebSocket(req, socket, {
      onMessage(ws, text) {
        if (text === 'ping') return ws.send('pong');
        let m;
        try { m = JSON.parse(text); } catch { return; }
        if (m && m.t === 'acted') broadcast('acted', { id: m.id, name: m.name, handled: !!m.handled });
      },
      onClose() {
        overlays.delete(entry);
        broadcast('presence', presence());
      }
    });
    if (!entry.ws) return;
    overlays.add(entry);
    broadcast('presence', presence());
  });

  // Editors often save by replacing the file, which ends a plain fs.watch on it; watching the folder survives that.
  let timer = null;
  watch(dirname(file), (event, name) => {
    if (name !== basename(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => broadcast('reload'), 80);
  });

  return listen(server, port, host);
}

// Tries the next ports when one is taken.
function listen(server, port, host, tries = 10) {
  return new Promise((resolvePort, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' && tries > 1) resolvePort(listen(server, port + 1, host, tries - 1));
      else reject(err);
    });
    server.listen(port, host, () => resolvePort(port));
  });
}

// The overlay as the hosted /o/:id serves it: its own SDK tag swapped for the local SDK, with saved settings
// and the live room set first. A small script reloads it when the file or its settings change.
export function serveOverlay(html, settings, media = {}, live = true) {
  html = html.replace(/<script[^>]*src=["'][^"']*overlaify(\.min)?\.js["'][^>]*>\s*<\/script>\n?/gi, '');
  const cfg = Object.keys(settings).length
    ? `<script>window.OVERLAIFY_CONFIG=${JSON.stringify(settings).replace(/</g, '\\u003c')}</script>` : '';
  const tag = cfg +
    (Object.keys(media).length ? `<script>window.OVERLAIFY_MEDIA=${JSON.stringify(media).replace(/</g, '\\u003c')}</script>` : '') +
    (live ? `<script>window.OVERLAIFY_LIVE=${JSON.stringify({ room: ROOM })}</script>` : '') +
    '<script src="/sdk/v1/overlaify.js"></script>' +
    `<script>try{new EventSource('/events').addEventListener('reload',function(){location.reload()})}catch(e){}</script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}\n${tag}`);
  return tag + '\n' + html;
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, ...headers });
  res.end(body);
}

function sendJson(res, data, status = 200) {
  send(res, status, 'application/json', JSON.stringify(data), { 'cache-control': 'no-store' });
}

// The raw body, or null once it is over max bytes.
function readBody(req, max) {
  return new Promise((ok, fail) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= max) chunks.push(c);
    });
    req.on('end', () => ok(size > max ? null : Buffer.concat(chunks)));
    req.on('error', fail);
  });
}

function readJson(req) {
  return new Promise((ok, fail) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try { ok(body ? JSON.parse(body) : {}); } catch { fail(new Error('Invalid JSON body')); }
    });
  });
}
