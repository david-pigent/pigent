// Tasks, and jobs the agent does by itself at a set time. Nobody is there to say yes, so such a job can look things up but never save, buy or sell.
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max), LATE = 6 * 3_600_000;
export const DAYS = { daily: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] };
export function dueAt(v) {
  if (v == null || v === '') return null; if (Number.isFinite(v)) return v;
  const m = String(v).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/), d = m && new Date(+m[1], m[2] - 1, +m[3], +(m[4] ?? 9), +(m[5] ?? 0));
  if (!d || d.getMonth() !== m[2] - 1 || +m[4] > 23 || +m[5] > 59) throw new Error('Give the date as YYYY-MM-DD HH:MM.'); return d.getTime();
}
export function cleanTime(v) { const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})$/); if (!m || +m[1] > 23 || +m[2] > 59) throw new Error('Give the time as HH:MM.'); return m[1].padStart(2, '0') + ':' + m[2]; }
const cleanDays = v => { const l = DAYS[v] || (Array.isArray(v) ? [...new Set(v.map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort() : DAYS.daily); if (!l.length) throw new Error('Pick at least one day.'); return l; };
export const spoken = t => new Date(t).toLocaleString('en-US', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
// Small models mix up today and tomorrow, so the words are given to them.
export function away(t, now = Date.now()) { const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000); return t < now ? 'LATE' : d === 0 ? 'TODAY' : d === 1 ? 'TOMORROW' : `in ${d} days`; }
// The moment a job was last supposed to start, or 0 when that is not today.
export function slot(job, now) { const d = new Date(now), [h, m] = job.time.split(':'); d.setHours(+h, +m, 0, 0); return job.days.includes(d.getDay()) && d.getTime() <= now ? d.getTime() : 0; }

export class Work {
  constructor(store, agent, { every = 30_000 } = {}) { this.store = store; this.agent = agent; this.stops = new Set(); if (every) { this.timer = setInterval(() => this.tick().catch(() => {}), every); this.timer.unref(); } }
  stop() { clearInterval(this.timer); for (const s of this.stops) s.abort(); }
  get tasks() { return this.store.read('tasks.json', []); }
  get jobs() { return this.store.read('jobs.json', []); }
  view() { return { tasks: this.tasks, jobs: this.jobs, working: this.working || null }; }

  addTask({ text, due }) {
    const t = { id: randomUUID(), text: str(text, 300), due: dueAt(due), done: 0, at: Date.now() }, list = this.tasks; if (!t.text) throw new Error('Write what has to be done.');
    if (list.filter(x => !x.done).length >= 200) throw new Error('Up to 200 open tasks. Finish a few first.'); this.store.write('tasks.json', [t, ...list].slice(0, 500)); return t;
  }
  done(id, on = true) { this.store.write('tasks.json', this.tasks.map(t => t.id === id ? { ...t, done: on ? Date.now() : 0 } : t)); }
  dropTask(id) { this.store.write('tasks.json', this.tasks.filter(t => t.id !== id)); }
  finish(text) {
    const want = str(text, 300).toLowerCase(), open = this.tasks.filter(t => !t.done), same = open.filter(t => t.text.toLowerCase() === want), hits = same.length ? same : open.filter(t => want && (t.text.toLowerCase().includes(want) || want.includes(t.text.toLowerCase())));
    if (hits.length !== 1) throw new Error(hits.length ? `More than one task fits: ${hits.map(t => t.text).join('; ')}.` : `No open task fits. Open: ${open.map(t => t.text).join('; ') || 'none'}.`); this.done(hits[0].id); return hits[0];
  }

  saveJob(v) {
    const list = this.jobs, old = list.find(j => j.id === v.id), who = this.store.assistants, job = { id: old?.id || randomUUID(), name: str(v.name, 60) || (str(v.ask, 41).length > 40 ? str(v.ask, 40).replace(/\s+\S*$/, '') + '…' : str(v.ask, 40)), ask: String(v.ask ?? '').trim().slice(0, 4000), time: cleanTime(v.time), days: cleanDays(v.days), assistant: who.some(a => a.id === v.assistant) ? v.assistant : who[0].id, on: v.on !== false, last: Date.now(), result: old?.result || null };
    if (!job.ask) throw new Error('Write what it should do.'); if (!old && list.length >= 20) throw new Error('Up to 20 jobs. Delete one first.');
    this.store.write('jobs.json', old ? list.map(j => j.id === old.id ? job : j) : [job, ...list]); return job;
  }
  patch(id, p) { this.store.write('jobs.json', this.jobs.map(j => j.id === id ? { ...j, ...p } : j)); }
  toggle(id, on) { this.patch(id, { on, last: Date.now() }); }
  dropJob(id) { this.store.write('jobs.json', this.jobs.filter(j => j.id !== id)); }

  // If the PC was off at the set time, the job still runs once, up to six hours later.
  async tick(now = Date.now()) {
    if (this.working) return;
    for (const j of this.jobs) { const at = j.on ? slot(j, now) : 0; if (at && j.last < at) { if (now - at > LATE) this.patch(j.id, { last: now }); else await this.run(j.id); } }
  }
  async run(id) {
    if (this.working) throw new Error('Another job is still running.'); const j = this.jobs.find(x => x.id === id); if (!j) throw new Error('That job is gone.');
    this.working = id; this.patch(id, { last: Date.now() }); const stop = new AbortController(), chat = this.store.newChat(j.assistant, j.name), timer = setTimeout(() => stop.abort(), 10 * 60_000); this.stops.add(stop); let error = '';
    try {
      const a = this.store.assistants.find(x => x.id === j.assistant) || this.store.assistants[0]; if (a.folder && !fs.existsSync(a.folder)) a.folder = '';
      await this.agent.run({ chat, assistant: a, text: j.ask, emit: () => {}, signal: stop.signal, away: true }); if (stop.signal.aborted) error = 'It took too long.';
    } catch (e) { error = e.message; } finally { clearTimeout(timer); this.stops.delete(stop); this.working = null; }
    const last = chat.messages.findLast(m => m.role === 'assistant' && m.content); this.patch(id, { result: { at: Date.now(), chat: this.store.chat(chat.id) ? chat.id : '', text: (last?.content || '').slice(0, 280), error } });
  }
}
