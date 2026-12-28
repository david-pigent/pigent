'use strict';
const $ = (s, r = document) => r.querySelector(s);
// h('button.btn', { onclick }, ...children): text always goes in as text, never as HTML.
function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.'), e = document.createElement(name); if (cls.length) e.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) { if (v == null || v === false) continue; if (k in e && !k.startsWith('aria')) e[k] = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.flat(5).filter(k => k != null && k !== false)); return e;
}
function icon(n) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); s.setAttribute('class', 'i'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#' + n); s.append(u); return s; }
const pic = n => h('img', { src: `img/${n}.svg`, alt: '' });
let lang = ['en', 'zh'].includes(localStorage.lang) ? localStorage.lang : navigator.language.startsWith('zh') ? 'zh' : 'en';
const L = (en, zh) => lang === 'zh' ? zh : en;
let timer; const toast = text => { const t = $('#toast'); t.textContent = text; t.classList.add('show'); clearTimeout(timer); timer = setTimeout(() => t.classList.remove('show'), 3600); };

const HEAD = { 'x-pigent': '1', 'content-type': 'application/json' };
async function api(path, body, method = body ? 'POST' : 'GET') {
  let r; try { r = await fetch('/api/' + path, { method, headers: HEAD, ...(body && { body: JSON.stringify(body) }) }); } catch { throw new Error(L('Pigent has stopped. Start it again.', 'Pigent 已停止，请重新启动。')); }
  const o = await r.json(); if (r.status === 401 && o.code === 'locked' && path !== 'lock') lockPage(); if (!r.ok) throw new Error(o.error); return o;
}
async function* stream(path, body, signal) {
  const r = await fetch('/api/' + path, { method: 'POST', headers: HEAD, body: JSON.stringify(body), signal });
  if (!r.headers.get('content-type')?.includes('ndjson')) throw new Error((await r.json()).error);
  const read = r.body.getReader(), dec = new TextDecoder(); let rest = '';
  for (;;) { const { done, value } = await read.read(); if (done) return; rest += dec.decode(value, { stream: true }); const l = rest.split('\n'); rest = l.pop(); for (const x of l) if (x) yield JSON.parse(x); }
}
const act = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

let S, view = 'dash', chat = null, who = localStorage.who, running = null;
const me = () => S.assistants.find(a => a.id === (chat?.assistant || who)) || S.assistants[0];
async function load() { S = await api('state'); }
async function refresh() { await load(); side(); }
const AREAS = () => [['dash', 'home', L('Dashboard', '概览')], ['chat', 'message-circle', L('Chat', '对话')], ['work', 'list', L('Work', '工作')], ['trade', 'trade', L('Trading', '交易')], ['assistants', 'users', L('Assistants', '助手')], ['memory', 'notebook-pen', L('Memory', '记忆')], ['scam', 'shield-alert', L('Scam check', '诈骗检测')], ['voice', 'audio-lines', L('Voice', '语音')], ['model', 'cpu', L('Model', '模型')]];
function go(v) { if (v !== 'chat') quiet(); view = v; closeMenu(); side(); ({ dash: dashPage, chat: chatPage, work: workPage, trade: tradePage, assistants: assistantPage, memory: memoryPage, scam: scamPage, voice: voicePage, model: modelPage })[v](); $('#main').focus({ preventScroll: true }); }
const busy = () => running && (toast(L('Stop the answer first.', '请先停止当前回答。')), true);
const fresh = () => { if (busy()) return; chat = null; go('chat'); };
const openChat = act(async id => { if (busy()) return; chat = await api('chats/' + id); go('chat'); });
const dropChat = x => busy() || sure(L('Delete this chat?', '删除这个对话？'), L(`"${x.title}" will be gone for good.`, `“${x.title}”将被永久删除。`), L('Delete', '删除'), async () => { await api('chats/' + x.id, null, 'DELETE'); if (chat?.id === x.id) chat = null; await refresh(); if (view === 'chat' && !chat) go('chat'); if (view === 'dash') dashPage(); });
const part = id => { go('assistants'); const e = $('#part-' + id); e.scrollIntoView({ block: 'start' }); $('input,textarea', e)?.focus({ preventScroll: true }); };
const phone = matchMedia('(max-width:900px)');
function closeMenu() { document.body.classList.remove('open'); for (const s of ['#rail', '#panel']) $(s).inert = s === '#rail' ? phone.matches : phone.matches || document.body.classList.contains('slim'); }
function openMenu() { document.body.classList.add('open'); $('#rail').inert = $('#panel').inert = false; $('#panel button').focus(); }
phone.addEventListener('change', closeMenu);
if (localStorage.slim) document.body.classList.add('slim');
function slim() { const on = document.body.classList.toggle('slim'); on ? localStorage.slim = '1' : delete localStorage.slim; closeMenu(); side(); $('#bar .panelbtn')?.focus(); }
$('#main').addEventListener('click', closeMenu);
addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('open')) { closeMenu(); $('#bar .menu').focus(); } });
const title = (i, text, ...more) => h('div.title', null, icon(i), h('h1', null, text), ...more);

/* ---------- sidebar ---------- */
const place = () => {
  const e = S.engine, api = S.settings.provider === 'api';
  if (!S.ready) return ['off', 'cpu', L('No model yet. Click to set one up.', '还没有模型，点击设置。')];
  if (e.local) return ['', 'lock-keyhole', L('Private: the model runs on this PC. Your chats are not sent out.', '私密：模型在这台电脑上运行，对话不会向外发送。')];
  return ['out', 'cloud', api ? L(`Your chat is sent to ${e.host}.`, `你的对话会发送到 ${e.host}。`) : L(`The model runs on another computer: ${e.host}.`, `模型在另一台电脑上运行：${e.host}。`)];
};
const folded = new Set();
function group(id, name, ...kids) {
  const box = h('div', { id: 'g-' + id, hidden: folded.has(id) }, ...kids), b = h('button.fold', { type: 'button', 'aria-expanded': String(!folded.has(id)), 'aria-controls': 'g-' + id, onclick: () => { folded.has(id) ? folded.delete(id) : folded.add(id); box.hidden = folded.has(id); b.setAttribute('aria-expanded', String(!box.hidden)); } }, name, icon('chevron-down'));
  return h('section.group', null, h('h3', null, b), box);
}
function side() {
  const [c, i, text] = place(), areas = AREAS(), a = me(), now = areas.find(x => x[0] === view), count = { chat: S.chats.length, assistants: S.assistants.length, memory: S.memories.length };
  const item = ([v, i, t]) => h('button.item', { type: 'button', 'aria-current': view === v ? 'page' : null, onclick: () => go(v) }, icon(i), h('span', null, t), count[v] > 0 && h('small', null, count[v]));
  $('#rail').setAttribute('aria-label', L('Shortcuts', '快捷入口'));
  $('#rail').replaceChildren(h('button.logo-btn', { type: 'button', 'aria-label': 'Pigent', onclick: () => go('dash') }, h('img', { src: 'img/logo.webp', alt: '' })),
    ...areas.map(([v, i, t], n) => h('button' + (n === 6 ? '.apart' : ''), { type: 'button', 'aria-label': t, title: t, 'aria-current': view === v ? 'page' : null, onclick: () => go(v) }, icon(i))),
    h('div.lang', { role: 'group', 'aria-label': L('Language', '语言') }, ['en', 'zh'].map(l => h('button', { type: 'button', 'aria-pressed': String(lang === l), onclick: () => { if (busy()) return; lang = localStorage.lang = l; document.documentElement.lang = l === 'zh' ? 'zh-CN' : l; go(view); }, lang: l, 'aria-label': l === 'zh' ? '中文' : 'English' }, l === 'zh' ? '中文' : 'EN'))));
  $('#bar').replaceChildren(...[h('button.menu', { type: 'button', 'aria-label': L('Open menu', '打开菜单'), onclick: openMenu }, icon('menu')),
    document.body.classList.contains('slim') && h('button.panelbtn', { type: 'button', 'aria-label': L('Show the side panel', '显示侧栏'), onclick: slim }, icon('sidebar')),
    h('p.crumb', null, h('span', null, 'Pigent / '), h('b', null, now[2])),
    S.passcode && h('button.panelbtn.lockbtn', { type: 'button', 'aria-label': L('Lock now', '立即锁定'), title: L('Lock now', '立即锁定'), onclick: lockNow }, icon('lock-keyhole')),
    h('button.search', { type: 'button', onclick: finder }, icon('search'), h('span', null, L('Search chats, memory…', '搜索对话、记忆…')), h('kbd', null, 'Ctrl K'))].filter(Boolean));
  $('#panel').setAttribute('aria-label', L('Navigation', '导航'));
  $('#panel').replaceChildren(h('div.head', null, h('h2', null, L('Workspace', '工作区')), h('button.fold-panel', { type: 'button', 'aria-label': L('Hide the side panel', '隐藏侧栏'), onclick: slim }, icon('sidebar'))),
    h('button.new', { type: 'button', onclick: fresh }, icon('plus'), L('New chat', '新对话')),
    h('div.scroll', null, h('nav', { 'aria-label': 'Menu' }, areas.slice(0, 6).map(item)),
      group('tools', L('Tools', '工具'), h('nav', { 'aria-label': L('Tools', '工具') }, areas.slice(6).map(item))),
      group('team', L('Assistants', '助手'), S.assistants.map(x => [h('button.item.who', { type: 'button', 'aria-pressed': String(x.id === a.id), onclick: () => { if (busy()) return; who = localStorage.who = x.id; chat = null; go('assistants'); } }, icon('users'), h('span', null, x.name), h('small', null, S.chats.filter(c => c.assistant === x.id).length || '')),
        x.id === a.id && h('ul.tree', null, [['talk', 'brush', L('Style and rules', '风格与规则'), 'blue'], ['facts', 'book', L('What it knows', '已知信息'), 'yellow'], ['folder', 'folder-open', L('Folder', '文件夹'), 'orange', x.files], ['may', 'key', L('Permissions', '权限'), 'aqua', Object.values(x.tools).filter(Boolean).length]].map(([id, i, t, k, n]) => h('li', null, h('button.item.c-' + k, { type: 'button', onclick: () => { if (busy()) return; if (chat && chat.assistant !== x.id) chat = null; part(id); } }, icon(i), h('span', null, t), n > 0 && h('small', null, n)))))])),
      group('chats', L('Recent chats', '最近对话'), S.chats.length ? S.chats.slice(0, 8).map(x => h('div.row' + (chat?.id === x.id && view === 'chat' ? '.on' : ''), null, h('button', { type: 'button', title: x.title, onclick: () => openChat(x.id) }, x.title), h('button.del', { type: 'button', 'aria-label': L('Delete chat: ', '删除对话：') + x.title, onclick: () => dropChat(x) }, icon('trash-2')))) : h('p.hint', null, L('Your chats show up here.', '你的对话会显示在这里。')), S.chats.length > 8 && h('button.link', { type: 'button', onclick: () => show('chats') }, L(`All ${S.chats.length} chats`, `全部 ${S.chats.length} 个对话`)))),
    h('button.place' + (c ? '.' + c : ''), { type: 'button', onclick: () => go('model') }, icon(i), h('span', null, text)));
  if (!document.body.classList.contains('open')) closeMenu();
}

/* ---------- small, safe markdown. No links and no images are ever loaded. ---------- */
function inline(text) {
  const out = []; let last = 0;
  for (const m of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)|(?<![\w*])\*([^*\s][^*]*)\*(?!\w)/g)) {
    out.push(text.slice(last, m.index)); last = m.index + m[0].length;
    out.push(m[1] ? h('code', null, m[1]) : m[2] ? h('strong', null, inline(m[2])) : m[4] ? `${m[3]} (${m[4]})` : h('em', null, m[5]));
  }
  out.push(text.slice(last)); return out;
}
function markdown(src) {
  const out = [], lines = src.split('\n'), item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)/; let i = 0;
  while (i < lines.length) {
    const l = lines[i]; let m;
    if ((m = l.match(/^\s*```/))) { const code = []; while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]); i++; out.push(h('pre', null, h('code', null, code.join('\n')))); }
    else if ((m = l.match(/^#{1,6}\s+(.*)/))) { out.push(h('h3', null, inline(m[1]))); i++; }
    else if ((m = l.match(item))) { const list = h(m[2] ? 'ol' : 'ul', m[2] ? { start: +m[2] } : null); let k; while (i < lines.length && (k = lines[i].match(item)) && !!k[2] === !!m[2]) { list.append(h('li', null, inline(k[3]))); i++; } out.push(list); }
    else if (l.includes('|') && /^\s*\|?\s*:?-{2,}[-:| ]*$/.test(lines[i + 1] || '')) { const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()), t = h('table', null, h('tr', null, cells(l).map(c => h('th', null, inline(c))))); i += 2; while (i < lines.length && lines[i].includes('|')) t.append(h('tr', null, cells(lines[i++]).map(c => h('td', null, inline(c))))); out.push(t); }
    else if (l.startsWith('>')) { const q = []; while (i < lines.length && lines[i].startsWith('>')) q.push(lines[i++].replace(/^>\s?/, '')); out.push(h('blockquote', null, inline(q.join(' ')))); }
    else if (!l.trim()) i++;
    else { const p = h('p', null, inline(l)); i++; while (i < lines.length && lines[i].trim() && !/^(\s*```|#{1,6}\s|>)/.test(lines[i]) && !item.test(lines[i]) && !lines[i].includes('|')) p.append(h('br'), ...inline(lines[i++])); out.push(p); }
  }
  return out;
}

/* ---------- chat ---------- */
const TOOL = { list_files: ['folder-open', () => L('Listed the files', '查看了文件列表')], search_files: ['search', a => L('Searched: ', '搜索了：') + (a.query || '')], read_file: ['file-text', a => L('Read ', '读取了 ') + (a.path || '')], write_file: ['pencil-line', a => L('Save ', '保存 ') + (a.path || '')], make_graphic: ['brush', a => L('Graphic: ', '图片：') + (a.title || '')], remember: ['notebook-pen', () => L('Remember', '记住')], check_message: ['shield-alert', () => L('Checked the message', '检查了这条消息')], add_task: ['list', a => L('Added a task: ', '添加了任务：') + (a.task || '')], list_tasks: ['list', () => L('Looked at your tasks', '查看了你的任务')], finish_task: ['check', a => L('Finished: ', '完成了：') + (a.task || '')], save_job: ['clock', a => L('Timed job: ', '定时工作：') + (a.name || '')], market: ['trade', a => L('Looked up ', '查询了 ') + (a.symbol || '')], portfolio: ['trade', () => L('Looked at your account', '查看了你的账户')], test_strategy: ['chart', a => L('Tested a strategy: ', '测试了策略：') + (a.symbol || '')], save_strategy: ['chart', a => L('Save strategy: ', '保存策略：') + (a.name || a.symbol || '')], place_order: ['trade', a => `${a.side === 'sell' ? L('Sell', '卖出') : L('Buy', '买入')} ${a.symbol || ''}`] };
const args = a => { if (typeof a !== 'string') return a || {}; try { return JSON.parse(a) || {}; } catch { return {}; } };
function step(name, a, r) {
  const [i, text] = TOOL[name] || ['brush', () => name], d = h('details.step' + (r && !r.ok ? '.bad' : ''), null, h('summary', null, icon(i), h('span', null, text(args(a)))));
  if (r) d.append(h('pre', null, r.text.replace(/ Now tell the user[^]*$/, ''))); if (r?.ok && name === 'test_strategy') d.open = true; return d;   // The real numbers are always in view.
}
function reply(m, last) {
  const e = h('div.msg.bot', null, markdown(m.content));
  e.append(h('div.meta', null, h('button', { type: 'button', onclick: act(async () => { await navigator.clipboard.writeText(m.content); toast(L('Copied ✓', '已复制 ✓')); }) }, icon('copy'), L('Copy', '复制')), last && h('button', { type: 'button', onclick: () => $('.box form').again() }, icon('again'), L('Try again', '重新回答')), m.speed && h('span', null, `${m.speed} ${L('tokens/s', '词元/秒')}`), m.stopped && h('span', null, L('Stopped', '已停止'))));
  return e;
}
function history() {
  const out = [], ms = chat?.messages || [];
  ms.forEach((m, i) => {
    if (m.role === 'user') out.push(h('div.msg.user', null, m.content));
    if (m.role === 'assistant') { if (m.content) out.push(reply(m, i === ms.length - 1)); (m.tool_calls || []).forEach((c, n) => { const r = ms[i + 1 + n]; out.push(step(c.function.name, c.function.arguments, r?.role === 'tool' ? { ok: r.ok, text: r.content } : null)); }); }
  });
  return out;
}
function hello() {
  const a = me(), ideas = a.folder && !a.missing ? [['i-folder', L('What is in my folder?', '我的文件夹里有什么？')], ['i-memory', L('Summarise the newest notes and save them to a file', '总结最新的笔记并保存成文件')]] : [];
  if (a.tools.tasks) ideas.push(['i-bot', L('Remind me tomorrow at 9 to send the invoice', '明天 9 点提醒我发送发票')]);
  if (a.tools.trade) ideas.push(['i-chip', L('Make a simple strategy for BTC and test it', '为 BTC 制定一个简单的策略并测试')], ['i-chip', L('Buy 100 USDT of ETH', '买入 100 USDT 的 ETH')]);
  if (a.tools.scam) ideas.push(['i-shield', L('Is this a scam? "Your parcel is held, pay a small fee here"', '这是诈骗吗？“您的包裹被扣留，请在此支付少量费用”')]);
  if (a.tools.memory) ideas.push(['i-brain', L('Remember that I like short answers', '记住我喜欢简短的回答')]);
  return h('div.hello', null, h('img', { src: 'img/i-bot.svg', alt: '' }), h('h1', null, L(`Hi, I am ${a.name}`, `你好，我是${a.name}`)),
    h('p', null, S.engine.local && S.ready && a.tools.trade ? L('Our chat stays on this computer. Only coin names and orders go to Binance.', '对话留在这台电脑上，只有币种名称和订单会发送到币安。') : S.engine.local && S.ready ? L('Everything we talk about stays on this computer.', '我们聊的内容都留在这台电脑上。') : S.ready ? L(`I use a model at ${S.engine.host}, so our chat is sent there.`, `我使用 ${S.engine.host} 上的模型，所以对话会发送到那里。`) : L('I need a model before I can answer. It takes a few minutes, once.', '我需要先有一个模型才能回答。只需设置一次，几分钟即可。')),
    S.ready ? h('div.try', null, ideas.map(([i, t]) => h('button', { type: 'button', onclick: () => { const b = $('.box textarea'); b.value = t; b.dispatchEvent(new Event('input')); b.focus(); } }, pic(i), t)), !a.folder && h('button', { type: 'button', onclick: () => go('assistants') }, pic('i-folder'), L('Give me a folder to read', '给我一个可以读取的文件夹')))
      : h('div.try', null, h('button', { type: 'button', onclick: () => go('model') }, pic('i-chip'), L('Set up a model', '设置模型'))));
}
function chatPage() {
  const a = me(), log = h('div.log', { 'aria-live': 'polite' }), input = h('textarea', { rows: 1, placeholder: L(`Message ${a.name}`, `发消息给${a.name}`), 'aria-label': L('Message', '消息'), maxLength: 60000 }), send = h('button.btn.main', { type: 'submit' });
  const size = () => { input.style.height = 'auto'; input.style.height = Math.min(200, input.scrollHeight) + 'px'; };
  const mic = micButton(input, () => { spoken = true; form.requestSubmit(); });
  const bring = act(async list => {
    if (!list.length) return; if (!a.folder || a.missing) { toast(L('Connect a folder first. Files you add are copied there.', '请先连接文件夹，添加的文件会复制到那里。')); return part('folder'); }
    const names = []; for (const f of list.slice(0, 10)) { const r = await fetch(`/api/file?${new URLSearchParams({ assistant: a.id, name: f.name })}`, { method: 'POST', headers: { 'x-pigent': '1', 'content-type': 'application/octet-stream' }, body: f }), o = await r.json(); if (!r.ok) throw new Error(`${f.name}: ${o.error}`); names.push(o.file); }
    await refresh(); fresher(); input.value = `${input.value.trim()} ${names.join(', ')} `.trimStart(); size(); input.focus(); toast(L(`Copied to your folder: ${names.join(', ')}`, `已复制到你的文件夹：${names.join('、')}`));
  });
  const files = h('input', { type: 'file', multiple: true, hidden: true, accept: '.txt,.md,.csv,.tsv,.json,.html,.docx,.xlsx,.log,.xml,.yml', onchange: e => { const l = [...e.target.files]; e.target.value = ''; bring(l); } }), add = h('button.btn', { type: 'button', 'aria-label': L('Add a file', '添加文件'), title: L('Add a file to the folder', '添加文件到文件夹'), onclick: () => files.click() }, icon('paperclip'), files);
  const mode = on => { send.replaceChildren(icon(on ? 'square' : 'send-horizontal')); send.setAttribute('aria-label', on ? L('Stop', '停止') : L('Send', '发送')); };
  input.oninput = size; input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!running) form.requestSubmit(); } };
  let spoken = false;
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); if (running) return running.abort(); const aloud = spoken; spoken = false; hush();
    const text = input.value.trim(); if (!text) return; if (!S.ready) return go('model');
    input.value = ''; size(); log.querySelectorAll('.meta button + button').forEach(b => b.remove()); if (!chat) log.replaceChildren(); $('.title select')?.setAttribute('disabled', '');
    log.append(h('div.msg.user', null, text)); mode(true); mic.disabled = true; const said = await talk(text, log); mode(false); mic.disabled = false; fresher(); if (view === 'chat') input.focus(); afterAnswer(said, aloud);
  } }, input, add, mic, send);
  form.again = act(async () => { if (busy() || !chat) return; const at = chat.messages.findLastIndex(m => m.role === 'user'); if (at < 0) return; const text = chat.messages[at].content; chat.messages.length = at; log.replaceChildren(...history(), h('div.msg.user', null, text)); mode(true); mic.disabled = true; await talk(text, log, true); mode(false); mic.disabled = false; fresher(); if (view === 'chat') input.focus(); });
  form.ondragover = e => e.preventDefault(); form.ondrop = e => { e.preventDefault(); bring([...e.dataTransfer.files]); };
  mode(!!running);
  const top = () => { const a = me(); return h('div.title', null, icon('users'), h('div', null, h('h1', null, a.name), h('small', null, a.missing ? L('The folder is gone. Pick another one.', '文件夹不见了，请重新选择。') : a.folder ? `${a.folder} · ${a.files} ${L('files', '个文件')}` : L('No folder connected', '未连接文件夹'))),
    chat && h('button.tool', { type: 'button', 'aria-label': L('Rename chat', '重命名对话'), title: L('Rename chat', '重命名对话'), onclick: () => busy() || rename() }, icon('rename')), chat && h('button.tool', { type: 'button', 'aria-label': L('Save chat as a file', '将对话保存为文件'), title: L('Save chat as a file', '将对话保存为文件'), onclick: () => save(fileName(chat.title) + '.md', chatText(chat, a.name), 'text/markdown') }, icon('download')),
    S.assistants.length > 1 && h('select', { 'aria-label': L('Assistant', '助手'), disabled: !!chat, title: chat ? L('Start a new chat to switch', '新建对话后才能切换') : '', onchange: e => { who = localStorage.who = e.target.value; go('chat'); } }, S.assistants.map(x => h('option', { value: x.id, selected: x.id === a.id }, x.name)))); };
  const fresher = () => { if (view === 'chat' && log.isConnected) $('.title').replaceWith(top()); };
  $('#main').replaceChildren(top(),
    log, h('div.box', null, form, h('small', null, L('It can be wrong. Check anything important.', '回答可能有误，重要内容请自行核对。'))));
  log.append(...(chat ? history() : [hello()])); log.scrollTop = log.scrollHeight;
  if (innerWidth > 820) input.focus();
}
const fileName = t => t.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 50) || 'chat';
const chatText = (c, name) => `# ${c.title}\n\n` + c.messages.filter(m => m.content && m.role !== 'tool').map(m => `**${m.role === 'user' ? L('You', '你') : name}**\n\n${m.content}\n`).join('\n');
function rename() {
  const input = h('input', { value: chat.title, maxLength: 60, required: true, autofocus: true }), id = chat.id;
  const d = modal('sure', { 'aria-labelledby': 'name-h' }, h('form', { onsubmit: act(async e => { e.preventDefault(); const r = await api('title', { id, title: input.value }); if (chat?.id === id) chat.title = r.title; d.close(); await refresh(); }) }, h('h2', { id: 'name-h' }, L('Rename chat', '重命名对话')), h('label.f', null, L('Name', '名称'), input), h('div.line', null, h('button.btn', { type: 'button', onclick: () => d.close() }, L('Cancel', '取消')), h('button.btn.main', { type: 'submit' }, L('Save', '保存')))));
  input.select();
}
async function talk(text, log, again) {
  running = new AbortController(); let said = '', cur, body = '', wait, last; const id = chat?.id, near = () => log.scrollHeight - log.scrollTop - log.clientHeight < 140;
  const add = e => { const n = near(); log.append(e); if (n) log.scrollTop = log.scrollHeight; return e; };
  const dots = on => { wait?.remove(); wait = on ? add(h('div.dots', { role: 'img', 'aria-label': L('Working', '处理中') }, h('i'), h('i'), h('i'))) : null; };
  log.scrollTop = log.scrollHeight; dots(true);
  try {
    for await (const m of stream('chat', { chat: id, assistant: me().id, text, again }, running.signal)) {
      if (m.type === 'chat') chat ??= { id: m.id, assistant: me().id, messages: [] };
      if (m.type === 'start') { cur = null; body = ''; dots(true); }
      if (m.type === 'text') { if (!cur) { dots(false); cur = add(h('div.msg.bot')); } body += m.text; const n = near(); cur.replaceChildren(...markdown(body)); if (n) log.scrollTop = log.scrollHeight; }
      if (m.type === 'drop') { cur?.remove(); cur = null; }
      if (m.type === 'tool') { dots(false); last = m; dots(true); }
      if (m.type === 'ask') { dots(false); add(askCard(m)); log.scrollTop = log.scrollHeight; }
      if (m.type === 'result') { dots(false); add(step(m.name, last?.args, m)); dots(true); }
      if (m.type === 'end') { dots(false); said = lastReply = m.content; const r = reply({ content: m.content, speed: m.speed }, true); if (cur) cur.replaceWith(r); else add(r); }
      if (m.type === 'error') { dots(false); add(h('div.err', null, h('span', null, m.text), h('button.btn', { type: 'button', onclick: () => go('model') }, L('Model settings', '模型设置')))); }
    }
  } catch (e) { if (!running.signal.aborted) add(h('div.err', null, h('span', null, e.message))); else add(h('p.hint', null, L('Stopped.', '已停止。'))); }
  dots(false); document.querySelectorAll('.ask:not(.done) button').forEach(b => { b.disabled = true; }); running = null;
  try { await load(); if (chat) chat = await api('chats/' + chat.id); side(); } catch {}
  return said;
}
const graphic = s => { const u = URL.createObjectURL(new Blob([s], { type: 'image/svg+xml' })); return h('img.graphic', { src: u, alt: L('Preview of the graphic', '图片预览'), onload: () => URL.revokeObjectURL(u) }); };
async function savePng(s, name) {
  const i = new Image(), u = URL.createObjectURL(new Blob([s], { type: 'image/svg+xml' })); i.src = u; await i.decode(); const c = h('canvas', { width: i.naturalWidth, height: i.naturalHeight }); c.getContext('2d').drawImage(i, 0, 0); URL.revokeObjectURL(u);
  save(name.split(/[\\/]/).pop().replace(/\.svg$/, '.png'), await new Promise(ok => c.toBlob(ok, 'image/png')), 'image/png');
}
function askCard(m) {
  const o = m.order, plan = m.tool === 'save_strategy' || m.tool === 'save_job', pic1 = m.tool === 'make_graphic', save = m.tool === 'write_file' || pic1, card = h('div.ask', { role: 'group' }, h('h3', null, o ? orderHead(o) : plan ? (m.tool === 'save_job' ? L('Do this by itself?', '让它自动执行？') : L('Save this strategy?', '保存这个策略？')) : pic1 ? L('Save this graphic?', '保存这张图片？') : save ? (m.replaces ? L('Replace this file?', '替换这个文件？') : L('Save this file?', '保存这个文件？')) : L('Remember this?', '记住这件事？')), save && h('p', null, m.target), save && m.replaces && h('p', null, L('The old version is backed up first.', '会先备份旧版本。')), o ? orderText(o) : pic1 ? graphic(m.svg) : h('pre', null, m.content), o && realNote(o));
  const answer = ok => act(async () => { card.querySelectorAll('button').forEach(b => { b.disabled = true; }); card.classList.add('done'); await api('approve', { id: m.id, ok }); $('.acts', card).replaceChildren(...[h('p', null, ok ? L('You said yes.', '你已同意。') : L('You said no.', '你已拒绝。')), pic1 && ok && h('button.btn', { type: 'button', onclick: act(() => savePng(m.svg, m.target)) }, icon('download'), L('Save as PNG', '保存为 PNG'))].filter(Boolean)); });
  card.append(h('div.acts', null, h('button.btn.main', { type: 'button', onclick: answer(true) }, icon('check'), o ? (o.side === 'buy' ? L('Buy', '买入') : L('Sell', '卖出')) : save || plan ? L('Save', '保存') : L('Remember', '记住')), h('button.btn', { type: 'button', onclick: answer(false) }, icon('x'), L('No', '不要'))));
  return card;
}

/* ---------- pages ---------- */
const page = (name, lead, ...kids) => { $('#main').replaceChildren(title(AREAS().find(x => x[0] === view)[1], name), h('div.page', null, h('p.lead', null, lead), ...kids)); };
const field = (label, small, input) => h('label.f', null, label, small && h('small', null, small), input);
const check = (label, small, on, extra) => { const c = h('input', { type: 'checkbox', checked: on, ...extra }); return [h('label.chk', null, c, h('span', null, label, small && h('small', null, small))), c]; };
const save = (name, text, type = 'application/json') => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };

function assistantPage(id = me().id) {
  const a = id === 'new' ? { name: '', style: '', rules: '', facts: '', folder: '', tools: { files: true, write: true, memory: true, scam: true, tasks: true } } : typeof id === 'object' ? id : S.assistants.find(x => x.id === id) || me();
  const name = h('input', { value: a.name, maxLength: 60, required: true, placeholder: L('For example: Shop helper', '例如：店铺助手') }), style = h('textarea', { value: a.style, rows: 2, maxLength: 1500, placeholder: L('Friendly, short, no jargon', '友好、简短、不用术语') }), rules = h('textarea', { value: a.rules, rows: 3, maxLength: 3000, placeholder: L('Never promise a discount', '绝不承诺折扣') }), facts = h('textarea', { value: a.facts, rows: 5, maxLength: 8000, placeholder: L('Open 9 to 5. Returns within 7 days.', '营业时间 9 点到 17 点，7 天内可退货。') }), folder = h('input', { value: a.folder, spellcheck: false, placeholder: 'C:\\Users\\...\\Documents\\notes' });
  const T = [['files', L('Read the folder', '读取文件夹'), L('List, search and read text, Word, Excel and PowerPoint', '列出、搜索和读取文本、Word、Excel 与 PowerPoint 文件')], ['write', L('Make files and graphics', '制作文件和图片'), L('Word, Excel, PowerPoint, text and images. Always asks you first', 'Word、Excel、PowerPoint、文本和图片，每次都会先问你')], ['memory', L('Use memory', '使用记忆'), L('Always asks before keeping something new', '记住新内容前都会先问你')], ['scam', L('Check for scams', '检查诈骗'), L('With the small engine on this PC', '使用这台电脑上的小型引擎')], ['tasks', L('Tasks and jobs', '任务与定时工作'), L('Keeps your to-do list. Timed jobs need your yes', '管理你的待办事项，定时工作需要你同意')], ['trade', L('Trade crypto', '交易加密货币'), L('Looks up prices online. Every order needs your yes', '会联网查询价格，每个订单都需要你同意')]].map(([k, t, s]) => [k, ...check(t, s, a.tools[k])]);
  const file = h('input', { type: 'file', accept: '.json', hidden: true, onchange: act(async e => { const f = e.target.files[0]; if (!f) return; let o; try { o = JSON.parse(await f.text()); } catch {} if (o?.format !== 'weekend-agent-1') throw new Error(L('This is not an assistant file.', '这不是助手文件。')); const s = v => typeof v === 'string' ? v : ''; assistantPage({ name: s(o.name), style: s(o.style), rules: s(o.rules), facts: s(o.facts), folder: '', tools: { files: true, write: true, memory: true, scam: true, tasks: true, ...o.tools } }); toast(L('Read it through, then press Save.', '请先看一遍，再点“保存”。')); }) });
  const values = () => ({ id: a.id, name: name.value, style: style.value, rules: rules.value, facts: facts.value, folder: folder.value, tools: Object.fromEntries(T.map(([k, , c]) => [k, c.checked])) });
  page(L('Assistants', '助手'), L('Decide how each one talks, what it knows, and what it may touch.', '决定每个助手怎么说话、知道什么、能碰什么。'),
    h('div.card', null, h('div.line', null, S.assistants.map(x => h('button.btn' + (x.id === a.id ? '.main' : ''), { type: 'button', onclick: () => assistantPage(x.id) }, x.name)), h('button.btn', { type: 'button', onclick: () => assistantPage('new') }, icon('plus'), L('New', '新建')), h('button.btn', { type: 'button', onclick: () => file.click() }, icon('upload'), L('Open a file', '打开文件')), file)),
    h('form', { onsubmit: act(async e => { e.preventDefault(); const s = await api('assistants', values()); who = localStorage.who = s.id; await refresh(); assistantPage(s.id); toast(L('Saved ✓', '已保存 ✓')); }) },
      h('div.card', { id: 'part-talk' }, h('h2', null, L('Style and rules', '风格与规则')), field(L('Name', '名称'), '', name), field(L('How it talks', '说话风格'), '', style), field(L('Rules', '规则'), L('What it must or must not do.', '它必须做什么、不能做什么。'), rules)), h('div.card', { id: 'part-facts' }, field(L('What it knows', '已知信息'), L('Short facts go here. Put long documents in the folder.', '简短的信息写在这里，长文档请放进文件夹。'), facts)),
      h('div.card', { id: 'part-folder' }, h('h2', null, L('Folder', '文件夹')), h('p', null, L('The only place on your PC it can see. Hidden files and passwords in .env files stay closed.', '它在你电脑上唯一能看到的地方。隐藏文件和 .env 里的密码不会被读取。')), field(L('Full path', '完整路径'), '', folder), h('button.btn', { type: 'button', onclick: act(async () => { folder.value = (await api('folder', {})).folder; toast(L('Folder ready. Press Save.', '文件夹已就绪，请点“保存”。')); }) }, icon('folder-open'), L('Make a new folder for me', '帮我新建一个文件夹')), !S.engine.local && h('p.warn', null, L(`With this model, file text the agent reads is sent to ${S.engine.host}.`, `使用这个模型时，助手读取的文件内容会发送到 ${S.engine.host}。`))),
      h('div.card', { id: 'part-may' }, h('h2', null, L('What it may do', '允许它做什么')), T.map(t => t[1])),
      h('div.line', null, h('button.btn.main', { type: 'submit' }, icon('check'), L('Save', '保存')), a.id && h('button.btn', { type: 'button', title: L('Without the folder path, memory and chats', '不包含文件夹路径、记忆和对话'), onclick: () => { const { id, folder, ...v } = values(); save(`${v.name.replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase() || 'assistant'}.json`, JSON.stringify({ format: 'weekend-agent-1', ...v }, null, 2)); } }, icon('download'), L('Save as a file to share', '保存成可分享的文件')), a.id && S.assistants.length > 1 && h('button.btn.bad', { type: 'button', onclick: () => busy() || sure(L('Delete this assistant?', '删除这个助手？'), L(`${a.name} and its rules will be gone for good. Your files stay.`, `${a.name}及其规则将被永久删除，你的文件会保留。`), L('Delete', '删除'), async () => { await api('assistants/' + a.id, null, 'DELETE'); if (chat?.assistant === a.id) chat = null; await refresh(); assistantPage(); }) }, icon('trash-2'), L('Delete', '删除')))));
}

function memoryPage() {
  const restore = h('input', { type: 'file', accept: '.json', hidden: true, onchange: act(async e => { const f = e.target.files[0]; e.target.value = ''; if (!f || busy()) return; const r = await fetch('/api/restore', { method: 'POST', headers: { 'x-pigent': '1' }, body: f }), o = await r.json(); if (!r.ok) throw new Error(o.error); await refresh(); memoryPage(); toast(L(`Added ${o.chats} chats, ${o.memories} notes, ${o.assistants} assistants.`, `已添加 ${o.chats} 个对话、${o.memories} 条记忆、${o.assistants} 个助手。`)); }) });
  const input = h('input', { maxLength: 300, placeholder: L('I work from Monday to Thursday', '我周一到周四上班'), 'aria-label': L('New note', '新记忆') });
  page(L('Memory', '记忆'), L('Short facts your assistants know about you in every chat. You decide what stays.', '助手在每次对话中都会知道的简短信息，留下什么由你决定。'),
    h('form.card', { onsubmit: act(async e => { e.preventDefault(); if (!input.value.trim()) return; await api('memories', { text: input.value }); await refresh(); memoryPage(); }) }, h('div.line', null, input, h('button.btn.main', { type: 'submit' }, icon('plus'), L('Add', '添加')))),
    S.memories.length ? h('ul.list', null, S.memories.map(m => h('li', null, h('span', null, m.text), h('button.btn.bad', { type: 'button', 'aria-label': L('Delete: ', '删除：') + m.text, onclick: act(async () => { await api('memories/' + m.id, null, 'DELETE'); await refresh(); memoryPage(); }) }, icon('trash-2'))))) : h('p.hint', null, L('Nothing here yet. Add a note, or say "remember that..." in a chat.', '这里还是空的。添加一条，或在对话中说“记住……”。')),
    lockCard(),
    h('div.card', null, h('h2', null, L('Backup', '备份')), h('p', null, L('One file with your chats, memory and assistants. API keys and folder paths stay out. Keep it private.', '一个文件，包含你的对话、记忆和助手。不含 API 密钥和文件夹路径。请妥善保管。')), h('div.line', null, h('button.btn', { type: 'button', onclick: act(async () => save(`pigent-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await api('backup')))) }, icon('download'), L('Save a backup', '保存备份')), h('button.btn', { type: 'button', onclick: () => restore.click() }, icon('upload'), L('Bring one back', '恢复备份')), restore)),
    h('div.card', null, h('h2', null, L('Your data', '你的数据')), h('p', null, L('Everything is in this folder:', '所有内容都在这个文件夹：') + ' ' + S.data), h('button.btn.bad', { type: 'button', onclick: () => busy() || sure(L('Delete all chats?', '删除全部对话？'), L(`${S.chats.length} chats will be gone for good. Memory and settings stay.`, `${S.chats.length} 个对话将被永久删除，记忆和设置会保留。`), L('Delete all', '全部删除'), async () => { await api('chats', null, 'DELETE'); chat = null; await refresh(); memoryPage(); toast(L('All chats deleted.', '已删除全部对话。')); }) }, icon('trash-2'), L('Delete all chats', '删除全部对话'))));
}

function scamPage() {
  const input = h('textarea', { rows: 4, maxLength: 5000, 'aria-label': L('Message', '消息'), placeholder: L('Paste a message you received', '粘贴你收到的消息') }), out = h('div'), names = { scam: 'scam', safe: L('safe', '安全') };
  const show = r => {
    const max = Math.max(...r.parts.map(p => Math.abs(p.push)), 1e-6);
    out.replaceChildren(h('div.card', null, r.known ? h('p.verdict.' + r.label, null, r.label === 'scam' ? L('Looks like a scam', '看起来是诈骗') : L('Looks safe', '看起来安全')) : h('p.verdict', null, L('Not sure', '不确定')), h('p.hint', null, r.known ? L(`${Math.round(r.confidence * 100)}% sure. Coloured words made the difference.`, `把握 ${Math.round(r.confidence * 100)}%。着色的词影响了判断。`) : L('It knows none of these words.', '这些词它都不认识。')),
      r.known > 0 && h('p.words', null, r.parts.flatMap(p => { const s = h('span', null, p.word); s.style.background = `color-mix(in srgb, ${(p.push >= 0) === (r.label === 'scam') ? '#d9503c' : '#2ea860'} ${Math.round(Math.abs(p.push) / max * 65)}%, transparent)`; return [s, ' ']; })),
      h('div.line', null, h('span.hint', null, L('Wrong? Teach it:', '判断错了？教教它：')), ['scam', 'safe'].map(l => h('button.btn', { type: 'button', onclick: act(async () => { show(await api('scam', { text: input.value, label: l })); await refresh(); toast(L('Learned ✓', '学会了 ✓')); }) }, names[l])))));
  };
  page(L('Scam check', '诈骗检测'), L('A tiny engine that learned from short examples in English and Chinese. It always runs on this PC.', '一个小型引擎，从简短的英文和中文例子中学习，始终在这台电脑上运行。'),
    h('form.card', { onsubmit: act(async e => { e.preventDefault(); if (input.value.trim()) show(await api('scam', { text: input.value })); }) }, input, h('button.btn.main', { type: 'submit' }, icon('shield-alert'), L('Check', '检查'))), out,
    h('p.hint', null, L(`Right on ${S.scam.right} of ${S.scam.total} test messages it never trained on. It only weighs words, so treat it as a hint, not proof.`, `在 ${S.scam.total} 条没有学过的测试消息中答对了 ${S.scam.right} 条。它只衡量用词，请当作提示，而不是证据。`)));
}

const BRANDS = ['gpt', 'claude', 'gemini', 'gemma', 'muse', 'nova', 'grok', 'inkling', 'nemotron', 'granite', 'liquid', 'bonsai', 'kimi', 'minimax', 'deepseek', 'qwen', 'glm', 'step', 'hunyuan', 'ling', 'ernie', 'mimo'];
const logo = n => { const b = BRANDS.find(b => n.toLowerCase().includes(b)); return b ? h('img.logo', { src: `img/b-${b}.svg`, alt: '' }) : pic('i-chip'); };
const LOCAL = [['bonsai-2:4b', '1.6 GB', L => L('Small and quick', '小巧快速')], ['granite4.1:3b', '2.1 GB', L => L('IBM. Light', 'IBM，轻量')], ['nemotron-3-nano:4b', '2.8 GB', L => L('NVIDIA. For 4 GB of graphics memory', 'NVIDIA，适合 4 GB 显存')], ['qwen3.5:4b', '3.3 GB', L => L('From Alibaba. Smarter, a bit slower', '阿里巴巴，更聪明，稍慢')], ['gemma4:e2b', '4.6 GB', L => L('Google. For 8 GB of graphics memory', 'Google，适合 8 GB 显存')], ['qwen3.5:9b', '6.6 GB', L => L('Alibaba. For 8 GB of graphics memory', '阿里巴巴，适合 8 GB 显存')], ['mimo-v2.6:9b', '6.6 GB', L => L('Xiaomi. Made for agents, 8 GB of graphics memory', '小米，为智能体打造，适合 8 GB 显存')], ['gpt-oss:20b', '14 GB', L => L('OpenAI. For 16 GB of graphics memory', 'OpenAI，适合 16 GB 显存')], ['qwen3.8:27b', '18 GB', L => L('Alibaba. For 24 GB of graphics memory', '阿里巴巴，适合 24 GB 显存')], ['qwen4:35b-a3b', '37 GB', L => L('Alibaba. For a PC with 48 GB of memory or more', '阿里巴巴，适合 48 GB 以上内存的电脑')]];
function modelPage(tab = S.settings.provider) {
  const s = S.settings, set = act(async p => { await api('settings', p); await refresh(); modelPage(); toast(L('Saved ✓', '已保存 ✓')); });
  const pick = (id, i, t, d) => h('button.pick', { type: 'button', 'aria-pressed': String(tab === id), onclick: () => modelPage(id) }, pic(i), h('span', null, h('b', null, t), h('small', null, d)));
  page(L('Model', '模型'), L('The brain of your agent. Use any model you like and switch whenever you want.', '助手的大脑。想用哪个模型都行，随时可以更换。'),
    h('div.card', null, h('div.two', null, pick('ollama', 'i-laptop', L('On this PC', '在这台电脑上'), L('Private and free. Needs a decent computer.', '私密且免费，需要性能尚可的电脑。')), pick('api', 'i-cloud', L('Online service', '在线服务'), L('Smarter, for a small fee. Your chat leaves this PC.', '更聪明，费用不高，但对话会离开这台电脑。')))),
    ...(tab === 'api' ? apiCards(s, set) : localCards(s, set)),
    h('div.card', null, h('h2', null, L('Chat length', '对话长度')), h('p', null, L('How much it can look back on. More needs more memory, or costs more online.', '它能回看多少内容。越长越占内存，在线使用时也更贵。')), h('select', { 'aria-label': L('Chat length', '对话长度'), onchange: e => set({ context: +e.target.value }) }, [4096, 8192, 16384, 32768, 65536, 131072].map(n => h('option', { value: n, selected: n === s.context }, `${n / 1024}K tokens`)))));
}
function localCards(s, set) {
  const e = S.engine, bar = h('progress', { max: 1, value: 0 }), note = h('p.hint'), job = h('div', { hidden: true }, bar, note), name = h('input', { placeholder: 'qwen3.5:4b', spellcheck: false, 'aria-label': L('Model name', '模型名称') });
  const pull = act(async m => { if (!m) return; job.hidden = false; note.textContent = L('Starting…', '正在开始…'); document.querySelectorAll('.get').forEach(b => { b.disabled = true; });
    try { for await (const p of stream('pull', { model: m })) { if (p.type === 'error') throw new Error(p.text); if (p.total) { bar.value = (p.done || 0) / p.total; note.textContent = `${m}: ${Math.round(bar.value * 100)}% ${L('of', '/')} ${(p.total / 1e9).toFixed(1)} GB`; } else if (p.status) note.textContent = p.status; } await api('settings', { provider: 'ollama' }); await refresh(); if (view === 'model') modelPage(); toast(L('Model ready ✓', '模型已就绪 ✓')); }
    finally { job.hidden = true; document.querySelectorAll('.get').forEach(b => { b.disabled = false; }); } });
  if (!e.ok) return [h('div.card', null, h('h2', null, L('Start Ollama first', '请先启动 Ollama')), h('p', null, L('Ollama is the free app that runs models on your PC. Get it from ollama.com/download, open it, then check again.', 'Ollama 是在电脑上运行模型的免费软件。从 ollama.com/download 下载并打开，然后重新检查。')), h('p.hint', null, e.error), h('button.btn.main', { type: 'button', onclick: act(async () => { await refresh(); modelPage('ollama'); if (!S.engine.ok) toast(L('Still no answer.', '仍然没有响应。')); }) }, icon('refresh-cw'), L('Check again', '重新检查'))), address(s, set)];
  return [h('div.card', null, h('h2', null, L('Installed', '已安装')), e.models.length ? h('ul.list', null, e.models.map(m => { const on = s.provider === 'ollama' && m.name === s.model; return h('li', null, logo(m.name), h('span', null, m.name, h('small', null, `${(m.size / 1e9).toFixed(1)} GB`)), h('button.btn' + (on ? '.main' : ''), { type: 'button', disabled: on, onclick: () => set({ provider: 'ollama', model: m.name }) }, on ? L('In use', '使用中') : L('Use', '使用'))); })) : h('p', null, L('No model yet. Download one below.', '还没有模型，请在下方下载。')), check(L('Think before answering', '回答前先思考'), L('Better on hard questions, but slower. Only some models can.', '难题答得更好，但更慢，只有部分模型支持。'), s.think, { onchange: ev => set({ think: ev.target.checked }) })[0]),
    h('div.card', null, h('h2', null, L('Download a model', '下载模型')), h('p', null, L('This is the only step that needs the internet.', '只有这一步需要联网。')), h('ul.list', null, LOCAL.filter(([m]) => !e.models.some(x => x.name === m)).map(([m, z, d]) => h('li', null, logo(m), h('span', null, m, h('small', null, `${z} · ${d(L)}`)), h('button.btn.get', { type: 'button', onclick: () => pull(m) }, icon('download'), L('Get', '下载'))))), h('div.line', null, name, h('button.btn.get', { type: 'button', onclick: () => pull(name.value.trim()) }, icon('download'), L('Get any model', '下载其他模型'))), h('p.hint', null, L('Any name from ollama.com/library works. Pick one marked "tools", or it can only chat.', 'ollama.com/library 上的任何名称都可以。请选带有“tools”标记的，否则只能聊天。')), job), address(s, set)];
}
function address(s, set) {
  const url = h('input', { value: s.ollama, spellcheck: false, 'aria-label': L('Ollama address', 'Ollama 地址') }), [row, remote] = check(L('Allow another computer', '允许使用另一台电脑'), L('For Ollama on your own server or a rented GPU. Your chat goes there.', '用于你自己服务器或租用 GPU 上的 Ollama，对话会发送到那里。'), s.allowRemote);
  return h('div.card', null, h('h2', null, L('Ollama address', 'Ollama 地址')), url, row, h('button.btn', { type: 'button', onclick: () => set({ ollama: url.value, allowRemote: remote.checked }) }, L('Save address', '保存地址')));
}
function apiCards(s, set) {
  const known = S.services.find(x => x.url && x.url === s.apiUrl) || (s.apiUrl ? S.services.at(-1) : S.services[0]);
  const url = h('input', { value: s.apiUrl || known.url, spellcheck: false, placeholder: 'https://.../v1' }), key = h('input', { type: 'password', autocomplete: 'off', placeholder: S.engine.key ? L('Saved. Leave empty to keep it.', '已保存，留空则保持不变。') : 'sk-...' }), model = h('input', { value: s.apiModel || known.model, spellcheck: false, placeholder: L('Load the list, or type a name', '加载列表，或直接输入名称') }), hint = h('small'), list = h('ul.list'), find = h('input', { type: 'search', hidden: true, placeholder: L('Search models', '搜索模型'), 'aria-label': L('Search models', '搜索模型') });
  const say = x => { hint.textContent = x.keys ? L(`Make a key at ${x.keys}. It stays on this PC.`, `在 ${x.keys} 创建密钥，密钥只保存在这台电脑上。`) : L('It stays on this PC.', '只保存在这台电脑上。'); }; say(known);
  const [row, agree] = check(L('I understand my chat and the files the agent reads are sent to this service', '我明白，对话和助手读取的文件会发送到这个服务'), '', s.provider === 'api');
  let all = []; const draw = () => { const q = find.value.toLowerCase(); list.replaceChildren(...all.filter(m => m.name.toLowerCase().includes(q)).slice(0, 40).map(m => h('li', null, h('span', null, m.name, m.in != null && h('small', null, L(`$${m.in} in, $${m.out} out per million tokens`, `每百万词元：输入 $${m.in}，输出 $${m.out}`))), h('button.btn', { type: 'button', onclick: () => { model.value = m.name; model.focus(); } }, L('Pick', '选择'))))); };
  find.oninput = draw;
  const service = h('select', { onchange: e => swap(S.services.find(v => v.id === e.target.value)) }, S.services.map(x => h('option', { value: x.id, selected: x === known }, x.id === 'custom' ? L('Other (OpenAI format)', '其他（OpenAI 格式）') : x.name)));
  const swap = x => { url.value = x.url; model.value = x.model; key.value = ''; key.placeholder = 'sk-...'; all = []; find.hidden = true; draw(); say(x); };
  const choose = p => { const x = S.services.find(v => v.id === 'openrouter'); if (url.value !== x.url) { service.value = x.id; swap(x); } model.value = p.id; const have = S.engine.key && url.value === s.apiUrl; key.scrollIntoView({ block: 'center' }); (have ? agree : key).focus({ preventScroll: true }); toast(have ? L(`${p.name} picked. Press "Use this model".`, `已选择 ${p.name}，请点“使用这个模型”。`) : L(`${p.name} picked. Add your OpenRouter key.`, `已选择 ${p.name}，请填写 OpenRouter 密钥。`)); };
  const groups = [['smart', L('Smartest', '最聪明')], ['value', L('Good value', '性价比高')], ['cheap', L('Cheapest', '最便宜')], ['other', L('Other brands', '其他品牌')]];
  const picks = [['us', L('US-based AI labs', '美国 AI 实验室')], ['cn', L('China-based AI labs', '中国 AI 实验室')]].map(([from, head]) => h('div.card', null, h('h2', null, head), h('p', null, L(`One OpenRouter key opens all of them. Prices are per million tokens, checked ${S.picks.checked}. A higher score is smarter.`, `一个 OpenRouter 密钥即可使用全部模型。价格按每百万词元计，核对日期 ${S.picks.checked}。分数越高越聪明。`)),
    groups.filter(([g]) => S.picks.list.some(p => p.from === from && p.group === g)).map(([g, title]) => h('div', null, h('h3', null, title), h('ul.list.picks', null, S.picks.list.filter(p => p.from === from && p.group === g).map(p => h('li', null, logo(p.icon), h('span', null, p.name, h('small', null, `${p.by} · ${L(`$${p.in} in, $${p.out} out`, `输入 $${p.in}，输出 $${p.out}`)} · ${p.score ? L('score ', '分数 ') + p.score : L('no score yet', '暂无分数')}`)), h('button.btn', { type: 'button', 'aria-label': L('Pick ', '选择 ') + p.name, onclick: () => choose(p) }, L('Pick', '选择')))))))));
  return [h('form.card', { onsubmit: act(async e => { e.preventDefault(); if (!agree.checked) throw new Error(L('Tick the box first.', '请先勾选确认框。')); if (!model.value.trim()) throw new Error(L('Pick a model first.', '请先选择模型。')); await set({ provider: 'api', apiUrl: url.value, apiModel: model.value, ...(key.value && { key: key.value }) }); }) },
    h('h2', null, L('Online service', '在线服务')), h('p', null, L('Bring your own key. You pay the service directly.', '使用你自己的密钥，费用直接付给服务商。')),
    field(L('Service', '服务'), '', service),
    field(L('Address', '地址'), '', url), h('label.f', null, L('API key', 'API 密钥'), hint, key), field(L('Model', '模型'), '', model),
    h('button.btn', { type: 'button', onclick: act(async () => { if (key.value) { await api('settings', { apiUrl: url.value, key: key.value }); } all = await api('models', { apiUrl: url.value }); find.hidden = all.length < 8; draw(); if (!all.length) toast(L('This service gives no list. Type the name.', '这个服务没有提供列表，请输入名称。')); }) }, icon('refresh-cw'), L('Load the model list', '加载模型列表')), find, list, row,
    h('div.line', null, h('button.btn.main', { type: 'submit' }, icon('check'), L('Use this model', '使用这个模型')), S.engine.key && h('button.btn.bad', { type: 'button', onclick: () => set({ provider: 'ollama', apiUrl: s.apiUrl, key: '' }) }, icon('trash-2'), L('Remove the key', '删除密钥')))), ...picks];
}

document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
load().then(() => go('dash')).catch(e => { if (document.body.classList.contains('locked')) return; $('#main').append(h('div.err', null, e.message)); });
