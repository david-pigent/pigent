// Trading. Starts with practice money. Real orders need a passcode, a key that cannot withdraw, and a click for every single one.
import { createHmac, randomUUID } from 'node:crypto';
import { INTERVALS, KINDS, FEE, SLIP, backtest, cleanRules, rsi, signals, sma, warmup } from './strategy.mjs';

const HOSTS = { data: 'https://data-api.binance.vision', testnet: 'https://testnet.binance.vision', live: 'https://api.binance.com' };
export const MODES = ['paper', 'testnet', 'live'];
const START = 10_000, KEEP = 120_000, DRIFT = .01, SIGNAL_LIFE = 15 * 60_000;
const NAMES = { BITCOIN: 'BTC', ETHEREUM: 'ETH', ETHER: 'ETH', SOLANA: 'SOL', DOGECOIN: 'DOGE', RIPPLE: 'XRP', CARDANO: 'ADA', 比特币: 'BTC', 以太坊: 'ETH', 以太币: 'ETH', 狗狗币: 'DOGE', 瑞波币: 'XRP' };
const FRESH = () => ({ mode: 'paper', limits: { order: 50, day: 200 }, paper: { usdt: START, coins: {} }, orders: [], strategies: [], signals: [] });
const fail = (text, extra) => Object.assign(new Error(text), extra);
const amount = v => { if (v == null || v === '') return 0; const n = parseFloat(String(v).replace(/[,\s$]/g, '')); return Number.isFinite(n) && n > 0 ? n : 0; };
export const pct = v => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
export const money = v => v >= 1 || v === 0 ? v.toFixed(2) : v.toPrecision(4);
const day = t => new Date(t).toISOString().slice(0, 10);

export function pairOf(v) {
  let s = String(v ?? '').trim().toUpperCase(); s = NAMES[s] || s.replace(/[^A-Z0-9]/g, '');
  if (s.length > 4 && s.endsWith('USD')) s = s.slice(0, -3);
  if (!s.endsWith('USDT') || s === 'USDT') s += 'USDT';
  if (!/^[A-Z0-9]{5,20}$/.test(s) || s === 'USDTUSDT') throw fail('Give a coin, for example BTC or ETH.');
  return s;
}
export function floorTo(q, step) { const s = String(step).replace(/0+$/, '').replace(/\.$/, ''), digits = (s.split('.')[1] || '').length; return +(Math.floor(q / +step + 1e-9) * +step).toFixed(digits); }

export class Trade {
  constructor(store, { hosts = HOSTS, every = 60_000 } = {}) { this.store = store; this.hosts = hosts; this.ready = new Map(); this.cache = new Map(); this.queue = Promise.resolve(); if (every) { this.timer = setInterval(() => this.tick().catch(() => {}), every); this.timer.unref(); } }
  stop() { clearInterval(this.timer); }
  get state() { return { ...FRESH(), ...this.store.read('trade.json', {}) }; }
  edit(fn) { const s = this.state, out = fn(s); this.store.write('trade.json', s); return out; }

  /* ---------- prices ---------- */
  async get(url) {
    let r; try { r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12_000) }); } catch { throw fail('Binance is not answering. Check your internet connection.'); }
    const o = await r.json().catch(() => null); if (r.ok && o) return o;
    throw fail(o?.code === -1121 ? 'Binance has no such pair with USDT.' : r.status === 451 || r.status === 403 ? 'Binance does not serve this network or country.' : `Binance said no (${r.status}).`);
  }
  async kept(key, life, load) { const old = this.cache.get(key); if (old && Date.now() - old.at < life) return old.value; const value = await load(); if (this.cache.size > 300) this.cache.clear(); this.cache.set(key, { at: Date.now(), value }); return value; }
  async price(symbol, mode = 'paper') { return +(await this.get(`${mode === 'testnet' ? this.hosts.testnet : this.hosts.data}/api/v3/ticker/price?symbol=${symbol}`)).price; }
  prices() { return this.kept('prices', 15_000, async () => new Map((await this.get(this.hosts.data + '/api/v3/ticker/price')).map(p => [p.symbol, +p.price]))); }
  // Closed candles only, oldest first.
  candles(symbol, interval, count) {
    return this.kept(`${symbol} ${interval} ${count}`, 20_000, async () => {
      let out = [], end = '';
      while (out.length < count) {
        const part = await this.get(`${this.hosts.data}/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${Math.min(1000, count - out.length + 1)}${end}`); if (!part.length) break;
        out = [...part.map(k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], end: k[6] })), ...out]; end = `&endTime=${part[0][0] - 1}`; if (part.length < 500 && out.length < count) break;
      }
      return out.filter(k => k.end < Date.now()).slice(-count);
    });
  }
  rules(symbol, mode) {
    return this.kept(`rules ${symbol} ${mode}`, 3_600_000, async () => {
      const s = (await this.get(`${mode === 'testnet' ? this.hosts.testnet : this.hosts.data}/api/v3/exchangeInfo?symbol=${symbol}`)).symbols?.[0], f = n => s.filters.find(x => x.filterType === n);
      if (!s || s.status !== 'TRADING' || s.isSpotTradingAllowed === false) throw fail('This pair cannot be traded right now.');
      const lot = f('LOT_SIZE'), market = f('MARKET_LOT_SIZE'), least = f('NOTIONAL') || f('MIN_NOTIONAL'); return { base: s.baseAsset, step: +market?.stepSize > +lot.stepSize ? market.stepSize : lot.stepSize, min: Math.max(+lot.minQty, +market?.minQty || 0), max: Math.min(+lot.maxQty, +market?.maxQty || Infinity), least: +least?.minNotional || 5 };
    });
  }
  async market(v) {
    const symbol = pairOf(v), [d, c] = await Promise.all([this.get(`${this.hosts.data}/api/v3/ticker/24hr?symbol=${symbol}`), this.candles(symbol, '1d', 250)]), close = c.map(x => x.c), month = c.slice(-30);
    return { symbol, price: +d.lastPrice, change: +d.priceChangePercent / 100, sma20: sma(close, 20).at(-1), sma50: sma(close, 50).at(-1), rsi: rsi(close).at(-1), high: Math.max(...month.map(x => x.h)), low: Math.min(...month.map(x => x.l)), month: month.length > 1 ? +d.lastPrice / month[0].o - 1 : 0 };
  }
  async test(v) {
    const symbol = pairOf(v.symbol), rules = cleanRules(v), c = await this.candles(symbol, rules.interval, rules.interval === '1d' ? 1500 : 3000);
    return { symbol, ...rules, says: KINDS[rules.kind].text(rules), ...backtest(c, rules) };
  }

  /* ---------- the exchange ---------- */
  keys(mode) { const k = this.store.vault.read().trade?.[mode]; if (!k) throw fail('Connect your Binance key on the Trading page first.'); return k; }
  async signed(mode, method, path, params = {}, keys = this.keys(mode)) {
    const host = this.hosts[mode], shift = await this.kept('clock ' + mode, 600_000, async () => (await this.get(host + '/api/v3/time')).serverTime - Date.now());
    const q = new URLSearchParams({ ...params, recvWindow: 5000, timestamp: Date.now() + shift }).toString(), sign = createHmac('sha256', keys.secret).update(q).digest('hex');
    let r; try { r = await fetch(`${host}${path}?${q}&signature=${sign}`, { method, redirect: 'error', headers: { 'X-MBX-APIKEY': keys.key }, signal: AbortSignal.timeout(12_000) }); } catch { throw fail('Binance did not answer in time.', { unsure: true }); }
    const o = await r.json().catch(() => null); if (r.ok && o) return o;
    throw fail(`Binance said no: ${String(o?.msg || r.status).slice(0, 200)}`, { unsure: r.status >= 500 || (r.ok && !o), number: o?.code });
  }
  async connect(mode, key, secret) {
    if (!['testnet', 'live'].includes(mode)) throw fail('Pick the test network or the real account.');
    if (!this.store.vault.on) throw fail('Set a passcode first. It encrypts your exchange key.');
    const k = { key: String(key ?? '').trim(), secret: String(secret ?? '').trim() }; if (!/^[\x21-\x7e]{10,200}$/.test(k.key) || !/^[\x21-\x7e]{10,200}$/.test(k.secret)) throw fail('Paste both the API key and the secret key.');
    await this.signed(mode, 'GET', '/api/v3/account', { omitZeroBalances: true }, k);
    if (mode === 'live') {
      const may = await this.signed('live', 'GET', '/sapi/v1/account/apiRestrictions', {}, k);
      if (may.enableWithdrawals !== false) throw fail('This key can withdraw money. Make a new key on Binance with withdrawals off.');
      if (may.enableSpotAndMarginTrading !== true) throw fail('This key cannot trade. Turn on spot trading for it on Binance.');
    }
    const v = this.store.vault.read(); this.store.vault.write({ ...v, trade: { ...v.trade, [mode]: k } });
  }
  disconnect(mode) { const v = this.store.vault.read(), { [mode]: gone, ...trade } = v.trade || {}; this.store.vault.write({ ...v, trade }); if (this.state.mode === mode) this.setMode('paper'); }
  setMode(mode) { if (!MODES.includes(mode)) throw fail('Unknown account.'); if (mode !== 'paper') this.keys(mode); this.ready.clear(); this.edit(s => { if (s.mode !== mode) { s.mode = mode; s.signals = []; s.strategies.forEach(x => { x.on = false; }); } }); }
  setLimits({ order, day }) { const o = amount(order), d = amount(day); if (!o || !d || o > d) throw fail('Give both limits. The daily limit must be at least the limit per order.'); this.edit(s => { s.limits = { order: o, day: d }; }); }
  reset() { this.edit(s => { s.paper = FRESH().paper; s.orders = s.orders.filter(o => o.mode !== 'paper'); s.strategies.forEach(x => { if (x.pos) delete x.pos.paper; if (s.mode === 'paper') x.on = false; }); }); }

  async balances(mode) {
    if (mode === 'paper') { const { usdt, coins } = this.state.paper; return { USDT: { free: usdt, all: usdt }, ...Object.fromEntries(Object.entries(coins).map(([k, q]) => [k, { free: q, all: q }])) }; }
    return Object.fromEntries((await this.signed(mode, 'GET', '/api/v3/account', { omitZeroBalances: true })).balances.map(b => [b.asset, { free: +b.free, all: +b.free + +b.locked }]));
  }
  async account() {
    const { mode } = this.state, [b, p] = await Promise.all([this.balances(mode), this.prices()]), usdt = b.USDT?.all || 0;
    const coins = Object.entries(b).filter(([k, v]) => k !== 'USDT' && v.all > 0).map(([asset, v]) => ({ asset, qty: v.all, price: p.get(asset + 'USDT') || 0, value: v.all * (p.get(asset + 'USDT') || 0) })).sort((a, b) => b.value - a.value);
    return { mode, usdt, free: b.USDT?.free || 0, coins: coins.slice(0, 50), total: usdt + coins.reduce((s, c) => s + c.value, 0) };
  }

  /* ---------- orders: first prepare, then the user says yes, then it is sent ---------- */
  spentToday(s = this.state) { const from = new Date().setHours(0, 0, 0, 0); return s.orders.filter(o => o.mode === s.mode && o.side === 'buy' && o.state !== 'refused' && o.at >= from).reduce((n, o) => n + o.usdt, 0); }
  allow(side, usdt) {
    const s = this.state; if (s.mode === 'paper' || side !== 'buy') return;
    if (usdt > s.limits.order) throw fail(`That is above your limit of ${s.limits.order} USDT per order. You can change it on the Trading page.`);
    if (this.spentToday(s) + usdt > s.limits.day) throw fail(`That goes over your daily limit of ${s.limits.day} USDT.`);
  }
  async prepare(v, by = 'you', strategy) {
    const { mode } = this.state, side = String(v.side ?? '').toLowerCase(), symbol = pairOf(v.symbol); if (!['buy', 'sell'].includes(side)) throw fail('Say buy or sell.');
    const [r, price, b] = await Promise.all([this.rules(symbol, mode), this.price(symbol, mode), this.balances(mode)]); let usdt = amount(v.usdt), qty = amount(v.quantity);
    if (side === 'buy') {
      if (!usdt && qty) usdt = qty * price; usdt = Math.floor(usdt * 100 + 1e-6) / 100; if (!usdt) throw fail('Say how many USDT to spend.');
      if (usdt < r.least) throw fail(`The smallest order for this pair is ${r.least} USDT.`); if (usdt > (b.USDT?.free || 0)) throw fail(`You have ${money(b.USDT?.free || 0)} USDT free.`);
      this.allow(side, usdt); qty = usdt / price;
    } else {
      const have = b[r.base]?.free || 0; if (!have) throw fail(`You have no ${r.base} to sell.`);
      if (v.all === true || v.all === 'true') qty = have; else if (!qty && usdt) qty = usdt / price; if (!qty) throw fail('Say how much to sell, or sell all.');
      if (qty > have * 1.000001) throw fail(`You have ${have} ${r.base}.`); qty = floorTo(Math.min(qty, have), r.step); usdt = qty * price;
      if (qty < r.min || usdt < r.least) throw fail(`That is too small to sell. The smallest order is ${r.least} USDT.`);
    }
    if (qty > r.max) throw fail('That is too large for one order.');
    const p = { id: randomUUID(), mode, side, symbol, base: r.base, qty, usdt, price, fee: usdt * FEE, by, strategy, at: Date.now() };
    for (const [id, x] of this.ready) if (Date.now() - x.at > KEEP) this.ready.delete(id); this.ready.set(p.id, p); return p;
  }
  // One at a time, so two orders can never slip past the daily limit together.
  execute(id) { const run = this.queue.then(() => this.place(id)); this.queue = run.catch(() => {}); return run; }
  async place(id) {
    const p = this.ready.get(id); this.ready.delete(id); if (!p || Date.now() - p.at > KEEP) throw fail('This order is too old. Ask for a new one.'); if (p.mode !== this.state.mode) throw fail('You switched accounts. Ask for a new order.');
    const price = await this.price(p.symbol, p.mode); if (Math.abs(price / p.price - 1) > DRIFT) throw fail(`The price moved from ${money(p.price)} to ${money(price)}, so nothing was sent.`);
    this.allow(p.side, p.usdt); const o = { id, at: Date.now(), mode: p.mode, side: p.side, symbol: p.symbol, base: p.base, qty: p.qty, usdt: p.usdt, price, by: p.by, state: 'sent' }; let got;
    if (p.mode === 'paper') {
      const fill = price * (p.side === 'buy' ? 1 + SLIP : 1 - SLIP);
      this.edit(s => {
        const w = s.paper, have = w.coins[p.base] || 0;
        if (p.side === 'buy') { if (p.usdt > w.usdt) throw fail('Not enough practice money.'); got = p.usdt * (1 - FEE) / fill; w.usdt -= p.usdt; w.coins[p.base] = have + got; Object.assign(o, { qty: got }); }
        else { if (p.qty > have + 1e-12) throw fail(`You have ${have} ${p.base}.`); got = p.qty; w.usdt += p.qty * fill * (1 - FEE); const left = have - p.qty; if (left * price < .01) delete w.coins[p.base]; else w.coins[p.base] = left; o.usdt = p.qty * fill * (1 - FEE); }
        Object.assign(o, { price: fill, state: 'filled' }); s.orders = [o, ...s.orders].slice(0, 500);
      });
    } else {
      this.edit(s => { s.orders = [o, ...s.orders].slice(0, 500); });   // Written down before it is sent, so it is never lost.
      const mark = v => { Object.assign(o, v); this.edit(s => { Object.assign(s.orders.find(x => x.id === id) || {}, v); }); }, code = 'wa' + id.replace(/-/g, '').slice(0, 30); let r;
      try { r = await this.signed(p.mode, 'POST', '/api/v3/order', { symbol: p.symbol, side: p.side.toUpperCase(), type: 'MARKET', ...(p.side === 'buy' ? { quoteOrderQty: p.usdt.toFixed(2) } : { quantity: p.qty }), newClientOrderId: code, newOrderRespType: 'FULL' }); }
      catch (e) {
        if (!e.unsure) { mark({ state: 'refused' }); throw e; }
        for (let i = 0; i < 3 && !r; i++) { await new Promise(ok => setTimeout(ok, 800)); r = await this.signed(p.mode, 'GET', '/api/v3/order', { symbol: p.symbol, origClientOrderId: code }).catch(() => null); }   // Never send it twice. Ask what happened instead.
        if (!r) { mark({ state: 'unknown' }); throw fail('Binance did not confirm this order. Check it on Binance before you try again.'); }
      }
      const done = +r.executedQty || 0, paid = +r.cummulativeQuoteQty || 0; if (!done) { mark({ state: r.status === 'NEW' ? 'unknown' : 'refused' }); throw fail('Binance did not fill this order. Check it on Binance.'); }
      got = done - (r.fills || []).filter(f => p.side === 'buy' && f.commissionAsset === p.base).reduce((n, f) => n + +f.commission, 0); mark({ qty: done, usdt: paid, price: paid / done, state: 'filled' });
    }
    if (p.strategy) this.edit(s => { const x = s.strategies.find(y => y.id === p.strategy); if (!x) return; x.pos ??= {}; if (p.side === 'buy') x.pos[p.mode] = { qty: got, entry: o.price }; else delete x.pos[p.mode]; s.signals = s.signals.filter(y => y.strategy !== p.strategy); });
    return o;
  }

  /* ---------- strategies ---------- */
  saveStrategy(v) {
    const rules = cleanRules(v), symbol = pairOf(v.symbol), spend = amount(v.spend) || 50, name = String(v.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || `${symbol.slice(0, -4)} ${rules.kind}`;
    // A changed strategy is switched off, so the new rules never start by themselves. What it holds stays known, unless the coin changed.
    if (v.id) return this.edit(s => { const x = s.strategies.find(y => y.id === v.id); if (!x) throw fail('That strategy is gone.'); if (x.symbol !== symbol && Object.keys(x.pos || {}).length) throw fail('This strategy still holds a coin. Sell it first, or save this as a new strategy.'); delete x.script; Object.assign(x, { name, symbol, ...rules, spend, on: false, error: '' }); s.signals = s.signals.filter(y => y.strategy !== x.id); return x; });
    return this.edit(s => { if (s.strategies.length >= 20) throw fail('Up to 20 strategies. Delete one first.'); const x = { id: randomUUID(), name, symbol, ...rules, spend, on: false, at: Date.now() }; s.strategies.unshift(x); return x; });
  }
  async toggle(id, on) {
    const x = this.state.strategies.find(y => y.id === id); if (!x) throw fail('That strategy is gone.'); if (on) this.allow('buy', x.spend);
    const seen = on ? (await this.candles(x.symbol, x.interval, warmup(x) + 60)).at(-1)?.t : 0;
    this.edit(s => { const y = s.strategies.find(z => z.id === id); if (y) { y.on = !!on; y.error = ''; if (on) y.seen = seen; else s.signals = s.signals.filter(z => z.strategy !== id); } });
  }
  drop(id) { this.edit(s => { s.strategies = s.strategies.filter(x => x.id !== id); s.signals = s.signals.filter(x => x.strategy !== id); }); }
  // Runs every minute. Practice orders go through by themselves. Real ones only become a suggestion that waits for a click.
  async tick() {
    if (this.busy) return; this.busy = true;
    try {
      if (this.state.signals.some(x => Date.now() - x.at > SIGNAL_LIFE)) this.edit(s => { s.signals = s.signals.filter(x => Date.now() - x.at <= SIGNAL_LIFE); });
      for (const { id } of this.state.strategies.filter(x => x.on)) { let error = ''; try { await this.step(id); } catch (e) { error = e.message; } this.edit(s => { const x = s.strategies.find(y => y.id === id); if (x) x.error = error; }); }
    } finally { this.busy = false; }
  }
  async step(id) {
    const find = s => s.strategies.find(y => y.id === id), { mode, ...rest } = this.state, x = find(rest); if (!x?.on) return;
    const c = await this.candles(x.symbol, x.interval, warmup(x) + 60), price = await this.price(x.symbol, mode), sig = signals(c, x), pos = x.pos?.[mode], news = c.findIndex(k => k.t > (x.seen || 0)); let side = '', why = '';
    if (pos) {
      if (pos.exit || (news >= 0 && sig.slice(news).includes('sell'))) { side = 'sell'; why = 'rules'; }
      if (x.stop && price <= pos.entry * (1 - x.stop / 100)) { side = 'sell'; why = 'stop'; } else if (x.take && price >= pos.entry * (1 + x.take / 100)) { side = 'sell'; why = 'take'; }
    } else if (news >= 0 && sig.at(-1) === 'buy') { side = 'buy'; why = 'rules'; }
    // An exit is remembered until it is done. A missed entry is simply skipped.
    this.edit(s => { const y = find(s); if (!y) return; y.seen = c.at(-1)?.t || y.seen; if (side === 'sell' && y.pos?.[mode]) y.pos[mode].exit = true; });
    if (!side) return;
    if (pos) { const { base } = await this.rules(x.symbol, mode), have = (await this.balances(mode))[base]?.free || 0; if (have * price < 1) { this.edit(s => { const y = find(s); if (y?.pos) delete y.pos[mode]; }); return; } pos.qty = Math.min(pos.qty, have); }   // Sold by hand in the meantime.
    if (mode === 'paper') { if (!find(this.state)?.on || this.state.mode !== mode) return; const p = await this.prepare(this.orderOf(x, side, pos), x.name, id); await this.execute(p.id); }
    else this.edit(s => { if (s.mode === mode && find(s)?.on && !s.signals.some(y => y.strategy === id)) s.signals.unshift({ id: randomUUID(), strategy: id, name: x.name, symbol: x.symbol, side, why, price, at: Date.now() }); });
  }
  orderOf(x, side, pos) { return side === 'buy' ? { side, symbol: x.symbol, usdt: x.spend } : { side, symbol: x.symbol, quantity: pos.qty }; }
  async review(id) { const s = this.state, g = s.signals.find(y => y.id === id), x = s.strategies.find(y => y.id === g?.strategy); if (!g || !x || Date.now() - g.at > SIGNAL_LIFE) throw fail('This suggestion is no longer valid.'); const o = this.orderOf(x, g.side, x.pos?.[s.mode]); if (g.side === 'sell') { const { base } = await this.rules(x.symbol, s.mode); o.quantity = Math.min(o.quantity, (await this.balances(s.mode))[base]?.free || 0); } return this.prepare(o, x.name, x.id); }
  skip(id) { this.edit(s => { const g = s.signals.find(x => x.id === id), x = s.strategies.find(y => y.id === g?.strategy); if (x?.pos?.[s.mode]) delete x.pos[s.mode].exit; s.signals = s.signals.filter(y => y.id !== id); }); }

  async view() {
    const s = this.state, { vault } = this.store, trade = vault.on && vault.key ? vault.read().trade || {} : {}; let account = null, error = ''; try { account = await this.account(); } catch (e) { error = e.message; }
    return { mode: s.mode, limits: s.limits, spent: this.spentToday(s), account, error, strategies: s.strategies.map(x => ({ ...x, says: KINDS[x.kind].text(x), pos: x.pos?.[s.mode] || null })), signals: s.signals, orders: s.orders.filter(o => o.mode === s.mode).slice(0, 50), connected: { testnet: !!trade.testnet, live: !!trade.live }, passcode: vault.on };
  }
}

/* ---------- what the agent reads ---------- */
export const ruleArgs = a => ({ ...a, id: undefined, kind: a.script ? 'script' : a.kind, a: a.fast ?? a.buy_below ?? a.breakout_candles, b: a.slow ?? a.sell_above ?? a.exit_candles, stop: a.stop_loss, take: a.take_profit, spend: a.spend_usdt });
export const testText = r => `${r.kind} on ${r.symbol}, ${r.interval} candles, ${day(r.from)} to ${day(r.to)}. ${r.says}${r.stop ? ` Stop loss ${r.stop}%.` : ''}${r.take ? ` Take profit ${r.take}%.` : ''}\nResult ${pct(r.result)}. Just holding: ${pct(r.hold)}. Worst drop ${pct(-r.dip)} (holding ${pct(-r.holdDip)}). ${r.trades} finished trades, ${r.wins} won.${r.open ? ' One more was still open at the end.' : ''}${r.buys ? '' : ' It never bought, so the buy rule is probably too strict.'} Last part only (from ${day(r.lateFrom)}): ${pct(r.late)}, holding ${pct(r.holdLate)}. Fees are included.`;
