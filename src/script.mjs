// The user's own strategy script. It reads simple rules ("buy when rsi(14) < 30") and the common part of TradingView's Pine Script.
// The script is never run as a program: this file reads it word by word and only knows the names listed here, so it cannot reach files, keys or the network.
export const SCRIPT_MAX = 20_000;
const LEN_MAX = 400, TIME_MAX = 2000;
const bad = (line, text) => { throw Object.assign(new Error(`Line ${line}: ${text}`), { line }); };

/* ---------- words ---------- */
const OPS = [':=', '+=', '-=', '*=', '/=', '==', '!=', '<=', '>=', '=>', '<', '>', '+', '-', '*', '/', '%', '?', ':', '(', ')', '[', ']', ',', '='];
const JOIN = new Set(['and', 'or', '?', ':', '+', '*', '/', '%', '==', '!=', '<', '>', '<=', '>=', ',']), OPEN = new Set([...JOIN, '-', 'not', '=', ':=', '(', '[']);
function words(text, line) {
  const out = []; let i = 0;
  while (i < text.length) {
    const rest = text.slice(i); let m;
    if ((m = rest.match(/^\s+/))) { i += m[0].length; continue; }
    if (rest.startsWith('//')) break;
    if ((m = rest.match(/^"((?:[^"\\]|\\.)*)"|^'((?:[^'\\]|\\.)*)'/))) out.push({ k: 'text', v: m[1] ?? m[2], line });
    else if ((m = rest.match(/^#[0-9a-fA-F]{6,8}/))) out.push({ k: 'text', v: m[0], line });
    else if ((m = rest.match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i))) out.push({ k: 'num', v: +m[0], line });
    else if ((m = rest.match(/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*/))) out.push({ k: ['and', 'or', 'not'].includes(m[0]) ? 'op' : 'name', v: m[0], line });
    else { const o = OPS.find(x => rest.startsWith(x)); if (!o) bad(line, `"${rest[0]}" is not understood here.`); m = [o]; out.push({ k: 'op', v: o, line }); }
    i += m[0].length;
  }
  return out;
}
// Lines with their indentation. A line that is clearly unfinished is joined with the next one.
function rows(src) {
  const out = []; let depth = 0;
  src.replace(/\r\n?/g, '\n').replace(/[\u00a0\u3000]/g, ' ').split('\n').forEach((raw, i) => {
    const w = words(raw, i + 1); if (!w.length) return;
    const last = out.at(-1), tail = last?.w.at(-1), more = last && (depth > 0 || (tail.k === 'op' && OPEN.has(tail.v)) || (w[0].k === 'op' && JOIN.has(w[0].v)));
    if (more) last.w.push(...w); else out.push({ indent: raw.match(/^\s*/)[0].replace(/\t/g, '    ').length, w, line: i + 1 });
    for (const x of w) if (x.k === 'op') depth += '(['.includes(x.v) ? 1 : ')]'.includes(x.v) ? -1 : 0;
    if (depth < 0) bad(i + 1, 'There is a closing bracket too many.');
  });
  if (depth > 0) bad(out.at(-1).line, 'A bracket is not closed.');
  return out;
}

/* ---------- sentences ---------- */
const TYPES = new Set(['float', 'int', 'bool', 'string', 'color', 'series', 'simple', 'const']), NOT_YET = new Set(['for', 'while', 'switch', 'import', 'export', 'method', 'type', 'enum', 'library', 'varip']);
const RANK = { or: 1, and: 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
function reader(w, line) {
  let i = 0, deep = 0; const at = () => w[i], here = () => (w[i] || w.at(-1))?.line ?? line, is = v => w[i]?.k === 'op' && w[i].v === v, take = v => is(v) && !!++i, need = v => { if (!take(v)) bad(here(), `"${v}" is missing.`); };
  const expr = () => { if (++deep > 60) bad(here(), 'This is nested too deeply.'); const a = binary(1); let out = a; if (take('?')) { const b = expr(); need(':'); out = { t: 'if', a, b, c: expr(), line: a.line }; } deep--; return out; };
  function binary(rank) { let a = unary(); while (w[i]?.k === 'op' && RANK[w[i].v] >= rank) { const o = w[i++], b = binary(RANK[o.v] + 1); a = { t: 'op', v: o.v, a, b, line: o.line }; } return a; }
  function unary() { const l = here(); if (++deep > 60) bad(l, 'This is nested too deeply.'); let out; if (take('-')) out = { t: 'neg', a: unary(), line: l }; else if (take('+')) out = unary(); else if (take('not')) out = { t: 'not', a: binary(3), line: l }; else out = post(); deep--; return out; }
  function post() {
    const x = w[i++]; if (!x) bad(line, 'This line is not finished.'); let a;
    if (x.k === 'num' || x.k === 'text') a = { t: 'val', v: x.v, line: x.line };
    else if (x.v === '(' && x.k === 'op') { a = expr(); need(')'); }
    else if (x.k === 'name') {
      if (NOT_YET.has(x.v) || x.v === 'if') bad(x.line, `"${x.v}" cannot be used here.`); a = { t: 'name', v: x.v, line: x.line };
      if (take('(')) { a.t = 'call'; a.args = []; a.named = new Map(); while (!is(')')) { if (w[i]?.k === 'name' && w[i + 1]?.k === 'op' && w[i + 1].v === '=') { const n = w[i].v; i += 2; a.named.set(n, expr()); } else a.args.push(expr()); if (!take(',')) break; } need(')'); }
    } else bad(x.line, `"${x.v}" is not expected here.`);
    while (take('[')) { const n = expr(); need(']'); a = { t: 'past', a, n, line: x.line }; }
    return a;
  }
  return { at, take, is, expr, next: () => w[i++], peek: n => w[i + n], end: () => { if (i < w.length) bad(here(), `"${w[i].v}" is not expected here.`); } };
}
function parse(src) {
  const list = rows(src); let i = 0;
  const block = indent => { const out = []; while (i < list.length && list[i].indent >= indent) { if (list[i].indent > indent) bad(list[i].line, 'This line is indented too far.'); out.push(sentence(indent)); } return out; };
  const body = (indent, line) => { if (!(list[i]?.indent > indent)) bad(line, 'Indent the lines that belong to this "if".'); return block(list[i].indent); };
  function sentence(indent) {
    const { w, line } = list[i++], r = reader(w, line), first = w[0], done = x => { r.end(); return { ...x, line }; };
    if (w.some(x => x.k === 'op' && x.v === '=>')) bad(line, 'Own functions with "=>" are not supported. Write the calculation out.');
    if (first.k === 'name' && NOT_YET.has(first.v)) bad(line, `"${first.v}" is not supported.`);
    if (first.v === 'if' && first.k === 'name') {
      r.next(); const parts = [{ when: r.expr(), then: null }]; r.end(); parts[0].then = body(indent, line); let other = [];
      while (list[i]?.indent === indent && list[i].w[0].v === 'else' && list[i].w[0].k === 'name') { const e = list[i++], q = reader(e.w, e.line); q.next(); if (q.at()?.v === 'if') { q.next(); const when = q.expr(); q.end(); parts.push({ when, then: body(indent, e.line) }); } else { q.end(); other = body(indent, e.line); break; } }
      return { t: 'when', parts, other, line };
    }
    if (first.v === 'else') bad(line, 'This "else" has no "if" before it.');
    if (first.k === 'name' && /^(buy|sell)$/i.test(first.v) && (/^(when|if)$/i.test(w[1]?.v) || w[1]?.v === ':')) { r.next(); r.next(); return done({ t: 'order', side: first.v.toLowerCase(), when: r.expr() }); }
    if (first.v === '[' && first.k === 'op') { r.next(); const names = []; do { const n = r.next(); if (n?.k !== 'name') bad(line, 'Give names between the brackets.'); names.push(n.v); } while (r.take(',')); if (!r.take(']') || !r.take('=')) bad(line, 'Write it as [a, b] = ...'); return done({ t: 'many', names, a: r.expr() }); }
    let keep = false; if (first.v === 'var' && first.k === 'name') { keep = true; r.next(); }
    while (r.at()?.k === 'name' && TYPES.has(r.at().v) && r.peek(1)?.k === 'name') r.next();
    const n = r.at(), o = r.peek(1);
    if (n?.k === 'name' && o?.k === 'op' && ['=', ':=', '+=', '-=', '*=', '/='].includes(o.v)) { r.next(); r.next(); const a = r.expr(); return done(o.v === '=' ? { t: 'new', name: n.v, a, keep } : { t: 'set', name: n.v, a: o.v === ':=' ? a : { t: 'op', v: o.v[0], a: { t: 'name', v: n.v, line }, b: a, line } }); }
    if (keep) bad(line, 'Write it as var name = value.');
    return done({ t: 'do', a: r.expr() });
  }
  if (!list.length) throw new Error('The script is empty.'); return block(list[0].indent);
}

/* ---------- indicators: each one sees one candle at a time, so it can never look ahead ---------- */
const mean = l => l.reduce((a, b) => a + b, 0) / l.length, some = Number.isFinite;
const store = () => { const h = []; return (x, n) => { h.push(x); if (h.length > LEN_MAX + 1) h.shift(); if (h.length < n) return null; const w = h.slice(-n); return w.every(some) ? w : null; }; };
const over = fn => () => { const h = store(); return (b, x, n) => { const w = h(x, n); return w ? fn(w, n) : NaN; }; };
const smooth = alpha => () => { let v = NaN; const first = []; return (b, x, n) => { if (!some(x)) return v; if (some(v)) return v += alpha(n) * (x - v); first.push(x); return first.length >= n ? v = mean(first.slice(-n)) : NaN; }; };
const deviation = w => { const m = mean(w); return Math.sqrt(mean(w.map(x => (x - m) ** 2))); };
const weighted = w => w.reduce((s, x, i) => s + x * (i + 1), 0) / (w.length * (w.length + 1) / 2);
const range = () => { let last = NaN; return b => { const r = some(last) ? Math.max(b.h - b.l, Math.abs(b.h - last), Math.abs(b.l - last)) : b.h - b.l; last = b.c; return r; }; };
const crossing = fn => () => { let p = NaN, q = NaN; return (b, x, y) => { const r = fn(x, y, p, q); p = x; q = y; return r; }; };
const up = (x, y, p, q) => x > y && p <= q, down = (x, y, p, q) => x < y && p >= q;
const ago = fn => () => { const h = store(); return (b, x, n) => { const w = h(x, n + 1); return w ? fn(w.at(-1), w[0]) : NaN; }; };
const TA = {
  sma: over(mean), wma: over(weighted), stdev: over(deviation), sum: over(w => w.reduce((a, b) => a + b, 0)), highest: over(w => Math.max(...w)), lowest: over(w => Math.min(...w)), ema: smooth(n => 2 / (n + 1)), rma: smooth(n => 1 / n),
  cci: over(w => { const m = mean(w), d = mean(w.map(x => Math.abs(x - m))); return d ? (w.at(-1) - m) / (.015 * d) : 0; }),
  change: ago((x, y) => x - y), mom: ago((x, y) => x - y), roc: ago((x, y) => 100 * (x - y) / y),
  rising: () => { const h = store(); return (b, x, n) => { const w = h(x, n + 1); return !!w && w.slice(0, -1).every(v => v < x); }; }, falling: () => { const h = store(); return (b, x, n) => { const w = h(x, n + 1); return !!w && w.slice(0, -1).every(v => v > x); }; },
  crossover: crossing(up), crossunder: crossing(down), cross: crossing((...a) => up(...a) || down(...a)),
  rsi: () => { let last = NaN; const u = TA.rma(), d = TA.rma(); return (b, x, n) => { const g = x - last; last = x; const a = u(b, Math.max(g, 0), n), c = d(b, Math.max(-g, 0), n); return a + c === 0 ? 50 : 100 * a / (a + c); }; },
  hma: () => { const a = TA.wma(), c = TA.wma(), e = TA.wma(); return (b, x, n) => e(b, 2 * a(b, x, Math.max(1, Math.floor(n / 2))) - c(b, x, n), Math.max(1, Math.floor(Math.sqrt(n)))); },
  vwma: () => { const a = TA.sum(), c = TA.sum(); return (b, x, n) => a(b, x * b.v, n) / c(b, b.v, n); },
  tr: () => range(), atr: () => { const r = range(), s = TA.rma(); return (b, n) => s(b, r(b), n); },
  macd: () => { const f = TA.ema(), s = TA.ema(), g = TA.ema(); return (b, x, n, m, k) => { const v = f(b, x, n) - s(b, x, m), w = g(b, v, k); return [v, w, v - w]; }; },
  bb: () => { const m = TA.sma(), s = TA.stdev(); return (b, x, n, k) => { const a = m(b, x, n), d = s(b, x, n) * k; return [a, a + d, a - d]; }; },
  stoch: () => { const h = TA.highest(), l = TA.lowest(); return (b, x, hi, lo, n) => { const a = h(b, hi, n), c = l(b, lo, n); return a === c ? 50 : 100 * (x - c) / (a - c); }; },
  supertrend: () => { const s = TA.atr(); let hi = NaN, lo = NaN, last = NaN, dir = 1; return (b, k, n) => { const a = s(b, n) * k, m = (b.h + b.l) / 2; if (!some(a)) { last = b.c; return [NaN, NaN]; } const u = m + a, d = m - a, h = !some(hi) || u < hi || last > hi ? u : hi, l = !some(lo) || d > lo || last < lo ? d : lo; if (some(hi)) dir = dir === 1 ? (b.c > h ? -1 : 1) : (b.c < l ? 1 : -1); hi = h; lo = l; last = b.c; return [dir === -1 ? l : h, dir]; }; },
  dmi: () => { const r = range(), s = TA.rma(), p = TA.rma(), q = TA.rma(), x = TA.rma(); let h = NaN, l = NaN; return (b, n, k) => { const u = b.h - h, d = l - b.l, t = r(b); h = b.h; l = b.l; const v = some(u) ? s(b, t, n) : NaN, a = 100 * p(b, some(u) ? (u > d && u > 0 ? u : 0) : NaN, n) / v, c = 100 * q(b, some(d) ? (d > u && d > 0 ? d : 0) : NaN, n) / v; return [a, c, x(b, a + c === 0 ? 0 : 100 * Math.abs(a - c) / (a + c), k)]; }; },
};
// Names of the inputs in order. "x" is a price, "n" a number of candles, "k" any number. The last part fills in what is usually left out.
const SHAPE = { sma: 'x n', ema: 'x n', rma: 'x n', wma: 'x n', hma: 'x n', vwma: 'x n', stdev: 'x n', sum: 'x n', rsi: 'x n', cci: 'x n', highest: 'x n', lowest: 'x n', rising: 'x n', falling: 'x n', roc: 'x n', change: 'x n', mom: 'x n', crossover: 'x x', crossunder: 'x x', cross: 'x x', tr: '', atr: 'n', macd: 'x n n n', bb: 'x n k', stoch: 'x x x n', supertrend: 'k n', dmi: 'n n' };
const NAMED = { x: ['source', 'source1', 'source2', 'high', 'low'], n: ['length', 'fastlen', 'slowlen', 'siglen', 'atrPeriod', 'diLength', 'adxSmoothing'], k: ['mult', 'factor'] };
const USUAL = { rsi: [14], atr: [14], cci: [20], change: [1], mom: [10], roc: [10], macd: [12, 26, 9], bb: [20, 2], stoch: [14], supertrend: [3, 10], dmi: [14, 14] };
const round = (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d;
const MATH = { abs: Math.abs, max: Math.max, min: Math.min, round, floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt, pow: Math.pow, log: Math.log, log10: Math.log10, exp: Math.exp, sign: Math.sign, avg: (...l) => mean(l), nz: (x, d = 0) => typeof x === 'number' && !some(x) ? d : x, na: x => typeof x === 'number' && !some(x), iff: (a, b, c) => a ? b : c, float: x => x, int: Math.trunc, bool: x => !!x };
const date = fn => b => fn(new Date(b.t));
const PRICE = { open: b => b.o, high: b => b.h, low: b => b.l, close: b => b.c, volume: b => b.v, hl2: b => (b.h + b.l) / 2, hlc3: b => (b.h + b.l + b.c) / 3, ohlc4: b => (b.o + b.h + b.l + b.c) / 4, time: b => b.t, year: date(d => d.getUTCFullYear()), month: date(d => d.getUTCMonth() + 1), dayofmonth: date(d => d.getUTCDate()), dayofweek: date(d => d.getUTCDay() + 1), hour: date(d => d.getUTCHours()), minute: date(d => d.getUTCMinutes()) };
const LOOKS = /^(plot|plotshape|plotchar|plotarrow|plotcandle|plotbar|hline|fill|bgcolor|barcolor|alert|alertcondition|indicator|study|strategy|max_bars_back)$|^(label|line|box|table|linefill|polyline|color|log|runtime)\./, STYLE = /^(color|shape|location|size|plot|hline|label|line|text|position|extend|xloc|yloc|display|format|barmerge|scale|font|alert)\./;
const base = n => n.replace(/^(ta|math)\./, ''), own = (o, k) => Object.hasOwn(o, k);

/* ---------- running it over the candles ---------- */
function build(tree, ctx) {
  const { vars, notes, shorts, longs } = ctx; let deep = 0;
  const number = (f, line, what) => () => { const v = f(); if (!Number.isInteger(Math.round(v)) || v < 1 || v > LEN_MAX) bad(line, `${what} needs a number of candles from 1 to ${LEN_MAX}.`); return Math.round(v); };
  const local = (line, what) => { if (deep) bad(line, `Move ${what} above the "if" and give it a name first.`); };
  function ta(e, n) {
    local(e.line, e.v); const kinds = SHAPE[n] ? SHAPE[n].split(' ') : [], usual = [...(USUAL[n] || [])], given = [...e.args];
    const xs = kinds.filter(k => k === 'x').length; for (const key of e.named.keys()) if (!Object.values(NAMED).some(l => l.includes(key))) bad(e.line, `${e.v} has no input called "${key}".`);
    // rsi(14) means rsi(close, 14). highest(20) looks at the highs, lowest(20) at the lows.
    const rest = kinds.length - xs, src = v => ({ t: 'name', v, line: e.line });
    if (!e.named.size && kinds[0] === 'x' && xs !== 2) { if (given.length <= rest && !(given.length === 1 && ['rsi', 'change', 'mom', 'roc', 'cci', 'macd', 'bb'].includes(n) && priceLike(given[0]))) given.unshift(...(xs === 3 ? ['close', 'high', 'low'] : [n === 'highest' ? 'high' : n === 'lowest' ? 'low' : 'close']).map(src)); }
    const used = new Set(), args = kinds.map((k, i) => { let a = given[i]; if (!a) { const key = [...e.named.keys()].filter(x => !used.has(x)).find(x => NAMED[k].includes(x) && (kinds.filter(y => y === k).length === 1 || NAMED[k].indexOf(x) >= 0)); if (key) { used.add(key); a = e.named.get(key); } } const spare = k === 'x' ? null : usual.shift(); if (!a && spare != null) a = { t: 'val', v: spare, line: e.line }; if (!a && k === 'x' && xs === 1) a = src(n === 'highest' ? 'high' : n === 'lowest' ? 'low' : 'close'); if (!a) bad(e.line, `${e.v} needs more between the brackets.`); const f = value(a); return k === 'n' ? number(f, e.line, e.v) : f; });
    if (given.length > kinds.length) bad(e.line, `${e.v} has too much between the brackets.`);
    if (e.named.size > 1 && kinds.filter(k => k === 'n').length > 1 && n !== 'supertrend') order(e, n);
    const run = TA[n](); return () => { const v = run(ctx.bar, ...args.map(f => f())); if (Array.isArray(v) ? !v.every(some) : typeof v === 'number' && !some(v)) ctx.waiting = true; return v; };
  }
  const order = (e, n) => { const want = { macd: ['fastlen', 'slowlen', 'siglen'], dmi: ['diLength', 'adxSmoothing'] }[n] || [], got = [...e.named.keys()].filter(k => want.includes(k)); if (got.some((k, i) => i && want.indexOf(k) < want.indexOf(got[i - 1]))) bad(e.line, `Write the inputs of ${e.v} in their normal order.`); };
  const priceLike = a => a.t === 'name' && (own(PRICE, a.v) || vars.get(a.v)?.price);
  function call(e) {
    const n = base(e.v);
    if (LOOKS.test(e.v)) { if (e.named.has('default_qty_value')) notes.add('size'); return () => NaN; }
    if (/^input(\.|$)/.test(e.v)) { const d = e.named.get('defval') || e.args[0]; if (!d) bad(e.line, 'This input has no starting value.'); return value(d); }
    if (/^strategy\./.test(e.v)) return deal(e);
    if (n === 'timestamp') { const a = e.args.map(value); return () => { const v = a.map(f => f()); return v.length === 1 ? Date.parse(v[0]) : Date.UTC(...v.filter(x => typeof x === 'number').map((x, i) => i === 1 ? x - 1 : x)); }; }
    if (own(TA, n)) return n === 'sum' || !e.v.startsWith('math.') ? ta(e, n) : bad(e.line, `${e.v} is not supported.`);
    if (own(MATH, n)) { if (e.named.size || !e.args.length) bad(e.line, `Check what is between the brackets of ${e.v}.`); const a = e.args.map(value); return () => MATH[n](...a.map(f => f())); }
    return bad(e.line, `${e.v}() is not supported.`);
  }
  function deal(e) {
    const kind = e.v.slice(9), when = e.named.get('when') && value(e.named.get('when')), go = side => () => { if (!when || when()) ctx.say(side); return NaN; };
    if (kind === 'exit') bad(e.line, 'strategy.exit is not supported. Use the stop loss and take profit fields next to the script.');
    if (kind === 'entry' || kind === 'order') {
      for (const k of ['stop', 'limit', 'oca_name', 'oca_type']) if (e.named.has(k)) bad(e.line, `Orders with "${k}" are not supported, only orders at the current price.`);
      if (e.args.length > 3) bad(e.line, 'Only orders at the current price are supported.'); if (e.named.has('qty') || e.args[2]) notes.add('size');
      const d = e.named.get('direction') || e.args[1], way = d?.v === 'strategy.long' || d?.v === 'true' ? 'buy' : d?.v === 'strategy.short' || d?.v === 'false' ? 'sell' : bad(e.line, 'Say strategy.long or strategy.short.'); if (way === 'sell') notes.add('short'); ctx.sides.add(way); return go(way);
    }
    if (kind === 'close' || kind === 'close_all') { const id = kind === 'close' && (e.named.get('id') || e.args[0]); if (id?.t === 'val' && shorts.has(id.v) && !longs.has(id.v)) return () => NaN; ctx.sides.add('sell'); return go('sell'); }   // Closing a short: there is none here.
    return bad(e.line, `${e.v} is not supported.`);
  }
  function value(e) {
    if (e.t === 'val') return () => e.v;
    if (e.t === 'neg') { const a = value(e.a); return () => -a(); } if (e.t === 'not') { const a = value(e.a); return () => !a(); }
    if (e.t === 'if') { const a = value(e.a), b = value(e.b), c = value(e.c); return () => { const x = a(), y = b(), z = c(); return x ? y : z; }; }
    // Both sides are always worked out, because an average has to see every candle.
    if (e.t === 'op') { const a = value(e.a), b = value(e.b), f = MIX[e.v]; return () => { const x = a(), y = b(); return f(x, y); }; }
    if (e.t === 'call') return call(e);
    if (e.t === 'name') {
      const n = e.v, v = vars.get(n); if (v) return () => v.now; if (own(PRICE, n)) return () => PRICE[n](ctx.bar); if (n === 'true' || n === 'false') return () => n === 'true'; if (n === 'na') return () => NaN; if (n === 'ta.tr' || n === 'tr') return ta({ v: n, args: [], named: new Map(), line: e.line }, 'tr'); if (n === 'math.pi') return () => Math.PI; if (STYLE.test(n)) return () => NaN;
      if (own(TA, base(n))) return own(USUAL, base(n)) ? ta({ v: n, args: [], named: new Map(), line: e.line }, base(n)) : bad(e.line, `${n} needs a number of candles, for example ${base(n)}(20).`);
      if (/^strategy\.(position|opentrades|equity|closed|win|loss)/.test(n)) bad(e.line, `${n} is not supported. The app already skips a buy while it holds the coin.`);
      return bad(e.line, `"${n}" is not known. Give it a value first, or check the spelling.`);
    }
    const n = value(e.n), back = () => { const v = Math.round(n()); if (!(v >= 0)) bad(e.line, 'A script cannot look into the future.'); if (v > LEN_MAX) bad(e.line, `Up to ${LEN_MAX} candles back.`); if (ctx.i < v) ctx.waiting = true; return v; };
    if (e.a.t === 'name') { const v = vars.get(e.a.v); if (v) return () => { const k = back(); return k ? v.past[ctx.i - k] ?? NaN : v.now; }; if (own(PRICE, e.a.v)) return () => { const b = ctx.list[ctx.i - back()]; return b ? PRICE[e.a.v](b) : NaN; }; }
    local(e.line, 'this'); const a = value(e.a), past = []; return () => { past[ctx.i] = a(); return past[ctx.i - back()] ?? NaN; };
  }
  function declare(name, line, keep, price) { if (vars.has(name)) bad(line, `"${name}" already exists. Use := to change it.`); if (name.includes('.') || ['true', 'false', 'na', 'else', 'when'].includes(name)) bad(line, `"${name}" cannot be used as a name.`); const v = { now: NaN, past: [], keep, price }; vars.set(name, v); return v; }
  function act(s) {
    if (s.t === 'new') { const a = value(s.a), v = declare(s.name, s.line, s.keep, priceLike(s.a) || (s.a.t === 'call' && s.a.v === 'input.source')); let set = false; return () => { if (!s.keep) v.now = a(); else { const x = a(); if (!set) { v.now = x; set = true; } } }; }
    if (s.t === 'many') { const a = value(s.a), l = s.names.map(n => n === '_' ? {} : declare(n, s.line)); return () => { const v = a(); if (!Array.isArray(v) || v.length !== l.length) bad(s.line, `This gives ${Array.isArray(v) ? v.length : 1} values, not ${l.length}.`); l.forEach((x, i) => { x.now = v[i]; }); }; }
    if (s.t === 'set') { const v = vars.get(s.name) || bad(s.line, `"${s.name}" does not exist yet. Use = the first time.`), a = value(s.a); return () => { v.now = a(); }; }
    if (s.t === 'order') { ctx.sides.add(s.side); const a = value(s.when); return () => { if (a() === true) ctx.say(s.side); }; }
    if (s.t === 'do') return value(s.a);
    const conds = s.parts.map(p => value(p.when)); deep++; const then = s.parts.map(p => p.then.map(act)), other = s.other.map(act); deep--;
    return () => { const c = conds.map(f => f()), k = c.findIndex(Boolean); for (const f of k < 0 ? other : then[k]) f(); };
  }
  return tree.map(act);
}
const MIX = { or: (a, b) => !!a || !!b, and: (a, b) => !!a && !!b, '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => b === 0 ? NaN : a / b, '%': (a, b) => a % b };
const walk = (x, fn) => { if (!x || typeof x !== 'object') return; if (x.t === 'call') fn(x); for (const v of x instanceof Map ? x.values() : Object.values(x)) walk(v, fn); };
function guess(src) {
  if (/^\s*(def |import |from \w+ import|class )/m.test(src) && /:\s*$/m.test(src)) return 'Python';
  if (/\bOn(Tick|Init|Calculate)\s*\(|\bOrderSend\s*\(|#property\b/.test(src)) return 'MetaTrader code';
  if (/\b(function|const|let)\b[^\n]*[{;]/.test(src)) return 'JavaScript';
  return '';
}

export function openScript(src) {
  if (typeof src !== 'string' || !src.trim()) throw new Error('Paste or write a script first.'); if (src.length > SCRIPT_MAX) throw new Error('This script is too long. Up to 20,000 characters.');
  const other = guess(src); if (other) throw Object.assign(new Error(`This looks like ${other}. Only Pine Script and simple rules run here. Your assistant can rewrite it for you.`), { rewrite: true });
  const tree = parse(src), shorts = new Set(), longs = new Set(); walk(tree, e => { if (/^strategy\.(entry|order)$/.test(e.v)) { const d = e.named.get('direction') || e.args[1], id = e.named.get('id') || e.args[0]; if (id?.t === 'val') (/^(strategy\.short|false)$/.test(d?.v) ? shorts : longs).add(id.v); } });
  const start = list => { const ctx = { vars: new Map(), notes: new Set(), sides: new Set(), shorts, longs, list, i: 0, bar: null, waiting: false, buy: false, sell: false, say(s) { ctx[s] = true; } }; return [ctx, build(tree, ctx)]; };
  const [{ sides, notes }] = start([]);
  if (!sides.has('buy')) throw new Error('Nothing in this script buys. Add a line such as: buy when close > sma(50)');
  return { sells: sides.has('sell'), notes: [...notes],
    // What each closed candle says, and from which candle on every indicator had enough history.
    run(list) {
      const [ctx, steps] = start(list), out = [], until = Date.now() + TIME_MAX; let ready = -1;
      for (let i = 0; i < list.length; i++) {
        if (Date.now() > until) throw new Error('This script takes too long. Make it shorter.');
        ctx.i = i; ctx.bar = list[i]; ctx.waiting = ctx.buy = ctx.sell = false; for (const v of ctx.vars.values()) if (!v.keep) v.now = NaN;
        for (const f of steps) f(); for (const v of ctx.vars.values()) v.past[i] = v.now;
        if (ready < 0 && !ctx.waiting) ready = i; out.push(ready < 0 ? '' : ctx.sell ? 'sell' : ctx.buy ? 'buy' : '');
      }
      return { signals: out, ready: ready < 0 ? list.length : ready };
    } };
}
