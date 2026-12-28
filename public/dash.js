'use strict';
/* ---------- dashboard: every number is counted from the chats on this PC ---------- */
let N = null, tab = 'summary', range = 7;
const KINDS = [['look', 'folder-open', () => L('Looked in files', '查看文件')], ['save', 'pencil-line', () => L('Saved files', '保存文件')], ['note', 'notebook-pen', () => L('Kept notes', '记录记忆')], ['scam', 'shield-alert', () => L('Checked for scams', '检查诈骗')]];
const locale = () => lang === 'zh' ? 'zh-CN' : 'en-US', day = (t, o = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat(locale(), o).format(t), num = n => n.toLocaleString(locale());
const when = t => new Date(t).toDateString() === new Date().toDateString() ? day(t, { hour: '2-digit', minute: '2-digit' }) : day(t);
const sum = (list, k) => list.reduce((s, d) => s + d[k], 0);
const one = (n, en, many, zh) => L(n === 1 ? en : many, zh);

function svg(tag, props, ...kids) { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); e.append(...kids); return e; }
// A ring of short arcs. `part` is how much of it is filled, from 0 to 1.
function ring(part, text, kind) {
  const gap = 14, one = 360 / 6, on = Math.round(part * 6) || (part > 0 ? 1 : 0), at = d => { const r = (d - 90) * Math.PI / 180; return `${(24 + 20 * Math.cos(r)).toFixed(2)} ${(24 + 20 * Math.sin(r)).toFixed(2)}`; };
  return h('span.ring' + (kind ? '.k-' + kind : ''), { 'aria-hidden': 'true' }, svg('svg', { viewBox: '0 0 48 48' }, ...Array.from({ length: 6 }, (_, i) => svg('path', { d: `M${at(i * one + gap / 2)}A20 20 0 0 1 ${at((i + 1) * one - gap / 2)}`, class: i < on ? 'on' : '' }))), h('b', null, text));
}
const tile = (label, value, note, i, colour, to, good) => h('button.tile.c-' + colour, { type: 'button', onclick: to }, h('span.name', null, label), icon(i), h('strong', null, value), h('small', null, good && h('span.up', null, icon('trend')), note));

function setup() {
  const a = me(), list = [[S.ready, 'cpu', L('Pick a model', '选择模型'), L('The brain of your agent', '助手的大脑'), () => go('model')], [!!a.folder && !a.missing, 'folder-open', L('Connect a folder', '连接文件夹'), L('So it can read your files', '让它能读取你的文件'), () => part('folder')], [S.voice.ready, 'mic', L('Turn on voice', '开启语音'), L('Talk instead of typing', '用说话代替打字'), () => go('voice')], [S.chats.length > 0, 'message-circle', L('Ask something', '问点什么'), L('Start your first chat', '开始第一个对话'), () => fresh()]], done = list.filter(x => x[0]).length;
  if (done === list.length) return null;
  return h('section', null, h('div.head', null, h('h2', null, L('Finish setting up', '完成设置')), h('span.hint', null, L(`${done} of ${list.length} done`, `已完成 ${done} / ${list.length}`))),
    h('div.strip', null, list.map(([ok, i, t, d, to]) => h('button' + (ok ? '.done' : ''), { type: 'button', onclick: to }, h('span.spot', null, icon(ok ? 'check' : i)), h('span', null, h('b', null, t), h('small', null, ok ? L('Done', '完成') : d))))));
}
function actionsCard(days) {
  const parts = KINDS.map(([k, i, t]) => ({ k, i, t: t(), n: sum(days, k) })), all = parts.reduce((s, p) => s + p.n, 0), share = p => Math.round(p.n / all * 100) + '%';
  const card = h('section.card.chart', { 'aria-label': L('What it did', '完成的工作') }, h('div.head', null, h('div', null, h('h3', null, L('What it did', '完成的工作')), h('p', null, L('Steps your assistants took inside chats', '助手在对话中执行的步骤')))));
  if (!all) { card.append(h('div.none', null, h('p', null, L('No steps in this period. Ask about a file in your folder and it shows up here.', '这段时间没有步骤。问一问文件夹里的文件，记录就会出现在这里。')), h('button.btn', { type: 'button', onclick: () => fresh() }, icon('plus'), L('New chat', '新对话')))); return card; }
  card.append(h('p.big', null, h('strong', null, num(all)), ' ', one(all, 'step', 'steps', '个步骤')),
    h('div.split', { 'aria-hidden': 'true' }, parts.filter(p => p.n).map(p => { const e = h('span.k-' + p.k, { title: `${p.t}: ${p.n} (${share(p)})` }, p.n / all >= .12 && h('b', null, share(p)), h('i')); e.style.flexGrow = p.n; return e; })),
    h('ul.key', null, parts.map(p => h('li.k-' + p.k, null, h('i', { 'aria-hidden': 'true' }), h('span', null, p.t), h('b', null, num(p.n))))));
  return card;
}
function askedCard(days) {
  const top = Math.max(...days.map(d => d.asked)), all = sum(days, 'asked'), steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000], unit = steps.find(s => s * 4 >= top) || top, max = Math.max(1, Math.ceil(top / unit)) * unit, tip = h('div.tip', { hidden: true });
  const card = h('section.card.chart', { 'aria-label': L('Questions per day', '每日提问') }, h('div.head', null, h('div', null, h('h3', null, L('Questions per day', '每日提问')), h('p', null, `${day(days[0].at)} ${L('to', '至')} ${day(days.at(-1).at)}`))));
  if (!all) { card.append(h('div.none', null, h('p', null, L('Nothing asked in this period yet.', '这段时间还没有提问。')), h('button.btn', { type: 'button', onclick: () => fresh() }, icon('plus'), L('New chat', '新对话')))); return card; }
  const every = days.length > 7 ? 7 : 1, plot = h('div.plot', { 'aria-hidden': 'true', onpointerleave: () => { tip.hidden = true; } }, Array.from({ length: max / unit + 1 }, (_, i) => { const g = h('span.grid', null, num(i * unit)); g.style.bottom = i * unit / max * 100 + '%'; return g; }),
    h('div.cols', null, days.map((d, i) => { const b = h('i'); b.style.height = d.asked / max * 100 + '%'; return h('span.col', { onpointerenter: e => { tip.replaceChildren(h('b', null, num(d.asked)), ' ' + one(d.asked, 'question', 'questions', '个问题'), h('small', null, day(d.at, { weekday: 'long', day: 'numeric', month: 'short' }))); tip.hidden = false; const p = plot.getBoundingClientRect(), c = e.currentTarget.getBoundingClientRect(); tip.style.left = Math.min(p.width - 75, Math.max(75, c.left - p.left + c.width / 2)) + 'px'; } }, b, (days.length - 1 - i) % every === 0 && h('small', null, days.length > 7 ? day(d.at) : day(d.at, { weekday: 'short' }))); })), tip);
  card.append(h('p.big', null, h('strong', null, num(all)), ' ', one(all, 'question', 'questions', '个问题')), plot,
    h('details.table', null, h('summary', null, L('Show as a table', '以表格显示')), h('table', null, h('thead', null, h('tr', null, h('th', { scope: 'col' }, L('Day', '日期')), h('th', { scope: 'col' }, L('Questions', '提问数')))), h('tbody', null, days.filter(d => d.asked).map(d => h('tr', null, h('td', null, day(d.at)), h('td', null, num(d.asked))))))));
  return card;
}
function activity(list) {
  if (!list.length) return h('div.card.none', null, h('p', null, L('Nothing here yet. When an assistant reads or saves a file, it is listed here.', '这里还是空的。助手读取或保存文件后，会记录在这里。')), h('button.btn', { type: 'button', onclick: () => fresh() }, icon('plus'), L('New chat', '新对话')));
  return h('ul.feed', null, list.map(r => { const k = KINDS.find(x => x[0] === r.kind); return h('li', null, h('button', { type: 'button', onclick: () => openChat(r.chat) }, h('span.dot.k-' + r.kind, null, icon(k[1])), h('span.what', null, h('b', null, (TOOL[r.name]?.[1] || k[2])({ path: r.about, query: r.about })), h('small', null, r.title)), !r.ok && h('span.no', null, L('Not done', '未执行')), h('time', { dateTime: new Date(r.at).toISOString() }, when(r.at)))); }));
}
function summary() {
  const week = N.days.slice(-7), days = N.days.slice(-range), files = S.assistants.reduce((s, a) => s + a.files, 0), folders = S.assistants.filter(a => a.folder && !a.missing).length, chats = sum(week, 'chats'), saves = sum(week, 'save'), most = Math.max(1, ...S.assistants.map(a => N.assistants[a.id]?.asked || 0));
  return [setup(),
    h('section', null, h('h2', null, L('Overview', '总览')), h('div.tiles', null,
      tile(L('Chats', '对话'), num(S.chats.length), chats ? L(`+${chats} this week`, `本周 +${chats}`) : L('None new this week', '本周没有新增'), 'message-circle', 'blue', () => show('chats'), chats > 0),
      tile(L('Files saved', '已保存文件'), num(N.total.save), saves ? L(`+${saves} this week`, `本周 +${saves}`) : L('Always asks you first', '每次都会先问你'), 'pencil-line', 'orange', () => show('activity'), saves > 0),
      tile(L('Files it can read', '可读取文件'), num(files), folders ? L(`in ${folders} ${folders === 1 ? 'folder' : 'folders'}`, `在 ${folders} 个文件夹中`) : L('No folder connected', '未连接文件夹'), 'folder-open', 'aqua', () => part('folder')),
      tile(L('Memory notes', '记忆条数'), num(S.memories.length), L('room for 100', '最多 100 条'), 'notebook-pen', 'yellow', () => go('memory')))),
    h('section', null, h('h2', null, L('Assistants', '助手')), h('div.strip', null, S.assistants.slice(0, 4).map(a => { const n = N.assistants[a.id]?.asked || 0; return h('button', { type: 'button', onclick: () => { who = localStorage.who = a.id; fresh(); } }, ring(n / most, num(n)), h('span', null, h('b', null, a.name), h('small', null, `${one(n, 'question', 'questions', '个问题')} · ${a.missing ? L('folder is gone', '文件夹不见了') : a.folder ? `${num(a.files)} ${L('files', '个文件')}` : L('no folder', '无文件夹')}`))); }), S.assistants.length < 4 && h('button.add', { type: 'button', onclick: () => { go('assistants'); assistantPage('new'); } }, h('span.spot', null, icon('plus')), h('span', null, h('b', null, L('Add an assistant', '添加助手')), h('small', null, L('With its own rules and folder', '有自己的规则和文件夹')))))),
    h('section', null, h('div.head', null, h('h2', null, L('Activity', '活动')), h('div.seg', { role: 'group', 'aria-label': L('Period', '时间段') }, [7, 30].map(n => h('button', { type: 'button', 'aria-pressed': String(range === n), onclick: () => { range = n; draw(); $(`.seg button:nth-child(${n === 7 ? 1 : 2})`).focus({ preventScroll: true }); } }, L(`${n} days`, `${n} 天`))))), h('div.charts', null, actionsCard(days), askedCard(days))),
    N.recent.length > 0 && h('section', null, h('div.head', null, h('h2', null, L('Latest steps', '最近步骤')), h('button.link', { type: 'button', onclick: () => show('activity') }, L('See all', '查看全部'))), activity(N.recent.slice(0, 5)))];
}
const allChats = () => S.chats.length ? h('ul.feed', null, S.chats.map(c => h('li', null, h('button', { type: 'button', onclick: () => openChat(c.id) }, h('span.dot', null, icon('message-circle')), h('span.what', null, h('b', null, c.title), h('small', null, S.assistants.find(a => a.id === c.assistant)?.name || L('Deleted assistant', '已删除的助手'))), h('time', { dateTime: new Date(c.at).toISOString() }, when(c.at))), h('button.del', { type: 'button', 'aria-label': L('Delete chat: ', '删除对话：') + c.title, onclick: () => dropChat(c) }, icon('trash-2'))))) : h('div.card.none', null, h('p', null, L('No chats yet.', '还没有对话。')), h('button.btn', { type: 'button', onclick: () => fresh() }, icon('plus'), L('New chat', '新对话')));

const show = t => { tab = t; view === 'dash' ? draw() : go('dash'); };
function draw() {
  const main = $('#main'), at = $('.wide')?.scrollTop || 0, same = main.dataset.tab === tab; main.dataset.tab = tab;
  main.replaceChildren(title('home', L('Your work', '你的工作')),
    h('nav.tabs', { 'aria-label': L('Dashboard sections', '概览分区') }, [['summary', 'chart', L('Summary', '摘要')], ['chats', 'message-circle', L('Chats', '对话')], ['activity', 'clock', L('Activity', '活动')]].map(([id, i, t]) => h('button', { type: 'button', 'aria-current': tab === id ? 'true' : null, onclick: () => show(id) }, icon(i), t))),
    h('div.wide', null, !N ? h('p.hint', { role: 'status' }, L('Counting…', '统计中…')) : tab === 'chats' ? allChats() : tab === 'activity' ? activity(N.recent) : summary().filter(Boolean)));
  if (same) $('.wide').scrollTop = at;
}
async function dashPage() { draw(); try { N = await api('stats'); } catch (e) { $('.wide')?.replaceChildren(h('div.err', { role: 'alert' }, h('span', null, e.message), h('button.btn', { type: 'button', onclick: dashPage }, L('Try again', '重试')))); return; } if (view === 'dash') draw(); }

/* ---------- search and "are you sure": the browser's own dialog keeps the focus inside ---------- */
function modal(cls, props, ...kids) { const back = document.activeElement, d = h('dialog.' + cls, { ...props, onclose: () => { d.remove(); if (back?.isConnected) back.focus(); }, onclick: e => { if (e.target === d) d.close(); } }, ...kids); document.body.append(d); d.showModal(); return d; }
function sure(head, text, yes, run) {
  const no = h('button.btn', { type: 'button', autofocus: true, onclick: () => d.close() }, L('Keep', '保留')), d = modal('sure', { role: 'alertdialog', 'aria-labelledby': 'sure-h', 'aria-describedby': 'sure-p' }, h('h2', { id: 'sure-h' }, head), h('p', { id: 'sure-p' }, text), h('div.line', null, no, h('button.btn.danger', { type: 'button', onclick: act(async () => { d.close(); await run(); }) }, icon('trash-2'), yes)));
}
function finder() {
  if ($('dialog')) return;
  const input = h('input', { type: 'search', 'aria-label': L('Search', '搜索'), placeholder: L('Search chats, memory and pages', '搜索对话、记忆和页面'), autofocus: true }), list = h('ul.feed'), d = modal('find', { 'aria-label': L('Search', '搜索') }, h('div.findbar', null, icon('search'), input, h('button.btn', { type: 'button', 'aria-label': L('Close', '关闭'), onclick: () => d.close() }, icon('x'))), list);
  const all = [...AREAS().map(([v, i, t]) => [i, t, L('Page', '页面'), () => go(v)]), ...S.assistants.map(a => ['users', a.name, L('Assistant', '助手'), () => { go('assistants'); assistantPage(a.id); }]), ...S.chats.map(c => ['message-circle', c.title, L('Chat', '对话') + ' · ' + when(c.at), () => openChat(c.id)]), ...S.memories.map(m => ['notebook-pen', m.text, L('Memory', '记忆'), () => go('memory')])];
  const fill = () => { const q = input.value.trim().toLowerCase(), hits = all.filter(x => x[1].toLowerCase().includes(q)).slice(0, q ? 20 : 8); list.replaceChildren(...hits.map(([i, t, s, to]) => h('li', null, h('button', { type: 'button', onclick: () => { d.close(); to(); } }, h('span.dot', null, icon(i)), h('span.what', null, h('b', null, t), h('small', null, s)))))); if (!hits.length) list.append(h('li.hint', null, L('Nothing found.', '没有找到。'))); };
  let late, turn = 0; const deep = () => { clearTimeout(late); const q = input.value.trim(), mine = ++turn; if (q.length < (/\p{Script=Han}/u.test(q) ? 2 : 3)) return; late = setTimeout(async () => { try { const hits = await api('find', { text: q }), seen = new Set(S.chats.filter(c => c.title.toLowerCase().includes(q.toLowerCase())).map(c => c.id)), more = hits.filter(x => !seen.has(x.id)); if (mine !== turn || !d.open || !more.length) return; if (!$('button', list)) list.replaceChildren(); list.append(...more.map(x => h('li', null, h('button', { type: 'button', onclick: () => { d.close(); openChat(x.id); } }, h('span.dot', null, icon('message-circle')), h('span.what', null, h('b', null, x.text), h('small', null, `${L('In', '来自')} ${x.title} · ${when(x.at)}`)))))); } catch {} }, 180); };
  input.oninput = () => { fill(); deep(); }; input.onkeydown = e => { if (e.key === 'Enter') $('button', list)?.click(); }; fill();
}
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && S) { e.preventDefault(); finder(); } });
