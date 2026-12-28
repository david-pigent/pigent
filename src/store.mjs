// Everything the agent keeps lives in one folder on this computer, as plain JSON.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkApi } from './api.mjs';
import { Vault } from './vault.mjs';

export const isId = v => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const str = (v, max) => String(v ?? '').replace(/\0/g, '').trim().slice(0, max);

export const DEFAULTS = { model: '', ollama: 'http://127.0.0.1:11434', allowRemote: false, context: 8192, think: false, provider: 'ollama', apiUrl: '', apiModel: '' };
export const TOOL_GROUPS = ['files', 'write', 'memory', 'scam', 'tasks', 'trade'];

export function cleanAssistant(a = {}) {
  const tools = {};
  for (const k of TOOL_GROUPS) tools[k] = k === 'trade' ? a.tools?.trade === true : a.tools?.[k] !== false;   // Trading is off until someone turns it on.
  return { name: str(a.name, 60) || 'Assistant', style: str(a.style, 1500), rules: str(a.rules, 3000), facts: str(a.facts, 8000), tools };
}

export const isLoopback = h => h === 'localhost' || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h);
export function checkUrl(value, allowRemote) {
  let u;
  try { u = new URL(value); } catch { throw new Error('The model address is not a valid URL.'); }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('The model address must be a plain http or https URL.');
  if (!isLoopback(u.hostname) && !allowRemote) throw new Error('That address is on another computer. Turn on "Allow another computer" first.');
  return u.origin;
}

// Data from before the app was called Pigent stays where it is and keeps working.
export const homeDir = (base = os.homedir()) => { const now = path.join(base, '.pigent'), old = path.join(base, '.weekend-agent'); return !fs.existsSync(now) && fs.existsSync(old) ? old : now; };
export class Store {
  constructor(dir = process.env.PIGENT_HOME || homeDir()) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(path.join(this.dir, 'chats'), { recursive: true, mode: 0o700 }); this.vault = new Vault(this);
  }
  file(name) { return path.join(this.dir, name); }
  read(name, fallback) {
    let raw;
    try { raw = fs.readFileSync(this.file(name), 'utf8'); } catch { return fallback; }
    try { return JSON.parse(raw); } catch {
      // Keep the damaged file so nothing is lost, then start clean.
      fs.renameSync(this.file(name), this.file(`${name}.damaged-${Date.now()}`));
      return fallback;
    }
  }
  write(name, value) {
    const to = this.file(name), tmp = `${to}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, to);
    return value;
  }

  get settings() { return { ...DEFAULTS, ...this.read('settings.json', {}) }; }
  saveSettings(p) {
    const s = { ...this.settings };
    if ('allowRemote' in p) s.allowRemote = p.allowRemote === true;
    if ('ollama' in p) s.ollama = str(p.ollama, 300);
    if ('model' in p) s.model = str(p.model, 120);
    if ('think' in p) s.think = p.think === true;
    if ('context' in p) s.context = Math.min(131072, Math.max(2048, Math.round(+p.context) || DEFAULTS.context));
    s.ollama = checkUrl(s.ollama, s.allowRemote);
    if ('apiUrl' in p) s.apiUrl = p.apiUrl ? checkApi(p.apiUrl) : '';
    if ('apiModel' in p) s.apiModel = str(p.apiModel, 200);
    if ('provider' in p) s.provider = p.provider === 'api' ? 'api' : 'ollama';
    if (s.provider === 'api' && !s.apiUrl) throw new Error('Pick a service first.');
    return this.write('settings.json', s);
  }

  // Keys are kept per address, so changing the address never sends an old key somewhere new.
  key(url) { return this.vault.read().api[url] || ''; }
  saveKey(url, key) {
    const v = this.vault.read(), all = { ...v.api }, k = str(key, 500);
    if (/[^\x21-\x7e]/.test(k)) throw new Error('That key has characters a key cannot have.');
    if (k) all[url] = k; else delete all[url];
    this.vault.write({ ...v, api: all });
  }

  get assistants() {
    const list = this.read('assistants.json', null);
    if (Array.isArray(list) && list.length) return list;
    return this.write('assistants.json', [{ id: randomUUID(), folder: '', ...cleanAssistant({ name: 'My assistant', style: 'Friendly and short. Answer in the language the user writes in.' }) }]);
  }
  saveAssistant(a, folder) {
    const list = this.assistants, old = list.find(x => x.id === a.id);
    const next = { id: old?.id || randomUUID(), folder: folder ?? old?.folder ?? '', ...cleanAssistant(a) };
    if (old) Object.assign(old, next); else if (list.length >= 50) throw new Error('Up to 50 assistants.'); else list.push(next);
    this.write('assistants.json', list);
    return next;
  }
  dropAssistant(id) {
    const list = this.assistants.filter(a => a.id !== id);
    if (!list.length) throw new Error('Keep at least one assistant.');
    this.write('assistants.json', list);
  }

  get memories() { return this.read('memories.json', []); }
  remember(text) {
    const t = str(text, 300), list = this.memories;
    if (!t) throw new Error('There is nothing to remember.');
    if (list.some(m => m.text.toLowerCase() === t.toLowerCase())) return list;
    if (list.length >= 100) throw new Error('Memory is full. Delete a few notes first.');
    return this.write('memories.json', [...list, { id: randomUUID(), text: t, at: Date.now() }]);
  }
  forget(id) { return this.write('memories.json', this.memories.filter(m => m.id !== id)); }

  chats() {
    return fs.readdirSync(this.file('chats')).filter(f => isId(f.slice(0, -5)) && f.endsWith('.json'))
      .map(f => this.read(path.join('chats', f), null)).filter(Boolean)
      .map(({ id, title, at, assistant }) => ({ id, title, at, assistant })).sort((a, b) => b.at - a.at);
  }
  chat(id) { return isId(id) ? this.read(path.join('chats', id + '.json'), null) : null; }
  newChat(assistant, text) { return { id: randomUUID(), title: str(text.replace(/\s+/g, ' '), 60), at: Date.now(), assistant, messages: [] }; }
  saveChat(c) { c.at = Date.now(); return this.write(path.join('chats', c.id + '.json'), c); }
  rename(id, title) { const c = this.chat(id), t = str(title, 60).replace(/\s+/g, ' '); if (!c) throw new Error('That chat is gone.'); if (!t) throw new Error('Give it a name.'); c.title = t; this.write(path.join('chats', id + '.json'), c); return { id, title: t }; }
  // Looks through the words of every chat, newest first.
  find(q, limit = 20) {
    const want = str(q, 200).toLowerCase(), out = []; if (want.length < 2) return out;
    for (const { id } of this.chats()) {
      const c = this.chat(id), m = c?.messages.find(m => (m.role === 'user' || m.role === 'assistant') && m.content?.toLowerCase().includes(want)); if (!m) continue;
      const at = Math.max(0, m.content.toLowerCase().indexOf(want) - 40); out.push({ id, title: c.title, at: c.at, text: (at ? '…' : '') + m.content.slice(at, at + 140).replace(/\s+/g, ' ') }); if (out.length >= limit) break;
    }
    return out;
  }
  // Keys, addresses and folder paths stay out of a backup.
  backup() { return { format: 'weekend-agent-backup-1', at: Date.now(), assistants: this.assistants.map(({ folder, ...a }) => a), memories: this.memories, tasks: this.read('tasks.json', []), jobs: this.read('jobs.json', []).map(({ result, ...j }) => j), chats: this.chats().map(c => this.chat(c.id)).filter(Boolean) }; }
  // Only adds what is missing. Nothing here is replaced or removed.
  restore(b) {
    if (b?.format !== 'weekend-agent-backup-1') throw new Error('This is not a Pigent backup.');
    const list = v => Array.isArray(v) ? v : [], done = { assistants: 0, memories: 0, chats: 0 }, have = this.assistants;
    for (const a of list(b.assistants)) if (isId(a?.id) && !have.some(x => x.id === a.id) && have.length < 50) { have.push({ id: a.id, folder: '', ...cleanAssistant(a) }); done.assistants++; }
    this.write('assistants.json', have);
    for (const m of list(b.memories)) { const n = this.memories.length; try { if (this.remember(m?.text).length > n) done.memories++; } catch {} }
    const tasks = this.read('tasks.json', []), fresh = list(b.tasks).filter(t => isId(t?.id) && str(t.text, 300) && !tasks.some(x => x.id === t.id)).map(t => ({ id: t.id, text: str(t.text, 300), due: Number.isFinite(t.due) ? t.due : null, done: Number.isFinite(t.done) ? t.done : 0, at: Number.isFinite(t.at) ? t.at : Date.now() })); if (fresh.length) this.write('tasks.json', [...tasks, ...fresh].slice(0, 500));
    // Jobs come back switched off, so nothing starts by surprise.
    const jobs = this.read('jobs.json', []), more = list(b.jobs).filter(j => isId(j?.id) && isId(j.assistant) && str(j.ask, 4000) && /^([01]\d|2[0-3]):[0-5]\d$/.test(j.time) && Array.isArray(j.days) && j.days.length && j.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) && !jobs.some(x => x.id === j.id)).map(j => ({ id: j.id, name: str(j.name, 60) || 'Job', ask: str(j.ask, 4000), time: j.time, days: j.days.slice(0, 7), assistant: j.assistant, on: false, last: Date.now(), result: null })); if (more.length) this.write('jobs.json', [...jobs, ...more].slice(0, 20));
    for (const c of list(b.chats)) {
      if (!isId(c?.id) || this.chat(c.id) || !Array.isArray(c.messages)) continue;
      const time = v => Number.isFinite(v) ? v : Date.now(), messages = c.messages.filter(m => ['user', 'assistant', 'tool'].includes(m?.role)).map(m => ({ role: m.role, content: String(m.content ?? ''), at: time(m.at), ...(m.role === 'tool' && { tool_name: str(m.tool_name, 60), ok: m.ok === true }), ...(m.stopped === true && { stopped: true }), ...(Number.isFinite(m.speed) && { speed: m.speed }), ...(Array.isArray(m.tool_calls) && { tool_calls: m.tool_calls.filter(t => typeof t?.function?.name === 'string').map(t => ({ id: str(t.id, 100), type: 'function', function: { name: str(t.function.name, 60), arguments: t.function.arguments ?? {} } })) }) }));
      this.write(path.join('chats', c.id + '.json'), { id: c.id, title: str(c.title, 60) || 'Chat', at: time(c.at), assistant: isId(c.assistant) ? c.assistant : have[0].id, messages }); done.chats++;
    }
    return done;
  }
  dropChat(id) { if (isId(id)) fs.rmSync(this.file(path.join('chats', id + '.json')), { force: true }); }
}
