// The user's own trading script, and the files the agent makes.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openScript } from '../src/script.mjs';
import { backtest, cleanRules, signals } from '../src/strategy.mjs';
import { design, docx, formula, pptx, rows, slides, xlsx } from '../src/make.mjs';
import { homeDir } from '../src/store.mjs';
import { ownMethod } from '../src/tools.mjs';
import { docxText, pptxText, readText, writeText, xlsxText } from '../src/files.mjs';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wa-make-'))); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
let r = 7; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647; let p = 100;
const C = Array.from({ length: 900 }, (_, i) => { const o = p; p *= 1 + (rnd() - .49) * .05; return { t: i * 864e5, o, h: Math.max(o, p) * 1.01, l: Math.min(o, p) * .99, c: p, v: 1 + rnd() }; });
const say = (s, c = C) => openScript(s).run(c).signals;
const PINE = `//@version=5
strategy("MACD and trend", overlay=true, default_qty_value=100)
fastLen = input.int(12, "Fast", minval=1)
src = input.source(close, "Source")
[macdLine, signalLine, _] = ta.macd(src, fastLen, 26, 9)
[st, dir] = ta.supertrend(3, 10)
var float peak = na
peak := math.max(nz(peak[1], high), high)
goLong = ta.crossover(macdLine, signalLine) and
     close > ta.ema(close, 50)
if goLong
    strategy.entry("Long", strategy.long)
else if ta.crossunder(macdLine, signalLine)
    strategy.close("Long")
plot(st, color = dir < 0 ? color.green : color.new(color.red, 20))`;

test('data from before the new name is still found', () => {
  const base = path.join(tmp, 'home'); fs.mkdirSync(base); assert.equal(path.basename(homeDir(base)), '.pigent'); fs.mkdirSync(path.join(base, '.weekend-agent')); assert.equal(path.basename(homeDir(base)), '.weekend-agent'); fs.mkdirSync(path.join(base, '.pigent')); assert.equal(path.basename(homeDir(base)), '.pigent');
});
test('the user\'s own method is recognised', () => {
  for (const t of ['My method: buy when RSI is under 35', 'Test this script on ETH', 'buy if it crosses the average', '我的方法：RSI 低于 35 时买入', '用这个脚本测试']) assert.ok(ownMethod(t), t); for (const t of ['Make a simple strategy for BTC and test it', 'Test the RSI strategy on ETH', '为 BTC 制定一个简单的策略并测试', 'What did my order cost?']) assert.ok(!ownMethod(t), t);
});
test('a script gives the same signals as the ready-made strategies', () => {
  assert.deepEqual(say('buy when crossover(sma(20), sma(50))\nsell when crossunder(sma(20), sma(50))'), signals(C, cleanRules({ kind: 'cross' })));
  assert.deepEqual(say('buy when rsi(14) < 30\nsell when rsi(14) > 70'), signals(C, cleanRules({ kind: 'rsi' })));
  assert.deepEqual(say('buy when close > highest(20)[1]\nsell when close < lowest(10)[1]').slice(20), signals(C, cleanRules({ kind: 'breakout' })).slice(20));
});
test('a Pine Script strategy runs and never looks ahead', () => {
  const all = say(PINE); assert.ok(all.includes('buy') && all.includes('sell')); assert.deepEqual(say(PINE, C.slice(0, 500)), all.slice(0, 500)); assert.deepEqual(openScript(PINE).notes, ['size']);
  const b = backtest(C, cleanRules({ kind: 'script', script: PINE })); assert.ok(b.trades > 3 && b.from >= 49 * 864e5);
});
test('closing a short never sells the coin, and an opposite order does', () => {
  const s = 'if close > open\n    strategy.entry("L", strategy.long)\nif close < open\n    strategy.close("S")\nif rsi(14) > 200\n    strategy.entry("S", strategy.short)', q = openScript(s); assert.ok(!q.run(C).signals.includes('sell')); assert.ok(q.notes.includes('short'));
  assert.ok(say('if close > open\n    strategy.entry("L", strategy.long)\nelse\n    strategy.entry("S", strategy.short)').includes('sell'));
});
test('a script cannot reach anything but prices, and mistakes name the line', () => {
  for (const [s, e] of [['x = 1\nbuy when foo > 1', /Line 2: "foo"/], ['buy when close[-1] > close', /future/], ['buy when request.security("a", "D", close) > 1', /not supported/], ['buy when constructor > 1', /not known/], ['buy when __proto__(1)', /not supported/], ['buy when process.exit(1)', /not supported/], ['for i = 0 to 3\n    x = i', /"for"/], ['def f(x):\n  return x', /Python/], ['void OnTick() {}', /MetaTrader/], ['plot(close)', /Nothing in this script buys/], ['x = ' + '('.repeat(9000), /./], ['buy when sma(99999) > 1', /1 to 400/], ['if close > open\n    x = sma(close, 3)\n    strategy.entry("L", strategy.long)', /Move sma above/], ['', /Paste/], ['a = 1\na = 2\nbuy when a > 1', /already exists/], ['strategy.exit("x", stop=3)', /stop loss/], ['strategy.entry("L", strategy.long, stop=close)', /current price/]]) assert.throws(() => openScript(s).run(C), e, s.slice(0, 40));
  assert.throws(() => cleanRules({ kind: 'script', script: 'buy when close > open' }), /never sells/); assert.ok(cleanRules({ kind: 'script', script: 'buy when close > open', stop: 5 }));
});
test('Word, Excel and PowerPoint files can be read back', () => {
  const d = docxText(docx('# Report\nSales & **profit** < 5\n1. One\n- Two\n\n| A | B |\n|---|---|\n| x | 帽子 |')); for (const w of ['Report', 'Sales & profit < 5', 'One', 'Two', '帽子']) assert.ok(d.includes(w), w); assert.ok(!d.includes('**'));
  assert.match(xlsxText(xlsx('Item,Qty\n"Bag, large","1,200"\nCode,007')), /Bag, large\t1200\nCode\t007/); assert.match(xlsxText(xlsx('A,B\n1,2\nTotal,=SUM(B2:B2)')), /Total\t=SUM\(B2:B2\)/); assert.deepEqual(rows('a;b\n1,5;2'), [['a', 'b'], ['1,5', '2']]); assert.deepEqual(rows('a,b\n=SUM(A1,B1),2')[1], ['=SUM(A1,B1)', '2']);
  assert.match(pptxText(pptx('# One\nHello\n# Two\n- a\n- b')), /# Slide 1\nOne\nHello\n\n# Slide 2\nTwo\na\nb/); assert.equal(slides('# Long\n' + '- x\n'.repeat(11)).length, 2); assert.throws(() => pptx('')); assert.throws(() => xlsx(''));
});
test('a spreadsheet can only hold plain sums', () => {
  for (const f of ['=B2*C2', '=SUM(A1:A3)', '=IF(A1>2,"yes","no")']) assert.ok(formula(f), f); for (const f of ['=WEBSERVICE("http://x")', '=HYPERLINK("x")', "=cmd|'/c calc'!A0", '=Sheet2!A1', '=[x]A1', '=CALL("a")']) assert.equal(formula(f), '', f);
});
test('files are written by their ending, and a mistake keeps the old one', () => {
  const back = path.join(tmp, 'b'), dir = path.join(tmp, 'f'); fs.mkdirSync(dir); writeText(dir, 'a.xlsx', 'A,B\n1,2', back); assert.match(readText(dir, 'a.xlsx'), /1\t2/); assert.throws(() => writeText(dir, 'a.xlsx', '', back)); assert.match(readText(dir, 'a.xlsx'), /1\t2/); assert.throws(() => writeText(dir, 'a.exe', 'x', back));
});
test('a graphic is safe and fits', () => {
  const s = design({ title: '<script>alert(1)</script> & "hi"', size: 'story', colors: 'nope' }); assert.ok(!s.includes('<script')); assert.match(s, /width="1080" height="1920"/); assert.throws(() => design({}));
  const long = design({ title: 'word '.repeat(28), text: 'more '.repeat(50), size: 'wide' }); for (const m of long.matchAll(/<text x="\d+" y="(\d+)"/g)) assert.ok(+m[1] < 900, m[1]);
});
