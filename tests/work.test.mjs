// Tasks and timed jobs, with a pretend model.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';
import { Agent } from '../src/agent.mjs';
import { Work, away, dueAt, slot } from '../src/work.mjs';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wa-work-'))); let fake, store, work, script = [], seen = [];
const call = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true }), say = content => ({ message: { role: 'assistant', content }, done: true });
before(async () => {
  fake = http.createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; if (req.url === '/api/show') return res.end('{"capabilities":["tools"]}'); seen.push(JSON.parse(b)); res.end(JSON.stringify(script.shift() ?? say('done')) + '\n'); }); await new Promise(r => fake.listen(0, '127.0.0.1', r));
  store = new Store(path.join(tmp, 'home')); store.saveSettings({ ollama: `http://127.0.0.1:${fake.address().port}`, model: 'x:1b' }); fs.mkdirSync(path.join(tmp, 'docs')); store.saveAssistant(store.assistants[0], path.join(tmp, 'docs'));
  const agent = new Agent({ store }); work = agent.work = new Work(store, agent, { every: 0 });
});
after(() => { fake.closeAllConnections(); fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('dates are checked', () => { assert.equal(dueAt('2027-01-05 14:30'), new Date(2027, 0, 5, 14, 30).getTime()); assert.equal(dueAt('2027-01-05'), new Date(2027, 0, 5, 9).getTime()); assert.equal(dueAt(''), null); for (const d of ['tomorrow', '2027-02-30', '2027-13-01', '2027-01-05 25:00']) assert.throws(() => dueAt(d), undefined, d); });
test('today and tomorrow are told apart', () => { const now = new Date(2027, 0, 4, 22).getTime(); assert.equal(away(new Date(2027, 0, 5, 1).getTime(), now), 'TOMORROW'); assert.equal(away(new Date(2027, 0, 4, 23).getTime(), now), 'TODAY'); assert.equal(away(now - 1, now), 'LATE'); assert.equal(away(new Date(2027, 0, 9).getTime(), now), 'in 5 days'); });
test('tasks can be added, found and finished', () => {
  work.addTask({ text: 'Send the invoice', due: '2027-01-05 14:30' }); work.addTask({ text: 'Call the bank' }); work.addTask({ text: 'Call the printer' }); assert.throws(() => work.addTask({ text: ' ' }));
  assert.throws(() => work.finish('call'), /More than one/); assert.throws(() => work.finish('swim'), /No open task/); assert.throws(() => work.finish('')); work.finish('the invoice'); assert.equal(work.tasks.filter(t => !t.done).length, 2);
});
test('a job runs once at its time, catches up after a late start, and skips old ones', async () => {
  const at = (h, m = 0) => new Date(2027, 0, 4, h, m).getTime(), j = work.saveJob({ ask: 'List my tasks', time: '8:00', days: 'weekdays' }), set = last => work.patch(j.id, { last }), runs = () => store.chats().length;
  assert.equal(slot(j, at(7)), 0); assert.equal(slot(j, at(9)), at(8)); assert.equal(slot(j, at(9) - 86_400_000), 0, 'Sunday');
  set(at(7)); await work.tick(at(7, 59)); assert.equal(runs(), 0); await work.tick(at(8, 1)); assert.equal(runs(), 1); set(at(8, 1)); await work.tick(at(8, 2)); assert.equal(runs(), 1);
  set(at(1)); await work.tick(at(13)); assert.equal(runs(), 2); set(at(1)); await work.tick(at(15)); assert.equal(runs(), 2); work.toggle(j.id, false); set(at(1)); await work.tick(at(9)); assert.equal(runs(), 2); work.dropJob(j.id);
  assert.throws(() => work.saveJob({ ask: 'x', time: '25:00' })); assert.throws(() => work.saveJob({ ask: '', time: '08:00' })); assert.throws(() => work.saveJob({ ask: 'x', time: '08:00', days: [9] }));
});
test('a job can look things up but cannot save anything', async () => {
  const j = work.saveJob({ name: 'Brief', ask: 'Do it', time: '08:00' }); script = [call('list_tasks', {}), call('write_file', { path: 'a.md', content: 'x' }), say('Call the bank first.')]; seen = []; await work.run(j.id);
  assert.ok(!fs.existsSync(path.join(tmp, 'docs', 'a.md'))); assert.match(seen[1].messages.at(-1).content, /Call the bank/); assert.match(seen[2].messages.at(-1).content, /nobody can approve/); const r = work.jobs[0].result; assert.equal(r.text, 'Call the bank first.'); assert.equal(r.error, ''); assert.equal(store.chat(r.chat).title, 'Brief');
  store.saveSettings({ ollama: 'http://127.0.0.1:9' }); await work.run(j.id); assert.match(work.jobs[0].result.error, /not answering/); assert.equal(work.working, null);
});
test('a backup brings tasks and jobs back, with jobs switched off', () => {
  const two = new Store(path.join(tmp, 'two')); two.restore(JSON.parse(JSON.stringify(store.backup()))); assert.equal(two.read('tasks.json', []).length, 3); assert.equal(two.read('jobs.json', [])[0].on, false); two.restore({ format: 'weekend-agent-backup-1', tasks: [{ id: 'x' }, null], jobs: [{ time: '99:99' }, null] }); assert.equal(two.read('tasks.json', []).length, 3);
});
