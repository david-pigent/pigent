import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Store, checkUrl } from '../src/store.mjs';
import { checkApi, toWire } from '../src/api.mjs';
import { createServer } from '../src/server.mjs';
import { fit, wantsMemory } from '../src/agent.mjs';
import * as files from '../src/files.mjs';
import { stats } from '../src/stats.mjs';
import { Voice, cleanSpeech, wavSeconds } from '../src/voice.mjs';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'))), folder = path.join(tmp, 'docs'), outside = path.join(tmp, 'secret');
let store, app, base, fake, script = [], seen = [], models = [{ name: 'tiny:1b', size: 1e9 }, { name: 'big:cloud', size: 0 }, { name: 'sly:1b', remote_host: 'https://ollama.com', size: 0 }];
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const HEAD = { 'x-pigent': '1', 'content-type': 'application/json' };
const call = (p, body, method = body ? 'POST' : 'GET', headers = HEAD) => fetch(base + '/api/' + p, { method, headers, ...(body && { body: JSON.stringify(body) }) });
async function talk(body, on = () => {}) {
  const r = await call('chat', body), out = []; let rest = ''; const dec = new TextDecoder();
  for await (const c of r.body) { rest += dec.decode(c, { stream: true }); const l = rest.split('\n'); rest = l.pop(); for (const x of l) { const o = JSON.parse(x); out.push(o); await on(o); } }
  return out;
}
const use = (name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ function: { name, arguments: args } }] }, done: true });
const say = content => ({ message: { role: 'assistant', content }, done: true, eval_count: 10, eval_duration: 1e9 });
let who;

before(async () => {
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true }); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'key.txt'), 'TOP SECRET');
  fs.writeFileSync(path.join(folder, 'returns.md'), '# Return rules\nItems can be returned within 7 days with a receipt.');
  fs.writeFileSync(path.join(folder, 'sub', 'hours.txt'), 'The shop opens at nine.');
  fs.writeFileSync(path.join(folder, '.env'), 'PASSWORD=1');
  fake = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c; const body = b ? JSON.parse(b) : null; seen.push({ url: req.url, body, auth: req.headers.authorization });
    if (req.url === '/api/tags') return res.end(JSON.stringify({ models }));
    if (req.url === '/api/show') return res.end(JSON.stringify({ capabilities: ['completion', 'tools'], ...(body.model === 'sly:1b' && { remote_host: 'x' }) }));
    if (req.url === '/api/chat') { const s = script.shift(); if (s === 'hang') return res.write('{"message":{"content":"par"}}\n'); return res.end(JSON.stringify(s ?? say('done')) + '\n'); }
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'cheap', pricing: { prompt: '0.00000015', completion: '0.0000006' } }] }));
    if (req.url === '/v1/chat/completions') {
      if (req.headers.authorization !== 'Bearer good') { res.writeHead(401); return res.end(JSON.stringify({ error: { message: `bad key ${req.headers.authorization?.slice(7)}` } })); }
      return res.end((script.shift() || []).map(d => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\n\n`).join('') + 'data: [DONE]\n\n');
    }
    res.writeHead(404).end();
  });
  const port = await listen(fake);
  store = new Store(path.join(tmp, 'home')); store.saveSettings({ ollama: `http://127.0.0.1:${port}` });
  app = createServer({ store }); base = `http://127.0.0.1:${await listen(app)}`;
  const s = await (await call('state')).json(); who = s.assistants[0];
  who = await (await call('assistants', { ...who, folder })).json();
});
after(() => { app.closeAllConnections(); fake.closeAllConnections(); app.close(); fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('paths outside the folder are refused', () => {
  for (const p of ['../secret/key.txt', '..\\secret\\key.txt', '/etc/passwd', 'C:/Windows/win.ini', '.env', 'sub/../../secret/key.txt', 'a.txt:hidden', 'CON.txt', 'returns.md.', '', 'x\0.txt', '//server/share/a.txt']) assert.throws(() => files.readText(folder, p), undefined, p);
  assert.throws(() => files.writeText(folder, 'run.bat', 'x', tmp)); assert.throws(() => files.writeText(folder, '../a.txt', 'x', tmp));
  assert.match(files.readText(folder, 'sub/hours.txt'), /nine/);
});
test('links that lead outside are refused', () => {
  fs.symlinkSync(outside, path.join(folder, 'way'), 'junction');
  assert.throws(() => files.readText(folder, 'way/key.txt'), /outside/); assert.throws(() => files.writeText(folder, 'way/new.txt', 'x', tmp), /outside/);
  assert.ok(!files.walk(folder).some(f => f.rel.includes('key'))); fs.rmSync(path.join(folder, 'way'), { recursive: false, force: true });
});
test('folders that are too wide are refused', () => {
  for (const f of [path.parse(tmp).root, os.homedir(), path.dirname(os.homedir()), store.dir, tmp, 'relative/path', path.join(tmp, 'nope')]) assert.throws(() => files.checkFolder(f, store.dir), undefined, f);
});
test('search finds the right passage and notices changes', () => {
  assert.equal(files.search(folder, 'how many days for returns')[0].file, 'returns.md'); assert.equal(files.search(folder, 'zzzz').length, 0);
  fs.writeFileSync(path.join(folder, 'new.txt'), 'An orange cat named Momo'); assert.equal(files.search(folder, 'momo')[0].file, 'new.txt'); fs.rmSync(path.join(folder, 'new.txt')); assert.equal(files.search(folder, 'momo').length, 0);
});
test('docx text is read', () => {
  const xml = zlib.deflateRawSync('<w:p><w:t>Hello &amp; welcome</w:t></w:p><w:p><w:t>Line two</w:t></w:p>'), name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
  const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(xml.length, 20); dir.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + name.length + xml.length, 16);
  assert.equal(files.docxText(Buffer.concat([local, name, xml, dir, name, end])), 'Hello & welcome\nLine two'); assert.throws(() => files.docxText(Buffer.from('not a zip')));
});
test('only this page may talk to the server', async () => {
  assert.equal((await call('state', null, 'GET', { ...HEAD, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('chats', null, 'DELETE', {})).status, 403);
  const status = await new Promise(r => http.get(base + '/api/state', { headers: { host: 'evil.example' } }, x => { x.resume(); r(x.statusCode); })); assert.equal(status, 403);
  for (const p of ['/..%2fpackage.json', '/../package.json', '/%2e%2e/src/server.mjs']) assert.equal(await new Promise(r => http.get({ host: '127.0.0.1', port: new URL(base).port, path: p }, x => { x.resume(); r(x.statusCode); })), 404);
  assert.match((await fetch(base)).headers.get('content-security-policy'), /default-src 'none'/);
});
test('addresses on other computers need permission', () => {
  assert.throws(() => checkUrl('http://10.0.0.5:11434', false)); assert.equal(checkUrl('http://10.0.0.5:11434', true), 'http://10.0.0.5:11434'); assert.throws(() => checkUrl('file:///x', true)); assert.throws(() => checkUrl('http://127.0.0.1.evil.com', false));
  assert.throws(() => checkApi('http://api.example.com')); assert.equal(checkApi('https://a.com/v1/chat/completions'), 'https://a.com/v1');
});
test('cloud models are hidden and refused', async () => {
  const s = await (await call('state')).json(); assert.deepEqual(s.engine.models.map(m => m.name), ['tiny:1b']);
  store.saveSettings({ model: 'sly:1b' }); const out = await talk({ assistant: who.id, text: 'hi' }); assert.match(out.at(-1).text, /Cloud models are blocked/); store.saveSettings({ model: 'tiny:1b' });
});
test('the agent uses a tool, sees the result and answers', async () => {
  script = [use('search_files', { query: 'return' }), say('Within 7 days.')]; seen = [];
  const out = await talk({ assistant: who.id, text: 'how many days to return?' }); assert.ok(out.some(o => o.type === 'result' && o.ok && /7 days/.test(o.text))); assert.equal(out.at(-1).content, 'Within 7 days.');
  const last = seen.filter(s => s.url === '/api/chat').at(-1).body.messages; assert.equal(last.at(-1).role, 'tool'); assert.equal(last.at(-1).tool_name, 'search_files');
});
test('nothing is written without a yes', async () => {
  const file = path.join(folder, 'out.md');
  script = [use('write_file', { path: 'out.md', content: 'v1' }), say('ok')];
  let out = await talk({ assistant: who.id, text: 'save' }, async o => { if (o.type === 'ask') { assert.equal(o.content, 'v1'); assert.ok(!fs.existsSync(file)); await call('approve', { id: o.id, ok: false }); } });
  assert.ok(out.some(o => o.denied)); assert.ok(!fs.existsSync(file));
  for (const v of ['v1', 'v2']) { script = [use('write_file', { path: 'out.md', content: v }), say('ok')]; await talk({ assistant: who.id, text: 'save' }, async o => { if (o.type === 'ask') { assert.equal(o.replaces, v === 'v2'); await call('approve', { id: o.id, ok: true }); } }); }
  assert.equal(fs.readFileSync(file, 'utf8'), 'v2'); const b = path.join(store.dir, 'backups'); assert.equal(fs.readFileSync(path.join(b, fs.readdirSync(b)[0]), 'utf8'), 'v1');
});
test('memory needs a yes and reaches the next chat', async () => {
  script = [use('remember', { fact: 'Likes tea' }), say('ok')]; await talk({ assistant: who.id, text: 'remember' }, async o => { if (o.type === 'ask') await call('approve', { id: o.id, ok: true }); });
  script = [say('hi')]; seen = []; await talk({ assistant: who.id, text: 'hello' }); assert.match(seen.find(s => s.url === '/api/chat').body.messages[0].content, /Likes tea/);
});
test('a request to remember always asks, even if the model forgets', async () => {
  script = [say('Noted!'), say('ok')]; const out = await talk({ assistant: who.id, text: 'Remember that I like coffee' }, async o => { if (o.type === 'ask') { assert.equal(o.content, 'I like coffee'); await call('approve', { id: o.id, ok: true }); } });
  assert.ok(out.some(o => o.type === 'ask')); assert.ok(store.memories.some(m => m.text === 'I like coffee'));
  for (const t of ['Remember what we said?', 'Remember when we met', 'I remember them']) assert.equal(wantsMemory(t), '', t);
});
test('a tool that is switched off cannot be used', async () => {
  const a = await (await call('assistants', { name: 'Locked', folder, tools: { files: false, write: false, memory: false, scam: false } })).json();
  script = [use('read_file', { path: 'returns.md' }), say('no')]; const out = await talk({ assistant: a.id, text: 'read' }); assert.ok(out.some(o => o.type === 'result' && !o.ok && !/receipt/.test(o.text)));
});
test('the loop always ends', async () => { script = Array(20).fill(use('list_files', {})); const out = await talk({ assistant: who.id, text: 'loop' }); assert.equal(out.filter(o => o.type === 'start').length, 8); script = []; });
test('stopping keeps the partial answer and frees the chat', async () => {
  script = ['hang']; const stop = new AbortController(), r = await fetch(base + '/api/chat', { method: 'POST', headers: HEAD, body: JSON.stringify({ assistant: who.id, text: 'long' }), signal: stop.signal }); let got = '';
  try { for await (const c of r.body) { got += Buffer.from(c).toString(); if (got.includes('"par"')) stop.abort(); } } catch {}
  await new Promise(r => setTimeout(r, 150)); const id = JSON.parse(got.split('\n')[0]).id, c = store.chat(id); assert.equal(c.messages.at(-1).content, 'par'); assert.equal(c.messages.at(-1).stopped, true);
  script = [say('again')]; assert.equal((await talk({ chat: id, text: 'go on' })).at(-1).content, 'again');
});
test('old turns are dropped whole', () => {
  const m = [{ role: 'user', content: 'a'.repeat(500) }, { role: 'assistant', content: '', tool_calls: [{}] }, { role: 'tool', content: 'x' }, { role: 'user', content: 'new' }]; assert.deepEqual(fit(m, 100).map(x => x.content), ['new']); assert.equal(fit(m, 5000).length, 4); assert.equal(fit([m[0]], 10).length, 1);
});
test('an online service works, with its key kept to its own address', async () => {
  const url = store.settings.ollama + '/v1'; await call('settings', { provider: 'api', apiUrl: url, apiModel: 'cheap', key: 'wrong' });
  let out = await talk({ assistant: who.id, text: 'hi' }); assert.match(out.at(-1).text, /key was not accepted/); assert.ok(!out.at(-1).text.includes('wrong'));
  await call('settings', { apiUrl: url, key: 'good' }); assert.deepEqual((await (await call('models', { apiUrl: url })).json())[0], { name: 'cheap', in: 0.15, out: 0.6 });
  script = [[{ reasoning_content: 'hmm' }, { tool_calls: [{ index: 0, id: 'c1', function: { name: 'search_files', arguments: '{"que' } }] }, { tool_calls: [{ index: 0, function: { arguments: 'ry":"return"}' } }] }], [{ content: 'Seven ' }, { content: 'days' }]]; seen = [];
  out = await talk({ assistant: who.id, text: 'return?' }); assert.equal(out.at(-1).content, 'Seven days');
  const m = seen.filter(s => s.url.endsWith('completions')).at(-1).body.messages; assert.equal(m.at(-1).tool_call_id, 'c1'); assert.match(m.at(-1).content, /7 days/); assert.equal(m.at(-2).reasoning_content, 'hmm');
  // Signed reasoning goes back unchanged to the same model, and never to another one.
  const extra = { google: { thought_signature: 'sig' } }, signed = () => [[{ reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'a' }] }, { reasoning_details: [{ type: 'reasoning.text', index: 0, text: 'b', signature: 's' }] }, { reasoning_details: [{ type: 'reasoning.encrypted', index: 1, data: 'xx' }] }, { tool_calls: [{ index: 0, id: 'g1', extra_content: extra, function: { name: 'list_files', arguments: '{}' } }] }], [{ content: 'ok' }]];
  const last = () => seen.filter(s => s.url.endsWith('completions')).at(-1).body.messages.find(m => m.tool_calls?.[0].id === 'g1');
  script = signed(); seen = []; out = await talk({ assistant: who.id, text: 'files?' }); assert.equal(out.at(-1).content, 'ok');
  assert.deepEqual(last().reasoning_details, [{ type: 'reasoning.text', index: 0, text: 'ab', signature: 's' }, { type: 'reasoning.encrypted', index: 1, data: 'xx' }]); assert.deepEqual(last().tool_calls[0].extra_content, extra);
  await call('settings', { apiModel: 'other' }); script = [[{ content: 'fine' }]]; await talk({ chat: out[0].id, text: 'next' }); assert.ok(last()); assert.equal(last().reasoning_details, undefined); assert.equal(last().tool_calls[0].extra_content, undefined);
  const state = await (await call('state')).text(); assert.ok(!state.includes('"good"')); assert.equal(store.key('https://other.example'), '');
  await call('settings', { provider: 'ollama' });
});
test('every tool call gets a result on the wire', () => { const w = toWire([{ role: 'user', content: 'a' }, { role: 'assistant', content: '', tool_calls: [{ function: { name: 'x', arguments: {} } }, { function: { name: 'y', arguments: {} } }] }, { role: 'tool', content: 'r' }], ''); assert.equal(w.length, 4); assert.equal(w[3].tool_call_id, w[1].tool_calls[1].id); });
test('scam check learns from a correction', async () => {
  const t = 'Please send the grocery receipt to the group'; const r = await (await call('scam', { text: t, label: 'safe' })).json(); assert.equal(r.label, 'safe'); assert.equal((await (await call('scam', { text: '您的银行账户已被冻结，请立即点击链接验证' })).json()).label, 'scam');
});
test('the model list is complete and matches the README', () => {
  const at = f => new URL('../' + f, import.meta.url), p = JSON.parse(fs.readFileSync(at('src/picks.json'))).list, readme = fs.readFileSync(at('README.md'), 'utf8'); assert.equal(new Set(p.map(x => x.id)).size, p.length);
  for (const x of p) { assert.ok(x.in > 0 && x.out > 0 && ['smart', 'value', 'cheap', 'other'].includes(x.group) && ['us', 'cn'].includes(x.from), x.id); assert.ok(readme.includes('`' + x.id + '` | $' + x.in + ' | $' + x.out), x.id); assert.ok(fs.existsSync(at(`public/img/b-${x.icon}.svg`)), x.icon); }
});
const wav = (seconds, rate = 16000) => { const n = Math.round(seconds * 32000), b = Buffer.alloc(44 + n); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b; };
test('voice becomes text on this computer only', async () => {
  const voice = new Voice(store, { command: [process.execPath, new URL('./fake-whisper.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1').replaceAll('%20', ' ')] }), web = createServer({ store, voice }), at = 'http://127.0.0.1:' + await listen(web);
  const send = (b, lang = 'en', headers = {}) => fetch(at + '/api/hear?lang=' + lang, { method: 'POST', headers: { 'x-pigent': '1', ...headers }, body: b });
  try {
    assert.deepEqual(await (await send(wav(2))).json(), { text: 'hello en 228' }); assert.equal((await (await send(wav(50), '../x')).json()).text, 'hello auto 1500');
    assert.equal((await send(Buffer.from('hello'))).status, 400); assert.equal((await send(wav(1, 44100))).status, 400); assert.equal((await send(wav(61))).status, 413); assert.equal((await send(wav(1), 'en', { 'x-pigent': '' })).status, 403);
    assert.equal((await fetch(voice.starting ? (await voice.starting).replace(/[0-9a-f-]{36}/, 'guess') : at)).status, 404);
  } finally { await new Promise(r => { web.close(r); web.closeAllConnections(); }); }
  assert.equal(voice.proc, null); assert.equal(wavSeconds(wav(3)), 3); assert.equal(cleanSpeech(' (music)  Hello [BLANK_AUDIO] world '), 'Hello world');
});
test('a voice download that is not the expected file is thrown away', async () => {
  const web = http.createServer((q, s) => s.end('evil')), at = 'http://127.0.0.1:' + await listen(web), v = new Voice(store), to = path.join(store.dir, 'x.bin');
  await assert.rejects(v.download({ url: at, size: 4, sha: 'nope' }, to, () => {}), /not the expected/); assert.ok(!fs.existsSync(to) && !fs.existsSync(to + '.part')); web.close();
});
test('dashboard numbers come from the chats', () => {
  const now = new Date(2026, 11, 28, 12).getTime(), old = now - 40 * 864e5, call = (name, args) => ({ function: { name, arguments: args } });
  const s = stats([{ id: 'a', assistant: 'x', title: 'One', at: now, messages: [{ role: 'user', at: now }, { role: 'assistant', at: now, tool_calls: [call('read_file', { path: 'p.csv' }), call('write_file', '{"path":"n.md"}')] }, { role: 'tool', tool_name: 'read_file', ok: true, at: now }, { role: 'tool', tool_name: 'write_file', ok: false, at: now + 1 }] }, { id: 'b', assistant: 'x', title: 'Two', at: old, messages: [{ role: 'user', at: old }] }, { id: 'c', assistant: 'y', title: 'Empty', at: now, messages: [] }], now);
  assert.equal(s.days.length, 30); assert.deepEqual({ ...s.days.at(-1), at: 0 }, { at: 0, asked: 1, chats: 2, look: 1, save: 0, note: 0, scam: 0 }); assert.equal(s.total.asked, 2); assert.equal(s.days.reduce((n, d) => n + d.asked, 0), 1);
  assert.deepEqual(s.assistants.x, { chats: 2, asked: 2 }); assert.deepEqual(s.recent.map(r => [r.about, r.ok]), [['n.md', false], ['p.csv', true]]);
});
const zip = entries => { const parts = [], dirs = []; let at = 0; for (const [n, t] of Object.entries(entries)) { const name = Buffer.from(n), data = zlib.deflateRawSync(t), l = Buffer.alloc(30), d = Buffer.alloc(46); l.writeUInt32LE(0x04034b50); l.writeUInt16LE(name.length, 26); d.writeUInt32LE(0x02014b50); d.writeUInt16LE(8, 10); d.writeUInt32LE(data.length, 20); d.writeUInt16LE(name.length, 28); d.writeUInt32LE(at, 42); parts.push(l, name, data); dirs.push(d, name); at += 30 + name.length + data.length; } const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50); e.writeUInt16LE(Object.keys(entries).length, 10); e.writeUInt32LE(at, 16); return Buffer.concat([...parts, ...dirs, e]); };
test('Excel sheets are read as rows', () => {
  const buf = zip({ 'xl/workbook.xml': '<sheets><sheet name="Stock &amp; prices" sheetId="1" r:id="rId1"/></sheets>', 'xl/_rels/workbook.xml.rels': '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>', 'xl/sharedStrings.xml': '<sst><si><t>Item</t></si><si><r><t>Hoo</t></r><r><t>die</t></r></si></sst>', 'xl/styles.xml': '<numFmts><numFmt numFmtId="170" formatCode="&quot;$&quot;#,##0"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs>', 'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Date</t></is></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="2"><f>A1*2</f><v>210000</v></c><c r="C2" s="1"><v>46384</v></c></row><row r="3"/>' });
  assert.equal(files.xlsxText(buf), '# Stock & prices\nItem\t\tDate\nHoodie\t210000\t2026-12-28');
  assert.equal(files.addFile(folder, 'stock.xlsx', buf), 'stock.xlsx'); assert.equal(files.addFile(folder, 'stock.xlsx', buf), 'stock (2).xlsx'); assert.match(files.search(folder, 'Hoodie 210000')[0].file, /stock/);
  for (const bad of ['../x.txt', 'a/b.txt', 'x.exe', '.env', '']) assert.throws(() => files.addFile(folder, bad, buf), undefined, bad); fs.rmSync(path.join(folder, 'stock.xlsx')); fs.rmSync(path.join(folder, 'stock (2).xlsx'));
});
test('a plain question that is answered does not end in a request to save', async () => {
  const both = (text, name, args) => { const m = use(name, args); return { ...m, message: { ...m.message, content: text } }; };
  script = [both('It costs 5.', 'remember', { fact: 'User asked about a price.' })]; const out = await talk({ assistant: who.id, text: 'How much is the cap?' }); assert.ok(!out.some(m => m.type === 'ask')); assert.equal(out.at(-1).content, 'It costs 5.');
  script = [both('Sure.', 'write_file', { path: 'a.md', content: 'x' }), say('ok')]; const ask = await talk({ assistant: who.id, text: 'Can you save that?' }, async o => { if (o.type === 'ask') await call('approve', { id: o.id, ok: false }); }); assert.ok(ask.some(m => m.type === 'ask')); assert.ok(!fs.existsSync(path.join(folder, 'a.md')));
});
test('a chat can be asked again, renamed and found', async () => {
  script = [say('first answer')]; const id = (await talk({ assistant: who.id, text: 'zebra question' })).find(m => m.type === 'chat').id;
  script = [say('second answer')]; await talk({ chat: id, again: true }); const c = store.chat(id); assert.deepEqual(c.messages.map(m => m.content), ['zebra question', 'second answer']);
  assert.equal((await (await call('title', { id, title: ' New  name ' })).json()).title, 'New name'); assert.equal(store.chat(id).at, c.at); assert.equal((await call('title', { id, title: ' ' })).status, 400);
  const hit = await (await call('find', { text: 'SECOND ans' })).json(); assert.equal(hit[0].id, id); assert.deepEqual(await (await call('find', { text: 'no such words' })).json(), []);
});
test('a backup comes back on another computer, without keys or folders', async () => {
  store.saveKey('https://example.com/v1', 'very-secret'); const raw = await (await fetch(base + '/api/backup')).text(); assert.ok(!raw.includes('very-secret') && !raw.includes(JSON.stringify(folder).slice(1, -1))); store.saveKey('https://example.com/v1', '');
  const other = new Store(path.join(tmp, 'other')), n = store.chats().length, one = other.restore(JSON.parse(raw)); assert.equal(one.chats, n); assert.equal(other.chats().length, n); assert.equal(other.memories.length, store.memories.length); assert.deepEqual(other.restore(JSON.parse(raw)), { assistants: 0, memories: 0, chats: 0 });
  assert.throws(() => other.restore({}), /not a Pigent/); assert.equal(other.restore({ format: 'weekend-agent-backup-1', chats: [{ id: '../../x', messages: [] }, null], assistants: [null, { id: 'x' }] }).chats, 0);
  assert.equal((await fetch(base + '/api/restore', { method: 'POST', headers: { 'x-pigent': '1' }, body: '{"format":' })).status, 400);
});
test('a damaged data file is set aside, not lost', () => { fs.writeFileSync(store.file('memories.json'), '{oops'); assert.deepEqual(store.memories, []); assert.ok(fs.readdirSync(store.dir).some(f => f.startsWith('memories.json.damaged'))); });
