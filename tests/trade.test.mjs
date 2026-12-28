// Trading and the passcode, against a pretend exchange. No real account and no internet.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { Trade, floorTo, pairOf } from '../src/trade.mjs';
import { backtest, cleanRules, rsi, signals, sma } from '../src/strategy.mjs';
import { createServer } from '../src/server.mjs';
import { wantsMemory, wantsOrder } from '../src/agent.mjs';
import { terms } from '../src/files.mjs';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wa-trade-'))), KEY = 'K'.repeat(20), SECRET = 'S'.repeat(20), DAY = 86_400_000;
let ex, hosts, price = 100, orders = [], how = 'ok', may, bars = null, app, base, n = 0;
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const flat = (count, v = 100) => Array.from({ length: count }, () => v), today = () => Math.floor(Date.now() / DAY) * DAY;
const kline = (list) => list.map((c, i) => { const t = today() - (list.length - i) * DAY; return [t, String(c), String(c * 1.01), String(c * .99), String(c), '1', t + DAY - 1]; });
before(async () => {
  ex = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), q = u.searchParams, json = (o, s = 200) => { res.writeHead(s); res.end(JSON.stringify(o)); };
    if (q.has('signature')) { const raw = u.search.slice(1).split('&signature=')[0]; if (req.headers['x-mbx-apikey'] !== KEY || q.get('signature') !== createHmac('sha256', SECRET).update(raw).digest('hex') || Math.abs(+q.get('timestamp') - Date.now()) > 5000) return json({ code: -1022, msg: 'Signature for this request is not valid.' }, 400); }
    const at = `${req.method} ${u.pathname}`;
    if (at === 'GET /api/v3/time') return json({ serverTime: Date.now() });
    if (at === 'GET /api/v3/ticker/price') return q.get('symbol') === 'NOPEUSDT' ? json({ code: -1121 }, 400) : json(q.get('symbol') ? { symbol: 'BTCUSDT', price: String(price) } : [{ symbol: 'BTCUSDT', price: String(price) }]);
    if (at === 'GET /api/v3/ticker/24hr') return json({ lastPrice: String(price), priceChangePercent: '1.5' });
    if (at === 'GET /api/v3/exchangeInfo') return json({ symbols: [{ status: 'TRADING', baseAsset: 'BTC', filters: [{ filterType: 'LOT_SIZE', minQty: '0.00100000', maxQty: '900.0', stepSize: '0.00100000' }, { filterType: 'NOTIONAL', minNotional: '5.0' }] }] });
    if (at === 'GET /api/v3/klines') { const end = +(q.get('endTime') || Infinity); return json(kline(bars || flat(400)).filter(k => k[0] <= end).slice(-+q.get('limit'))); }
    if (at === 'GET /api/v3/account') return json({ balances: [{ asset: 'USDT', free: '1000', locked: '0' }, { asset: 'BTC', free: '2', locked: '0' }] });
    if (at === 'GET /sapi/v1/account/apiRestrictions') return json(may);
    if (at === 'POST /api/v3/order') {
      const o = Object.fromEntries(q), qty = o.side === 'BUY' ? +o.quoteOrderQty / price : +o.quantity;
      if (how === 'no') return json({ code: -2010, msg: 'Account has insufficient balance.' }, 400);
      orders.push({ ...o, done: { status: 'FILLED', executedQty: String(qty), cummulativeQuoteQty: String(qty * price), fills: [{ commission: String(qty * .001), commissionAsset: 'BTC' }] } });
      if (how === 'cut' || how === 'lost') return json({}, 503); return json(orders.at(-1).done);
    }
    if (at === 'GET /api/v3/order') { const o = orders.find(x => x.newClientOrderId === q.get('origClientOrderId')); return how === 'cut' && o ? json({ ...o.done, fills: undefined }) : json({ code: -2013, msg: 'Order does not exist.' }, 400); }
    json({}, 404);
  });
  const at = `http://127.0.0.1:${await listen(ex)}`; hosts = { data: at, testnet: at, live: at };
  const store = new Store(path.join(tmp, 'app')); app = createServer({ store, trade: new Trade(store, { hosts, every: 0 }) }); base = `http://127.0.0.1:${await listen(app)}/api/`;
});
after(() => { for (const s of [app, ex]) { s.closeAllConnections(); s.close(); } fs.rmSync(tmp, { recursive: true, force: true }); });
const make = async mode => { const store = new Store(path.join(tmp, 'h' + n++)), t = new Trade(store, { hosts, every: 0 }); if (mode) { await store.vault.set('open sesame'); may = { enableWithdrawals: false, enableSpotAndMarginTrading: true }; await t.connect(mode, KEY, SECRET); t.setMode(mode); } price = 100; how = 'ok'; orders = []; bars = null; return t; };
const buy = async (t, usdt = 20) => t.execute((await t.prepare({ side: 'buy', symbol: 'btc', usdt })).id);

test('clear orders and Chinese words are understood', () => {
  const B = (o, k) => ({ side: o, symbol: 'ETH', ...k });
  for (const [t, o] of [['Buy 100 USDT of ETH', B('buy', { usdt: '100' })], ['buy $1,000 ETH', B('buy', { usdt: '1000' })], ['Please sell 0.5 ETH', B('sell', { quantity: '0.5' })], ['Sell all my ETH.', B('sell', { all: true })], ['买入 100 USDT 的 ETH', B('buy', { usdt: '100' })], ['用100美元买ETH', B('buy', { usdt: '100' })], ['卖出全部ETH', B('sell', { all: true })]]) assert.deepEqual(wantsOrder(t), o, t);
  for (const t of ['Should I buy 100 USDT of ETH?', 'Buy ETH', 'I want to buy 100 apples', 'Do not buy 100 USDT of ETH', 'If it drops, buy 100 USDT of ETH', '不要买入 100 USDT 的 ETH', 'buy 100 USDT']) assert.equal(wantsOrder(t), null, t);
  assert.equal(wantsMemory('请记住我喜欢简短的回答。'), '我喜欢简短的回答'); assert.equal(wantsMemory('记住了吗？'), ''); assert.deepEqual(terms('黑色卫衣 L 210元'), ['黑色', '色卫', '卫衣', '210', '元']);
});
test('averages, RSI and step sizes are right', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]); assert.equal(rsi(Array.from({ length: 20 }, (_, i) => i)).at(-1), 100); assert.equal(rsi(flat(20)).at(-1), 50);
  assert.equal(floorTo(1.23456, '0.00100000'), 1.234); assert.equal(floorTo(.3, '0.1'), .3); assert.equal(floorTo(17.9, '1.00000000'), 17);
  for (const s of ['btc', 'BTC/USDT', 'BTC-USD', 'Bitcoin', '比特币', '$btc']) assert.equal(pairOf(s), 'BTCUSDT'); for (const s of ['', 'USDT', '!!']) assert.throws(() => pairOf(s));
  assert.throws(() => cleanRules({ kind: 'cross', a: 50, b: 20 }));
});
test('the test on past prices never looks ahead', () => {
  const c = Array.from({ length: 300 }, (_, i) => { const v = 100 + 30 * Math.sin(i / 15) + i / 10; return { t: i * DAY, o: v, h: v * 1.005, l: v * .995, c: v + 1 }; });
  for (const kind of ['cross', 'rsi', 'breakout']) { const s = cleanRules({ kind }), full = signals(c, s); assert.ok(full.includes('buy') && full.includes('sell'), kind); assert.deepEqual(signals(c.slice(0, 200), s), full.slice(0, 200), kind); }
  // A buy is made at the next opening price, plus fees, so a one-candle jump on the signal day cannot be earned.
  const jump = Array.from({ length: 80 }, (_, i) => { const v = i < 60 ? 100 : 200; return { t: i * DAY, o: v, h: v, l: v, c: v }; }), r = backtest(jump, cleanRules({ kind: 'breakout' })); assert.ok(r.result < 0 && r.result > -.01, r.result); assert.ok(r.hold > .9);
  const crash = jump.map((x, i) => i < 65 ? x : { ...x, o: 100, h: 100, l: 100, c: 100 }), b = backtest(crash, cleanRules({ kind: 'breakout', stop: 10 })); assert.ok(b.result < -.49, 'a gap below the stop is filled at the gap, not at the stop');
});
test('practice money: buy, sell, fees and mistakes', async () => {
  const t = await make(); await buy(t, 1000); let a = await t.account(); assert.equal(a.usdt, 9000); assert.ok(a.total < 10000 && a.total > 9995);
  await assert.rejects(t.prepare({ side: 'buy', symbol: 'btc', usdt: 9001 }), /You have/); await assert.rejects(t.prepare({ side: 'buy', symbol: 'btc', usdt: 1 }), /smallest/); await assert.rejects(t.prepare({ side: 'buy', symbol: 'btc', usdt: -5 }), /how many/); await assert.rejects(t.prepare({ side: 'sell', symbol: 'btc', quantity: 50 }), /You have/); await assert.rejects(t.prepare({ side: 'buy', symbol: 'nope', usdt: 10 }), /no such pair/);
  const p = await t.prepare({ side: 'sell', symbol: 'btc', all: true }); await t.execute(p.id); await assert.rejects(t.execute(p.id), /too old/); a = await t.account(); assert.ok(a.total < 9999 && a.total > 9990); assert.equal(orders.length, 0);
});
test('an order is dropped when the price moves or time runs out', async () => {
  const t = await make(); let p = await t.prepare({ side: 'buy', symbol: 'btc', usdt: 50 }); price = 102; await assert.rejects(t.execute(p.id), /price moved/); assert.equal(t.state.orders.length, 0);
  p = await t.prepare({ side: 'buy', symbol: 'btc', usdt: 50 }); p.at -= 121_000; await assert.rejects(t.execute(p.id), /too old/);
});
test('real orders are signed, limited and written down', async () => {
  const t = await make('live'), o = await buy(t, 40); assert.equal(o.state, 'filled'); assert.equal(orders[0].type, 'MARKET'); assert.equal(orders[0].quoteOrderQty, '40.00'); assert.ok(orders[0].newClientOrderId.length <= 36);
  await assert.rejects(t.prepare({ side: 'buy', symbol: 'btc', usdt: 51 }), /limit of 50/); const all = await Promise.allSettled(Array.from({ length: 6 }, () => buy(t, 50))); assert.equal(all.filter(r => r.status === 'fulfilled').length, 3); assert.ok(t.spentToday() <= 200);
  const s = await t.prepare({ side: 'sell', symbol: 'btc', quantity: 1.23456 }); await t.execute(s.id); assert.equal(orders.at(-1).quantity, '1.234');
});
test('an order without an answer is looked up, never sent twice', async () => {
  const t = await make('live'); how = 'cut'; assert.equal((await buy(t)).state, 'filled'); assert.equal(orders.length, 1);
  how = 'lost'; await assert.rejects(buy(t), /did not confirm/); assert.equal(orders.length, 2); assert.equal(t.state.orders[0].state, 'unknown'); assert.equal(t.spentToday(), 40);
  how = 'no'; await assert.rejects(buy(t), /insufficient/); assert.equal(t.state.orders[0].state, 'refused'); assert.equal(t.spentToday(), 40);
});
test('keys need a passcode, may not withdraw, and are encrypted', async () => {
  const t = await make(); await assert.rejects(t.connect('live', KEY, SECRET), /passcode/); assert.throws(() => t.setMode('live')); await t.store.vault.set('open sesame');
  may = { enableWithdrawals: true, enableSpotAndMarginTrading: true }; await assert.rejects(t.connect('live', KEY, SECRET), /withdraw/); may = {}; await assert.rejects(t.connect('live', KEY, SECRET), /withdraw/); await assert.rejects(t.connect('live', KEY, 'X'.repeat(20)), /not valid/);
  may = { enableWithdrawals: false, enableSpotAndMarginTrading: true }; await t.connect('live', KEY, SECRET); for (const f of fs.readdirSync(t.store.dir)) if (fs.statSync(path.join(t.store.dir, f)).isFile()) assert.ok(!fs.readFileSync(path.join(t.store.dir, f), 'utf8').includes(SECRET), f);
  t.store.vault.lock(); assert.throws(() => t.keys('live'), /Unlock/);
});
test('a strategy trades by itself with practice money and only suggests with real money', async () => {
  for (const mode of ['', 'live']) {
    const t = await make(mode), s = t.saveStrategy({ kind: 'breakout', symbol: 'btc', spend: 30, stop: 10 }), get = () => t.state.strategies[0]; bars = flat(400); await t.toggle(s.id, true); await t.tick(); assert.ok(!get().pos?.[mode || 'paper']);
    t.cache.clear(); bars = [...flat(399), 120]; price = 120; t.edit(x => { x.strategies[0].seen -= DAY; }); await t.tick(); assert.equal(get().error, '');
    if (!mode) { assert.ok(get().pos.paper.qty > 0); price = 90; await t.tick(); assert.ok(!get().pos.paper); assert.deepEqual(t.state.orders.map(o => o.side), ['sell', 'buy']); continue; }
    assert.equal(orders.length, 0); assert.equal(t.state.signals.length, 1); await t.tick(); assert.equal(t.state.signals.length, 1); await t.execute((await t.review(t.state.signals[0].id)).id); assert.equal(orders.length, 1); assert.equal(t.state.signals.length, 0); assert.ok(get().pos.live.qty < .25);
    price = 90; await t.tick(); assert.equal(t.state.signals[0].why, 'stop'); assert.equal(orders.length, 1); t.setMode('paper'); assert.equal(get().on, false); assert.equal(t.state.signals.length, 0);
  }
});
test('a locked app answers nothing, and guessing is slowed down', async () => {
  let jar = ''; const call = async (p, body, cookie = jar) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-pigent': '1', cookie }, ...(body && { body: JSON.stringify(body) }) }), c = r.headers.get('set-cookie'); if (c) { assert.match(c, /HttpOnly; SameSite=Strict/); jar = c.split(';')[0]; } return { status: r.status, ...(await r.json()) }; };
  await call('settings', { apiUrl: 'https://api.example.com/v1', key: 'plain-model-key' }); assert.equal((await call('lock', { action: 'set', pass: '123' })).status, 400); assert.equal((await call('lock', { action: 'set', pass: 'my passcode' })).status, 200); const good = jar;
  const dir = path.join(tmp, 'app'); assert.ok(!fs.existsSync(path.join(dir, 'keys.json'))); assert.ok(!fs.readFileSync(path.join(dir, 'vault.json'), 'utf8').includes('plain-model-key'));
  assert.equal((await call('state')).status, 200); for (const p of ['state', 'trade', 'stats', 'backup', 'chats']) assert.equal((await call(p, null, 'x=1')).status, 401, p); assert.equal((await call('trade', { action: 'reset' }, 'x=1')).code, 'locked'); assert.equal((await call('lock', { action: 'set', pass: 'other pass' }, 'x=1')).status, 401); assert.equal((await call('trade', { action: 'constructor' })).status, 400);
  assert.equal((await call('lock', { action: 'lock' })).status, 200); assert.equal((await call('state', null, good)).status, 401); assert.equal((await call('lock')).open, false);
  const tries = await Promise.all(Array.from({ length: 8 }, () => call('lock', { action: 'unlock', pass: 'wrong one' }))); assert.equal(tries.filter(r => r.status === 403).length, 5); assert.equal(tries.filter(r => r.status === 429).length, 3);
  app.closeAllConnections(); await new Promise(r => setTimeout(r, 5200)); assert.equal((await call('lock', { action: 'unlock', pass: 'my passcode' })).status, 200); assert.equal((await call('lock', { action: 'remove', pass: 'my passcode' })).status, 200); assert.equal((await call('state')).passcode, false); assert.match(fs.readFileSync(path.join(dir, 'keys.json'), 'utf8'), /plain-model-key/);
});
