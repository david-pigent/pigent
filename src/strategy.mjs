// Three classic strategies, the user's own script, and an honest test on past prices. No network in this file.
import { openScript } from './script.mjs';

export const KINDS = {
  cross: { a: [2, 100, 20], b: [3, 200, 50], text: s => `Buy when the ${s.a}-candle average crosses above the ${s.b}-candle average. Sell when it crosses back below.` },
  rsi: { a: [5, 50, 30], b: [50, 95, 70], text: s => `Buy when the 14-candle RSI drops below ${s.a} (oversold). Sell when it rises above ${s.b}.` },
  breakout: { a: [5, 200, 20], b: [2, 200, 10], text: s => `Buy when the price closes above the highest high of the last ${s.a} candles. Sell when it closes below the lowest low of the last ${s.b}.` },
  script: { text: s => `Follows these rules:\n${s.script}\n` },
};
export const READY = ['cross', 'rsi', 'breakout'];
export const INTERVALS = { '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };
export const FEE = .001, SLIP = .0005;   // Normal Binance spot fee, plus a little for the price moving while you buy.

const number = (v, [min, max, normal]) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : normal; };
export function cleanRules(s = {}) {
  if (s.kind === 'script') {
    const out = { kind: 'script', interval: INTERVALS[s.interval] ? s.interval : '1d', a: 0, b: 0, stop: number(s.stop, [0, 90, 0]), take: number(s.take, [0, 1000, 0]), script: String(s.script ?? '').replace(/^\s*```\w*\n|\n?```\s*$/g, '').trimEnd() };
    if (!openScript(out.script).sells && !out.stop && !out.take) throw new Error('This script never sells. Add a line such as: sell when close < sma(50). Or fill in a stop loss or take profit.'); return out;
  }
  const kind = READY.includes(s.kind) ? s.kind : 'cross', k = KINDS[kind], out = { kind, interval: INTERVALS[s.interval] ? s.interval : '1d', a: Math.round(number(s.a, k.a)), b: Math.round(number(s.b, k.b)), stop: number(s.stop, [0, 90, 0]), take: number(s.take, [0, 1000, 0]) };
  if (kind === 'cross' && out.b <= out.a) throw new Error('The slow average must be longer than the fast one.');
  return out;
}
export const sma = (list, n) => { let s = 0; return list.map((v, i) => { s += v; if (i >= n) s -= list[i - n]; return i >= n - 1 ? s / n : null; }); };
export function rsi(list, n = 14) {
  const out = list.map(() => null); let up = 0, down = 0;
  for (let i = 1; i < list.length; i++) {
    const d = list[i] - list[i - 1], u = Math.max(d, 0), w = Math.max(-d, 0);
    if (i <= n) { up += u / n; down += w / n; } else { up = (up * (n - 1) + u) / n; down = (down * (n - 1) + w) / n; }
    if (i >= n) out[i] = up + down === 0 ? 50 : 100 * up / (up + down);
  }
  return out;
}
export const warmup = s => s.kind === 'script' ? 839 : s.kind === 'cross' ? s.b : s.kind === 'rsi' ? 15 : Math.max(s.a, s.b);
const read = (c, s) => s.kind === 'script' ? openScript(s.script).run(c) : { signals: signals(c, s), ready: warmup(s) };
// What each closed candle says. Only looks at that candle and the ones before it.
export function signals(c, s) {
  if (s.kind === 'script') return read(c, s).signals;
  const close = c.map(x => x.c);
  if (s.kind === 'cross') { const f = sma(close, s.a), l = sma(close, s.b); return c.map((_, i) => !i || l[i - 1] == null ? '' : f[i] > l[i] && f[i - 1] <= l[i - 1] ? 'buy' : f[i] < l[i] && f[i - 1] >= l[i - 1] ? 'sell' : ''); }
  if (s.kind === 'rsi') { const r = rsi(close); return r.map(v => v == null ? '' : v < s.a ? 'buy' : v > s.b ? 'sell' : ''); }
  return c.map((x, i) => i >= s.a && x.c > Math.max(...c.slice(i - s.a, i).map(y => y.h)) ? 'buy' : i >= s.b && x.c < Math.min(...c.slice(i - s.b, i).map(y => y.l)) ? 'sell' : '');
}
const dip = list => { let top = 0, worst = 0; for (const v of list) { top = Math.max(top, v); worst = Math.max(worst, 1 - v / top); } return worst; };
export function backtest(c, s) {
  const { signals: sig, ready: from } = read(c, s); if (c.length < from + 30) throw new Error('There is not enough price history for this test.');
  let cash = 1, coins = 0, entry = 0, paid = 0, next = ''; const line = [], hold = [], trades = [], bought = c[from].o * (1 + SLIP);
  const sell = price => { cash = coins * price * (1 - SLIP) * (1 - FEE); trades.push(cash / paid - 1); coins = 0; };
  for (let i = from; i < c.length; i++) {
    const x = c[i];
    // A signal on a closed candle is only acted on at the next opening price.
    if (next === 'buy' && !coins) { entry = x.o * (1 + SLIP); paid = cash; coins = cash * (1 - FEE) / entry; cash = 0; } else if (next === 'sell' && coins) sell(x.o);
    if (coins && s.stop && x.l <= entry * (1 - s.stop / 100)) sell(Math.min(x.o, entry * (1 - s.stop / 100)));
    if (coins && s.take && x.h >= entry * (1 + s.take / 100)) sell(Math.max(x.o, entry * (1 + s.take / 100)));
    next = sig[i]; line.push(cash + coins * x.c); hold.push((1 - FEE) * x.c / bought);
  }
  const cut = Math.floor(line.length * .7), gain = l => l.at(-1) - 1, late = l => l.at(-1) / l[cut] - 1, every = Math.max(1, Math.ceil(line.length / 120));
  return { from: c[from].t, to: c.at(-1).t, candles: line.length, trades: trades.length, wins: trades.filter(t => t > 0).length, open: coins > 0, buys: sig.filter(x => x === 'buy').length, notes: s.kind === 'script' ? openScript(s.script).notes : [], result: gain(line), hold: gain(hold), dip: dip(line), holdDip: dip(hold), late: late(line), holdLate: late(hold), lateFrom: c[from + cut].t,
    curve: line.map((v, i) => ({ t: c[from + i].t, v: +v.toFixed(4), h: +hold[i].toFixed(4) })).filter((_, i, l) => (l.length - 1 - i) % every === 0) };
}
