// DEV HARNESS FOR VERIFICATION ONLY. NOT PRODUCT CODE. Do not ship or depend on it.
//
// Serves the native UI's web build on 127.0.0.1 and bridges the page to a local
// `noop app-server` daemon (unix socket, JSONL JSON-RPC) over HTTP: POST /rpc for the
// Agent Protocol calls the UI makes and GET /watch (SSE of `{ cursor, events }`) for
// thread watches. Every bridge call needs the random per-start token from the printed
// URL and a request from this page's own origin. No dependencies beyond Node.
//
//   node apps/native/web-dev/serve.mjs [--dist DIR] [--port N] [--socket PATH] [--fixture DIR]
//   (--fixture DIR serves DIR's files at /fixture/NAME for the dev host's `&fixture=NAME`)
//   (default socket: the daemon of $NOOP_HOME, else ~/.noop; it must be running)
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: { dist: { type: 'string' }, port: { type: 'string' }, socket: { type: 'string' }, fixture: { type: 'string' } } });
const home = homedir();
const noopHome = resolve(process.env.NOOP_HOME || join(home, '.noop'));
const socket = args.socket ?? join(home, '.noop', 'run', `app-server-${createHash('sha256').update(noopHome).digest('hex').slice(0, 16)}.sock`);
const dist = args.dist ?? join(home, 'Library', 'Caches', 'agent-builds', 'noop-native', 'dist-web');
const here = dirname(fileURLToPath(import.meta.url));
const token = randomBytes(16).toString('hex');
const METHODS = new Set(['thread/read', 'thread/list', 'events/read', 'thread/start', 'turn/start', 'approval/respond', 'sidebar/get', 'bot/list', 'orchestration/snapshot',
  // The composer and request cards.
  'models/list', 'turn/steer', 'turn/interrupt', 'user-input/respond', 'thread/goal/set', 'thread/goal/clear']);

// ---- daemon client ----
const daemon = createConnection(socket);
const pending = new Map();
const watches = new Map(); // watchId -> SSE response
let nextId = 1;
let buffer = '';
const send = (message) => daemon.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const call = (method, params) => new Promise((ok, fail) => {
  const id = nextId++;
  pending.set(id, { ok, fail });
  send({ id, method, params });
});
daemon.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method && message.id !== undefined) {
      send({ id: message.id, error: { code: 'invalid_request', message: 'Clients take no requests.' } });
    } else if (message.method) {
      const res = watches.get(message.params?.watchId);
      if (!res) continue;
      if (message.method === 'events/watch-batch') {
        res.write(`data: ${JSON.stringify({ cursor: message.params.cursor, events: message.params.events })}\n\n`);
      } else if (message.method === 'events/watch-ended') {
        watches.delete(message.params.watchId);
        res.end(`event: end\ndata: ${message.params.error ?? message.params.reason}\n\n`);
      }
    } else if (pending.has(message.id)) {
      const { ok, fail } = pending.get(message.id);
      pending.delete(message.id);
      message.error ? fail(new Error(message.error.message ?? 'JSON-RPC error')) : ok(message.result);
    }
  }
});
daemon.on('close', () => { console.error('daemon connection closed'); process.exit(1); });
await call('initialize', { protocolVersion: '1', clientInfo: { name: 'noop-native-web-dev', title: 'Noop native web dev harness', version: '0.1.0' } });
send({ method: 'initialized', params: {} });

// ---- HTTP ----
let origin = '';
// The body CSS is the web app's critical shell (index.html): `min-height`, no `height`.
const page = `<!doctype html><html><head><meta charset="utf-8"><title>Noop native (web dev harness)</title>
<style>body{margin:0;min-height:100vh}</style></head><body><script type="module">
const t0 = performance.now();
const { default: init, mount } = await import('/noop_native.js');
const { createDevHost } = await import('/dev-host.js');
await init();
window.__noopLoad = { initMs: performance.now() - t0 };
mount(await createDevHost(new URLSearchParams(location.search).get('t')));
window.__noopLoad.mountedMs = performance.now() - t0;
const frames = window.__frames = []; let last = performance.now();
requestAnimationFrame(function tick(now) { frames.push(now - last); last = now; if (frames.length > 2000) frames.shift(); requestAnimationFrame(tick); });
</script></body></html>`;
const files = { '/noop_native.js': [join(dist, 'noop_native.js'), 'text/javascript'], '/noop_native_bg.wasm': [join(dist, 'noop_native_bg.wasm'), 'application/wasm'], '/dev-host.js': [join(here, 'dev-host.js'), 'text/javascript'] };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  const fail = (status, message) => res.writeHead(status, { 'content-type': 'text/plain' }).end(message);
  if (files[url.pathname]) {
    const [path, type] = files[url.pathname];
    return res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(await readFile(path));
  }
  // Fixture files (JSON and images), read-only, from --fixture only.
  if (args.fixture && url.pathname.startsWith('/fixture/') && /^[\w.-]+$/.test(url.pathname.slice(9))) {
    const name = url.pathname.slice(9);
    const type = name.endsWith('.json') ? 'application/json' : name.endsWith('.png') ? 'image/png' : 'application/octet-stream';
    return readFile(join(resolve(args.fixture), name)).then((data) => res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(data), () => fail(404, 'not found'));
  }
  if (url.searchParams.get('t') !== token) return fail(403, 'bad token');
  if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  // Same-origin only: fetch sends Origin; a same-origin EventSource sends Sec-Fetch-Site instead.
  const from = req.headers.origin ?? (req.headers['sec-fetch-site'] === 'same-origin' ? origin : '');
  if (from !== origin) return fail(403, 'bad origin');
  if (url.pathname === '/rpc' && req.method === 'POST') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { method, params } = JSON.parse(body);
    if (!METHODS.has(method)) return fail(403, `method not bridged: ${method}`);
    const reply = await call(method, params).then((result) => ({ result }), (error) => ({ error: error.message }));
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  }
  if (url.pathname === '/watch') {
    const watchId = `web-dev-watch-${randomBytes(8).toString('hex')}`;
    const params = { watchId, threadId: url.searchParams.get('threadId') };
    if (url.searchParams.get('cursor')) params.cursor = url.searchParams.get('cursor');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    watches.set(watchId, res);
    req.on('close', () => { if (watches.delete(watchId)) call('events/unwatch', { watchId }).catch(() => {}); });
    return call('events/watch', params).catch((error) => { watches.delete(watchId); res.end(`event: end\ndata: ${error.message}\n\n`); });
  }
  fail(404, 'not found');
});
server.listen(Number(args.port ?? 0), '127.0.0.1', () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  console.log(`web dev harness (verification only): ${origin}/?t=${token}`);
});
