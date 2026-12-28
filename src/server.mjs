// Local web server. It only listens on this computer and only answers its own page.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, cleanAssistant, isLoopback } from './store.mjs';
import { Agent, connect } from './agent.mjs';
import { SERVICES, checkApi } from './api.mjs';
import { Ollama } from './ollama.mjs';
import { Scam } from './scam.mjs';
import { addFile, checkFolder, walk } from './files.mjs';
import { stats } from './stats.mjs';
import { MAX_AUDIO, Voice } from './voice.mjs';
import { Trade } from './trade.mjs';
import { Work } from './work.mjs';

const PICKS = JSON.parse(fs.readFileSync(new URL('./picks.json', import.meta.url), 'utf8'));
const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const SAFE = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'cache-control': 'no-store',
};

async function bytes(req, max, text) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error(text), { status: 413 }); parts.push(c); }
  return Buffer.concat(parts);
}
const RAW = new Set(['/api/hear', '/api/file', '/api/restore']);   // These read their own body, with their own limit.
async function body(req) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > 1_000_000) throw Object.assign(new Error('That is too long.'), { status: 413 }); parts.push(c); }
  try { const o = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (o && typeof o === 'object') return o; } catch {}
  throw Object.assign(new Error('Bad request.'), { status: 400 });
}

export function createServer({ store = new Store(), voice = new Voice(store), trade = new Trade(store) } = {}) {
  const scam = new Scam(store), agent = new Agent({ store, scam, trade }), work = agent.work = new Work(store, agent), { vault } = store;
  const stream = async (req, res, work) => {
    const stop = new AbortController(); res.on('close', () => { if (!res.writableEnded) stop.abort(); });
    res.writeHead(200, { ...SAFE, 'content-type': 'application/x-ndjson; charset=utf-8' });
    const emit = o => { if (!res.destroyed) res.write(JSON.stringify(o) + '\n'); };
    try { await work(emit, stop.signal); } catch (e) { if (!stop.signal.aborted) emit({ type: 'error', text: e.message, code: e.code }); }
    res.end();
  };
  const view = a => { let count = 0, missing = false; if (a.folder) { if (fs.existsSync(a.folder)) count = walk(a.folder).length; else missing = true; } return { ...a, files: count, missing }; };

  const cookie = () => 'wa' + server.address().port, token = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookie() + '='))?.split('=')[1] || '';
  const enter = (res, t) => { res.setHeader('set-cookie', `${cookie()}=${t}; Path=/; HttpOnly; SameSite=Strict${t ? '' : '; Max-Age=0'}`); return { ok: true }; };
  const TRADE = {
    mode: b => trade.setMode(b.mode), connect: b => trade.connect(b.mode, b.key, b.secret), disconnect: b => trade.disconnect(b.mode), limits: b => trade.setLimits(b), reset: () => trade.reset(),
    test: b => trade.test(b), save: b => trade.saveStrategy(b), toggle: b => trade.toggle(b.id, b.on === true), drop: b => trade.drop(b.id),
    prepare: b => trade.prepare(b), order: b => trade.execute(b.id), review: b => trade.review(b.id), skip: b => trade.skip(b.id),
  };

  const routes = {
    async 'GET /api/lock'(b, id, req) { return { on: vault.on, open: vault.allowed(token(req)) }; },
    async 'POST /api/lock'(b, id, req, res) {
      if (b.action === 'unlock' && vault.on) return enter(res, await vault.unlock(b.pass));
      if (!vault.allowed(token(req))) throw Object.assign(new Error('Unlock Pigent first.'), { status: 401, code: 'locked' });
      if (b.action === 'set') return enter(res, await vault.set(b.pass, b.old));
      if (b.action === 'remove' && vault.on) { await vault.remove(b.pass); if (trade.state.mode !== 'paper') trade.setMode('paper'); return enter(res, ''); }
      if (b.action === 'lock' && vault.on) { vault.lock(); return enter(res, ''); }
      throw new Error('Bad request.');
    },
    async 'GET /api/work'() { return work.view(); },
    async 'POST /api/work'(b) {
      if (b.action === 'add') work.addTask(b); else if (b.action === 'done') work.done(b.id, b.on !== false); else if (b.action === 'drop') work.dropTask(b.id);
      else if (b.action === 'job') work.saveJob(b); else if (b.action === 'toggle') work.toggle(b.id, b.on === true); else if (b.action === 'dropjob') work.dropJob(b.id); else if (b.action === 'run') await work.run(b.id);
      else throw new Error('Bad request.'); return work.view();
    },
    async 'GET /api/trade'() { return trade.view(); },
    async 'POST /api/trade'(b) { if (!Object.hasOwn(TRADE, b.action)) throw new Error('Bad request.'); return await TRADE[b.action](b) || {}; },
    async 'GET /api/state'() {
      const settings = store.settings, api = settings.provider === 'api', at = new URL(api ? settings.apiUrl : settings.ollama), engine = { ok: false, models: [], host: at.host, local: isLoopback(at.hostname), key: api && !!store.key(settings.apiUrl) };
      try { engine.models = await new Ollama(settings).models(); engine.ok = true; } catch (e) { engine.error = e.message; }
      const active = api ? settings.apiModel : null;
      if (engine.ok && !engine.models.some(m => m.name === settings.model)) settings.model = engine.models.length ? store.saveSettings({ model: engine.models[0].name }).model : '';
      return { settings, engine, assistants: store.assistants.map(view), chats: store.chats(), memories: store.memories, services: SERVICES, picks: PICKS, voice: voice.status(), passcode: vault.on, ready: api ? !!active : engine.ok && !!settings.model, scam: { ...scam.score, taught: scam.taught, examples: scam.base.length }, data: store.dir };
    },
    async 'GET /api/stats'() { return stats(store.chats().map(c => store.chat(c.id)).filter(Boolean)); },
    async 'POST /api/settings'(b) {
      if (typeof b.key === 'string' && b.apiUrl) store.saveKey(checkApi(b.apiUrl), b.key);
      return store.saveSettings(b);
    },
    async 'POST /api/models'(b) { const url = checkApi(b.apiUrl); return connect(store, { provider: 'api', apiUrl: url }).models(); },
    async 'POST /api/assistants'(b) { return view(store.saveAssistant(b, 'folder' in b ? checkFolder(b.folder, store.dir) : undefined)); },
    async 'DELETE /api/assistants'(b, id) { store.dropAssistant(id); return {}; },
    async 'POST /api/folder'() { const d = path.join(os.homedir(), 'Pigent'); fs.mkdirSync(d, { recursive: true }); return { folder: checkFolder(d, store.dir) }; },
    async 'GET /api/chats'(b, id) { const c = store.chat(id); if (!c) throw Object.assign(new Error('That chat is gone.'), { status: 404 }); return c; },
    async 'DELETE /api/chats'(b, id) { if (id) store.dropChat(id); else store.chats().forEach(c => store.dropChat(c.id)); return {}; },
    async 'POST /api/title'(b) { return store.rename(b.id, b.title); },
    async 'POST /api/find'(b) { return store.find(b.text); },
    async 'POST /api/file'(b, id, req) {
      const q = new URL(req.url, 'http://x').searchParams, a = store.assistants.find(x => x.id === q.get('assistant')); if (!a?.folder || !fs.existsSync(a.folder)) throw new Error('Connect a folder first.');
      return { file: addFile(a.folder, q.get('name') || '', await bytes(req, 10_000_000, 'That file is too large.')) };
    },
    async 'GET /api/backup'() { return store.backup(); },
    async 'POST /api/restore'(b, id, req) { let o; const raw = await bytes(req, 50_000_000, 'That backup is too large.'); try { o = JSON.parse(raw.toString('utf8')); } catch { throw new Error('This is not a Pigent backup.'); } return store.restore(o); },
    async 'POST /api/memories'(b) { return store.remember(b.text); },
    async 'DELETE /api/memories'(b, id) { return store.forget(id); },
    async 'POST /api/approve'(b) { return { ok: agent.approve(b.id, b.ok) }; },
    async 'POST /api/scam'(b) { return b.label ? scam.teach(b.text, b.label) : scam.check(b.text); },
    async 'POST /api/chat'(b, id, req, res) {
      const again = b.again && b.chat ? store.chat(b.chat)?.messages.findLastIndex(m => m.role === 'user') ?? -1 : -1;
      const text = again >= 0 ? store.chat(b.chat).messages[again].content : String(b.text ?? '').trim();
      if (!text) throw Object.assign(new Error('Write something first.'), { status: 400 });
      if (text.length > 60000) throw Object.assign(new Error('That message is too long. Save it as a file in the folder instead.'), { status: 413 });
      const chat = b.chat ? store.chat(b.chat) : null, list = store.assistants;
      if (b.chat && !chat) throw Object.assign(new Error('That chat is gone.'), { status: 404 });
      if (again >= 0) chat.messages.length = again;   // Ask the last question again. The old answer goes once the new run starts.
      const assistant = list.find(a => a.id === (chat?.assistant || b.assistant)) || list[0];
      if (assistant.folder && !fs.existsSync(assistant.folder)) assistant.folder = '';
      await stream(req, res, (emit, signal) => agent.run({ chat: chat || store.newChat(assistant.id, text), assistant: { ...assistant, ...cleanAssistant(assistant) }, text, emit, signal }));
    },
    async 'POST /api/hear'(b, id, req) { return { text: await voice.hear(await bytes(req, MAX_AUDIO, 'Keep it under a minute.'), new URL(req.url, 'http://x').searchParams.get('lang') || 'auto') }; },
    async 'POST /api/voice'(b, id, req, res) { await stream(req, res, async (emit, signal) => { await voice.install(emit, signal); emit({ type: 'end' }); }); },
    async 'POST /api/pull'(b, id, req, res) {
      const model = String(b.model ?? '').trim();
      await stream(req, res, async (emit, signal) => {
        for await (const p of new Ollama(store.settings).pull(model, signal)) emit({ type: 'pull', status: p.status, done: p.completed, total: p.total });
        store.saveSettings({ model: model.includes(':') ? model : model + ':latest' }); emit({ type: 'end' });
      });
    },
  };

  const server = http.createServer(async (req, res) => {
    const json = (status, o) => { if (!res.headersSent) res.writeHead(status, { ...SAFE, 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
    try {
      // A page on the internet must not be able to talk to the agent, not even through a DNS trick.
      const port = server.address().port, hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host)) return json(403, { error: 'Open the agent from this computer.' });
      if (req.headers.origin && !hosts.some(h => req.headers.origin === `http://${h}`)) return json(403, { error: 'Not allowed.' });
      if (req.headers['sec-fetch-site'] === 'cross-site' && req.url.startsWith('/api/')) return json(403, { error: 'Not allowed.' });
      if (req.method !== 'GET' && req.headers['x-pigent'] !== '1') return json(403, { error: 'Not allowed.' });
      const url = new URL(req.url, 'http://x'), m = url.pathname.match(/^(\/api\/[a-z]+)(?:\/([0-9a-f-]{36}))?$/);
      if (m) {
        if (m[1] !== '/api/lock' && !vault.allowed(token(req))) return json(401, { error: 'Unlock Pigent first.', code: 'locked' });
        const run = routes[`${req.method} ${m[1]}`];
        if (!run) return json(404, { error: 'Not found.' });
        const out = await run(req.method === 'POST' && !RAW.has(m[1]) ? await body(req) : {}, m[2], req, res);
        if (!res.headersSent) json(200, out);
        return;
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), type = TYPES[path.extname(name)];
      if (req.method !== 'GET' || !type || !/^[a-z0-9-]+(\/[a-z0-9-]+)?\.[a-z0-9]+$/.test(name) || !fs.existsSync(path.join(PUBLIC, name))) return json(404, { error: 'Not found.' });
      res.writeHead(200, { ...SAFE, 'content-type': type }).end(fs.readFileSync(path.join(PUBLIC, name)));
    } catch (e) { if (!res.headersSent) json(e.status || 400, { error: e.message, code: e.code }); else res.end(); }
  });
  server.on('close', () => { voice.stop(); trade.stop(); work.stop(); });
  return server;
}
