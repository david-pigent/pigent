// What the agent can do. Tools marked "ask" wait for the user's yes every single time.
import path from 'node:path';
import fs from 'node:fs';
import * as files from './files.mjs';
import { money, pairOf, pct, ruleArgs, testText } from './trade.mjs';
import { away, cleanTime, spoken } from './work.mjs';
import { LOOKS, SIZES, design } from './make.mjs';
import { KINDS, READY, cleanRules } from './strategy.mjs';

const text = (description) => ({ type: 'string', description });
const coin = { symbol: text('The coin, for example BTC.') }, num = description => ({ type: 'number', description });
const RULES = { kind: { type: 'string', enum: ['cross', 'rsi', 'breakout'], description: 'cross: two moving averages. rsi: buy low, sell high. breakout: buy new highs.' }, interval: { type: 'string', enum: ['1h', '4h', '1d'], description: 'Candle size. Normally 1d.' }, fast: num('cross only'), slow: num('cross only'), buy_below: num('rsi only'), sell_above: num('rsi only'), breakout_candles: num('breakout only'), exit_candles: num('breakout only'), stop_loss: num('Percent. 0 is off.'), take_profit: num('Percent. 0 is off.'), script: text('For any other method. Own rules or Pine Script, one per line, for example:\nfast = ema(close, 12)\nbuy when crossover(fast, ema(close, 26)) and rsi(14) < 70\nsell when close < lowest(10)[1]\nKnown: open high low close volume, sma ema wma rsi atr macd bb stoch cci highest lowest change crossover crossunder supertrend.') };
const MONEY = { paper: 'practice money', testnet: 'the test network', live: 'REAL money' };
const graphicName = a => { const p = String(a.path || String(a.title).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40).replace(/^-|-$/g, '') || 'graphic'); return p.replace(/\.(svg|png|jpe?g|webp)$/i, '') + '.svg'; };
// Small models like to squeeze the user's own method into a ready-made kind and drop half of it. Then the test would be about something else.
export const ownMethod = t => /\b(my|this|own)\b[^.\n]{0,20}\b(method|rules?|script|system)\b|我的(方法|规则|策略|脚本)|(这个|以下)脚本/i.test(t) || /\bbuy (when|if)\b/i.test(t) || /(时|就)买入|买入条件/.test(t);
const wantScript = (a, c) => { if (!a.script && ownMethod(c.said || '')) throw new Error('The user gave their own rules, so a ready-made kind would leave some out. Call this again with script, and put in every rule, for example:\nbuy when rsi(14) < 30 and close > sma(200)\nsell when rsi(14) > 60'); };
const TOOLS = {
  list_files: {
    group: 'files', description: 'List the files in the user\'s folder.', params: { contains: text('Optional. Only names that contain this text.') }, required: [],
    run({ contains }, c) {
      const q = String(contains ?? '').toLowerCase(), all = files.walk(c.folder), hit = all.filter(f => f.rel.toLowerCase().includes(q));
      return hit.length ? hit.slice(0, 100).map(f => `${f.rel} (${Math.max(1, Math.round(f.size / 1024))} KB)`).join('\n') + (hit.length > 100 ? `\n...and ${hit.length - 100} more` : '') : all.length ? 'No file name matches.' : 'The folder has no readable files.';
    },
  },
  search_files: {
    group: 'files', description: 'Search inside the user\'s files. Use this first for any question their files could answer.', params: { query: text('A few key words, in the language of the files.') }, required: ['query'],
    run({ query }, c) {
      const hits = files.search(c.folder, query);
      return hits.length ? hits.map(h => `[${h.file}, line ${h.line}]\n${h.text}`).join('\n\n') : 'Nothing found. Try other words, or list_files.';
    },
  },
  read_file: {
    group: 'files', description: 'Read one file from the user\'s folder.', params: { path: text('The path exactly as list_files or search_files shows it.'), from_line: { type: 'integer', description: 'Optional. Start at this line.' } }, required: ['path'],
    run({ path: p, from_line }, c) {
      const lines = files.readText(c.folder, p).split('\n'), from = Math.max(1, Math.round(+from_line) || 1); let out = '', i = from - 1;
      for (; i < lines.length && out.length + lines[i].length < 6000; i++) out += lines[i] + '\n';
      if (!out && i < lines.length) { out = lines[i].slice(0, 6000) + '\n'; i++; }
      return !out.trim() ? 'The file has no text there.' : out + (i < lines.length ? `...the file goes on. Read again with from_line ${i + 1}.` : '');
    },
  },
  write_file: {
    group: 'write', ask: true, needs: 'folder', description: 'Create a file in the user\'s folder, or replace one. Also makes real Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files. The user is asked first. Only when the user wants a file.', params: { path: text('For example report.docx, budget.xlsx, slides.pptx or notes/summary.md.'), content: text('The full text. For .docx use # headings, - bullets, **bold** and | tables |. For .xlsx write CSV with a header row, and formulas such as =SUM(B2:B9). For .pptx start every slide with "# Title", then 3 to 5 short "- " bullets.') }, required: ['path', 'content'],
    preview({ path: p, content }, c) { const f = files.resolve(c.folder, p, { write: true }); return { target: path.join(c.folder, f.rel), replaces: fs.existsSync(f.full), content: String(content ?? '') }; },
    run({ path: p, content }, c) { const r = files.writeText(c.folder, p, content, path.join(c.store.dir, 'backups')); return `Saved ${r.rel}.` + (r.backup ? ' The old version was backed up.' : ''); },
  },
  make_graphic: {
    group: 'write', ask: true, needs: 'folder', description: 'Make a picture with text for a social post, story, poster or banner. The user sees it first.', params: { title: text('The big text, up to 8 words.'), text: text('Optional. One or two short sentences.'), label: text('Optional. A few words at the top, such as "New" or "50% off".'), footer: text('Optional. A name, website or date. Only if the user gave it.'), size: { type: 'string', enum: Object.keys(SIZES), description: 'square for a post, story for a tall one, wide for a banner.' }, colors: { type: 'string', enum: Object.keys(LOOKS) }, path: text('File name ending in .svg, for example promo.svg.') }, required: ['title'],
    preview(a, c) { const f = files.resolve(c.folder, graphicName(a), { write: true }); return { target: path.join(c.folder, f.rel), replaces: fs.existsSync(f.full), svg: design(a), content: '' }; },
    run(a, c) { const r = files.writeText(c.folder, graphicName(a), design(a), path.join(c.store.dir, 'backups')); return `Saved ${r.rel}. The user can also save it as a PNG from the chat.`; },
  },
  remember: {
    group: 'memory', ask: true, description: 'Keep one short fact about the user for later chats. The user is asked first. Only when the user asks you to remember something.', params: { fact: text('One short sentence.') }, required: ['fact'],
    preview({ fact }) { return { content: String(fact ?? '').slice(0, 300) }; },
    run({ fact }, c) { c.store.remember(fact); return 'Remembered.'; },
  },
  add_task: {
    group: 'tasks', description: 'Put something on the user\'s to-do list, with a reminder time if there is one. Use it when the user says "remind me" or "I have to".', params: { task: text('Short, in the user\'s language.'), due: text('Optional. Date and time as YYYY-MM-DD HH:MM.') }, required: ['task'],
    run({ task, due }, c) { const t = c.work.addTask({ text: task, due }); return `Added: ${t.text}${t.due ? `, due ${spoken(t.due)}` : ', no date'}.`; },
  },
  list_tasks: {
    group: 'tasks', description: 'Show the user\'s open tasks. Use it for any question about plans, deadlines or what to do today.', params: {}, required: [],
    run(a, c) { const l = c.work.tasks.filter(t => !t.done).sort((a, b) => (a.due || Infinity) - (b.due || Infinity)).slice(0, 60); return l.map(t => `- ${t.text}${t.due ? ` (${away(t.due)}, ${spoken(t.due)})` : ''}`).join('\n') || 'No open tasks.'; },
  },
  finish_task: { group: 'tasks', description: 'Mark one task as done.', params: { task: text('The words of the task.') }, required: ['task'], run({ task }, c) { return `Done: ${c.work.finish(task).text}.`; } },
  save_job: {
    group: 'tasks', ask: true, description: 'Let the assistant do something by itself at a set time, again and again. The user is asked first. Only for repeated work such as "every morning".', params: { name: text('A short name.'), instructions: text('What to do each time, as a full request.'), time: text('HH:MM, 24-hour clock.'), days: { type: 'string', enum: ['daily', 'weekdays', 'weekends'] } }, required: ['instructions', 'time'],
    preview(a) { return { content: `${cleanTime(a.time)} · ${a.days || 'daily'}\n${String(a.instructions).slice(0, 1000)}` }; },
    run(a, c) { const j = c.work.saveJob({ name: a.name, ask: a.instructions, time: a.time, days: a.days, assistant: c.assistant }); return `Saved "${j.name}", ${a.days || 'daily'} at ${j.time}.`; },
  },
  market: {
    group: 'trade', description: 'Current price and trend numbers of a coin. Use this for any question about a price.', params: coin, required: ['symbol'],
    async run({ symbol }, c) { const m = await c.trade.market(symbol); return `${m.symbol}: ${money(m.price)} USDT, ${pct(m.change)} in 24 hours, ${pct(m.month)} in 30 days. 20-day average ${m.sma20 ? money(m.sma20) : 'unknown'}, 50-day average ${m.sma50 ? money(m.sma50) : 'unknown'}, RSI ${m.rsi?.toFixed(0) ?? 'unknown'}. 30-day range ${money(m.low)} to ${money(m.high)}.`; },
  },
  portfolio: {
    group: 'trade', description: 'What the user owns in the trading account, and the latest orders.', params: {}, required: [],
    async run(a, c) { const p = await c.trade.account(), { orders } = c.trade.state; return `Account: ${MONEY[p.mode]}. Total ${money(p.total)} USDT, of which ${money(p.usdt)} USDT is cash.\n${p.coins.map(x => `${x.asset}: ${+x.qty.toPrecision(6)}, worth ${money(x.value)} USDT`).join('\n') || 'No coins.'}\nLatest orders: ${orders.filter(o => o.mode === p.mode).slice(0, 5).map(o => `${o.side} ${money(o.usdt)} USDT of ${o.base} (${o.state})`).join('; ') || 'none'}.`; },
  },
  test_strategy: {
    group: 'trade', description: 'Test a trading strategy on past prices. Leave kind and script out to compare the three ready-made kinds. For the user\'s own method use script. Use this before you suggest a strategy.', params: { ...coin, ...RULES }, required: ['symbol'],
    async run(a, c) { wantScript(a, c); const kinds = a.script ? ['script'] : READY.includes(a.kind) ? [a.kind] : READY, out = []; for (const kind of kinds) out.push(testText(await c.trade.test(ruleArgs(kinds.length > 1 ? { symbol: a.symbol, interval: a.interval, stop_loss: a.stop_loss, take_profit: a.take_profit, kind } : a)))); return out.join('\n\n') + '\n\nPast results do not predict future ones. Now tell the user the result, the result of just holding and the worst drop, with these numbers.'; },
  },
  save_strategy: {
    group: 'trade', ask: true, description: 'Save a strategy for the user. The user is asked first, and starts it on the Trading page.', params: { name: text('A short name.'), ...coin, ...RULES, spend_usdt: num('USDT to spend per buy.') }, required: ['symbol'],
    preview(a, c) { wantScript(a, c); const r = cleanRules(ruleArgs(a)); if (!a.script && !READY.includes(a.kind)) throw new Error('Give a kind or a script.'); return { content: `${pairOf(a.symbol)} · ${r.interval}\n${r.script || KINDS[r.kind].text(r)}\nStop loss: ${r.stop ? r.stop + '%' : 'off'} · Take profit: ${r.take ? r.take + '%' : 'off'}\nPer buy: ${parseFloat(a.spend_usdt) || 50} USDT` }; },
    run(a, c) { const s = c.trade.saveStrategy(ruleArgs(a)); return `Saved "${s.name}". It is off. The user can start it on the Trading page.`; },
  },
  place_order: {
    group: 'trade', ask: true, description: 'Buy or sell a coin at the current price. The user is asked first. Only when the user clearly asks to buy or sell.', params: { side: { type: 'string', enum: ['buy', 'sell'] }, ...coin, usdt: num('Amount in USDT.'), quantity: num('Instead of usdt: amount in coins.'), all: { type: 'boolean', description: 'Sell everything of this coin.' } }, required: ['side', 'symbol'],
    async preview(a, c) { c.order = await c.trade.prepare(a, 'agent'); return { order: c.order }; },
    async run(a, c) { const o = await c.trade.execute(c.order.id); return `Done with ${MONEY[o.mode]}: ${o.side === 'buy' ? 'bought' : 'sold'} ${+o.qty.toPrecision(6)} ${o.base} for ${money(o.usdt)} USDT at ${money(o.price)}.`; },
  },
  check_message: {
    group: 'scam', description: 'Check whether a message the user received looks like a scam. Gives a label, how sure it is, and the words behind it.', params: { message: text('The message, word for word.') }, required: ['message'],
    run({ message }, c) {
      const r = c.scam.check(message);
      return r.known ? `Looks like: ${r.label} (${Math.round(r.confidence * 100)}% sure). Words behind it: ${r.words.join(', ') || 'none'}. This is a small word-based check and can be wrong.` : 'Not sure: it knows none of these words.';
    },
  },
};

export function available(assistant) {
  return Object.entries(TOOLS).filter(([, t]) => assistant.tools[t.group] && ((t.group !== 'files' && t.needs !== 'folder') || assistant.folder))
    .map(([name, t]) => ({ type: 'function', function: { name, description: t.description, parameters: { type: 'object', properties: t.params, required: t.required } } }));
}

export async function use(name, args, ctx, ask) {
  const t = TOOLS[name];
  if (!t || !ctx.allowed.has(name)) return { ok: false, text: `There is no tool called ${String(name).slice(0, 40)}.` };
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }
  args = args && typeof args === 'object' ? args : {};
  try {
    const miss = t.required.filter(k => args[k] == null || args[k] === '');
    if (miss.length) throw new Error(`Missing: ${miss.join(', ')}.`);
    if (t.ask && !await ask({ tool: name, ...await t.preview(args, ctx) })) return { ok: false, denied: true, text: ctx.away ? 'This runs while the user is away, so nobody can approve it. Say what you would do instead.' : 'The user said no. Do not try again. Continue without it.' };
    return { ok: true, text: String(await t.run(args, ctx)) };
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    return { ok: false, text: `Did not work: ${e.message}` };
  }
}
