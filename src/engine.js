/* Pigent Engine 1.2
   Text classifier: learns from labelled examples, then guesses the label of new text.
   Method: words, word pairs and letter chunks -> TF-IDF -> softmax regression (AdaGrad).
   No libraries, no network. Runs in the browser and in Node. */
globalThis.Pigent = (() => {
  'use strict';
  const FORMAT = 'weekend-text-1';

  /* ---------- 1. text to words ---------- */
  // Chinese and Japanese are written without spaces, so each character counts as a word. Pairs of neighbours then form the real words.
  const HAN = '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]', LETTER = `(?:(?!${HAN})[\\p{L}\\p{M}])`, isHan = new RegExp(`^${HAN}$`, 'u');
  const WORD = new RegExp(`https?:\\/\\/[^\\s，。！？]+|www\\.[^\\s，。！？]+|\\p{Sc}?\\d[\\d.,]*%?|${HAN}|${LETTER}+(?:['’]${LETTER}+)*|[!?！？]+`, 'gu');
  function normal(raw) {
    if (/^(https?:|www\.)/i.test(raw)) return '<link>';
    if (/^\p{Sc}/u.test(raw)) return '<money>';
    if (/^\d/.test(raw)) return '<number>';
    if (/^[!?！？]/.test(raw)) return /^[!！]/.test(raw) ? '!' : '?';
    return raw.normalize('NFKC').toLowerCase().replace(/’/g, "'");
  }
  const words = text => [...String(text).matchAll(WORD)].map(m => ({ raw: m[0], at: m.index, key: normal(m[0]) }));

  /* ---------- 2. words to features ---------- */
  // Map: feature name -> positions of its words (used again to explain a decision).
  function features(list) {
    const out = new Map();
    const add = (name, from) => { const f = out.get(name); if (f) f.push(from); else out.set(name, [from]); };
    list.forEach((w, i) => {
      add(w.key, [i]);
      if (i) add(list[i - 1].key + ' ' + w.key, [i - 1, i]);
      if (/^[\p{L}\p{M}']{4,}$/u.test(w.key)) {
        const s = [...('_' + w.key + '_')];
        for (let k = 0; k + 4 <= s.length; k++) add('~' + s.slice(k, k + 4).join(''), [i]);
      }
    });
    return out;
  }
  // For reading only: characters that form one word are shown together, with their pushes added up.
  const cutter = typeof Intl === 'object' && Intl.Segmenter ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
  function joinHan(text, parts) {
    if (!cutter || !parts.some(p => isHan.test(p.word))) return parts;
    const out = []; let end = -1;
    const starts = [...cutter.segment(String(text))].map(s => [s.index, s.index + s.segment.length]); let k = 0;
    for (const p of parts) {
      while (k < starts.length - 1 && starts[k][1] <= p.at) k++;
      const last = out.at(-1);
      if (last && isHan.test(p.word) && last.han && last.at + last.word.length === p.at && end > p.at) { last.word += p.word; last.push += p.push; }
      else out.push({ ...p, han: isHan.test(p.word) });
      end = starts[k]?.[1] ?? -1;
    }
    return out.map(({ han, ...p }) => p);
  }
  // Sparse vector of length 1. Features the model does not know are skipped.
  function vector(text, vocab, idf) {
    const list = words(text), idx = [], val = [], from = [];
    let known = 0, sum = 0;
    for (const [name, places] of features(list)) {
      const j = vocab.get(name); if (j === undefined) continue;
      if (name[0] !== '~' && !name.includes(' ')) known += places.length;
      const v = (1 + Math.log(places.length)) * idf[j];
      idx.push(j); val.push(v); from.push(places); sum += v * v;
    }
    const n = Math.sqrt(sum) || 1;
    for (let k = 0; k < val.length; k++) val[k] /= n;
    return { idx, val, from, list, known };
  }

  /* ---------- 3. helpers ---------- */
  function random(seed) { // mulberry32: the same seed always gives the same training result
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  function shuffle(list, rnd) { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list; }
  function softmax(z) { const m = Math.max(...z), e = z.map(v => Math.exp(v - m)), s = e.reduce((a, b) => a + b, 0); return e.map(v => v / s); }
  const same = t => words(t).map(w => w.key).join(' ');

  function clean(examples) {
    const seen = new Map();
    for (const e of examples) {
      const text = String(e?.text ?? '').trim(), label = String(e?.label ?? '').trim();
      if (!text || !label) continue;
      const k = same(text) || text, old = seen.get(k);
      // The same text counts once. The last label wins, so a correction replaces the old example.
      seen.set(k, { text, label, taught: !!(e.taught || old?.taught) });
    }
    return [...seen.values()];
  }
  // A fifth of each label is kept for the test. Corrections are always trained on.
  function split(examples, seed = 7, share = 0.2) {
    const rnd = random(seed), train = [], test = [], groups = new Map();
    for (const e of examples) { if (!groups.has(e.label)) groups.set(e.label, []); groups.get(e.label).push(e); }
    for (const g of groups.values()) {
      const free = shuffle(g.filter(e => !e.taught), rnd), n = free.length >= 5 ? Math.max(1, Math.round(free.length * share)) : 0;
      test.push(...free.slice(0, n)); train.push(...free.slice(n), ...g.filter(e => e.taught));
    }
    return { train, test };
  }

  /* ---------- 4. model ---------- */
  class Model {
    constructor({ labels, vocab, idf, weights, bias, meta = {} }) {
      Object.assign(this, { labels, vocab, idf, weights, bias, meta });
    }
    scores(v) {
      const C = this.labels.length, z = Array.from(this.bias);
      for (let k = 0; k < v.idx.length; k++) for (let c = 0; c < C; c++) z[c] += this.weights[v.idx[k] * C + c] * v.val[k];
      return z;
    }
    predict(text) {
      const v = vector(text, this.vocab, this.idf), p = softmax(this.scores(v));
      const best = p.indexOf(Math.max(...p));
      return { label: this.labels[best], confidence: p[best], known: v.known, words: v.list.length, all: this.labels.map((label, i) => ({ label, p: p[i] })).sort((a, b) => b.p - a.p) };
    }
    // How much each word pushes (+) or holds back (-) the chosen label.
    explain(text) {
      const v = vector(text, this.vocab, this.idf), C = this.labels.length, out = this.predict(text);
      const c = this.labels.indexOf(out.label), push = v.list.map(() => 0);
      for (let k = 0; k < v.idx.length; k++) {
        let others = 0; const row = v.idx[k] * C;
        for (let o = 0; o < C; o++) if (o !== c) others += this.weights[row + o];
        const total = (this.weights[row + c] - others / (C - 1)) * v.val[k];
        const n = v.from[k].reduce((a, f) => a + f.length, 0);
        for (const f of v.from[k]) for (const i of f) push[i] += total / n;
      }
      return { ...out, parts: joinHan(text, v.list.map((w, i) => ({ word: w.raw, at: w.at, push: push[i] }))) };
    }
    top(label, n = 8) {
      const c = this.labels.indexOf(label), C = this.labels.length, list = [], once = this.idf.reduce((a, b) => Math.max(a, b), 0);
      if (c < 0) return list;
      for (const [name, j] of this.vocab) {
        const pair = name.split(' '), han = pair.length === 2 && pair.every(p => isHan.test(p)); if (!han && (name[0] === '~' || name.includes(' ') || name.length < 3 || /^[!?<]/.test(name)) || this.idf[j] >= once - 1e-9) continue; // a word seen once is not a pattern yet
        let others = 0; for (let o = 0; o < C; o++) if (o !== c) others += this.weights[j * C + o];
        list.push([han ? pair.join('') : name, this.weights[j * C + c] - others / (C - 1)]);
      }
      return list.sort((a, b) => b[1] - a[1]).slice(0, n).filter(w => w[1] > 0).map(w => w[0]);
    }
    toJSON() {
      const r = v => +v.toFixed(5);
      return { format: FORMAT, labels: this.labels, vocab: [...this.vocab.keys()], idf: Array.from(this.idf, r), weights: Array.from(this.weights, r), bias: Array.from(this.bias, r), meta: this.meta };
    }
    static from(data) {
      const d = typeof data === 'string' ? JSON.parse(data) : data;
      if (d?.format !== FORMAT) throw new Error('This is not a Pigent Engine model.');
      const nums = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite), C = d.labels?.length, V = d.vocab?.length;
      if (!Array.isArray(d.labels) || C < 2 || new Set(d.labels).size !== C || !d.labels.every(l => typeof l === 'string') || !Array.isArray(d.vocab) || new Set(d.vocab).size !== V || !d.vocab.every(l => typeof l === 'string') || !nums(d.idf, V) || !nums(d.bias, C) || !nums(d.weights, V * C)) throw new Error('This model file is damaged.');
      return new Model({ labels: d.labels, vocab: new Map(d.vocab.map((v, i) => [v, i])), idf: Float64Array.from(d.idf), weights: Float64Array.from(d.weights), bias: Float64Array.from(d.bias), meta: d.meta ?? {} });
    }
  }

  // Mean loss (cross-entropy) and its gradient for a batch of vectors.
  function lossAndGrad(model, batch) {
    const C = model.labels.length, gw = new Map(), gb = new Float64Array(C); let loss = 0;
    for (const { v, y } of batch) {
      const p = softmax(model.scores(v)); loss -= Math.log(Math.max(p[y], 1e-12)) / batch.length;
      for (let c = 0; c < C; c++) {
        const d = (p[c] - (c === y ? 1 : 0)) / batch.length; gb[c] += d;
        for (let k = 0; k < v.idx.length; k++) { const j = v.idx[k] * C + c; gw.set(j, (gw.get(j) || 0) + d * v.val[k]); }
      }
    }
    return { loss, gw, gb };
  }
  function evaluate(model, examples) {
    const n = model.labels.length, matrix = model.labels.map(() => Array(n).fill(0)); let right = 0, loss = 0;
    const misses = [];
    for (const e of examples) {
      const y = model.labels.indexOf(e.label), out = model.predict(e.text); if (y < 0) { misses.push({ ...e, got: out.label }); continue; }
      matrix[y][model.labels.indexOf(out.label)]++; loss -= Math.log(Math.max(out.all.find(a => a.label === e.label).p, 1e-12));
      if (out.label === e.label) right++; else misses.push({ ...e, got: out.label });
    }
    const labels = model.labels.map((label, i) => {
      const hit = matrix[i][i], said = matrix.reduce((a, r) => a + r[i], 0), real = matrix[i].reduce((a, b) => a + b, 0);
      const precision = said ? hit / said : 0, recall = real ? hit / real : 0;
      return { label, precision, recall, f1: precision + recall ? 2 * precision * recall / (precision + recall) : 0, count: real };
    });
    return { total: examples.length, right, accuracy: examples.length ? right / examples.length : 0, loss: examples.length ? loss / examples.length : 0, labels, matrix, misses };
  }

  /* ---------- 5. training ---------- */
  function trainer(examples, options = {}, parts = null) {
    const o = { passes: 20, decay: 0.02, rate: 0.5, batch: 8, seed: 7, ...options };
    const data = clean(examples), { train, test } = parts || split(data, o.seed), labels = [...new Set(data.map(e => e.label))].sort();
    if (labels.length < 2) throw new Error('Give at least two different labels.');
    for (const l of labels) if (train.filter(e => e.label === l).length < 2) throw new Error(`Label "${l}" needs at least 2 examples.`);
    const df = new Map();
    for (const e of train) for (const name of features(words(e.text)).keys()) df.set(name, (df.get(name) || 0) + 1);
    const vocab = new Map([...df.keys()].map((v, i) => [v, i]));
    const idf = Float64Array.from([...df.values()], d => Math.log((1 + train.length) / (1 + d)) + 1);
    const C = labels.length, model = new Model({ labels, vocab, idf, weights: new Float64Array(vocab.size * C), bias: new Float64Array(C) });
    const set = train.flatMap(e => Array(e.taught ? 3 : 1).fill({ v: vector(e.text, vocab, idf), y: labels.indexOf(e.label) }));
    const hw = new Float64Array(vocab.size * C), hb = new Float64Array(C), rnd = random(o.seed), curve = [];
    const measure = () => curve.push({ train: evaluate(model, train).loss, test: test.length ? evaluate(model, test).loss : null });
    measure();
    return {
      model, train, test, curve, options: o, get done() { return curve.length > o.passes; },
      pass() {
        if (this.done) return curve.at(-1);
        shuffle(set, rnd);
        for (let i = 0; i < set.length; i += o.batch) {
          const { gw, gb } = lossAndGrad(model, set.slice(i, i + o.batch));
          for (const [j, g] of gw) { hw[j] += g * g; model.weights[j] -= o.rate * g / Math.sqrt(hw[j] + 1e-8); }
          for (let c = 0; c < C; c++) { hb[c] += gb[c] ** 2; model.bias[c] -= o.rate * 0.2 * gb[c] / Math.sqrt(hb[c] + 1e-8); }
        }
        if (o.decay) for (let j = 0; j < model.weights.length; j++) model.weights[j] *= 1 - o.decay;
        measure(); return curve.at(-1);
      },
      finish() {
        while (!this.done) this.pass();
        const score = evaluate(model, test);
        model.meta = { examples: data.length, trainedOn: train.length, heldOut: test.length, right: score.right, passes: o.passes, decay: o.decay, seed: o.seed };
        return { model, score, curve, train, test };
      },
    };
  }
  const train = (examples, options) => trainer(examples, options).finish();
  // Cross-check: examples are split evenly and each part takes a turn as the test. Every example is tested once, so the score is more reliable than a single split.
  function crossCheck(examples, options = {}, folds = 5) {
    const data = clean(examples), rnd = random(options.seed ?? 7), groups = new Map();
    for (const e of data) { if (!groups.has(e.label)) groups.set(e.label, []); if (!e.taught) groups.get(e.label).push(e); }
    const k = Math.min(folds, ...[...groups.values()].map(g => g.length)); if (groups.size < 2 || k < 3) throw new Error('Give each label at least 3 examples.');
    const place = new Map(); let next = 0; for (const g of groups.values()) for (const e of shuffle(g.slice(), rnd)) place.set(e, next++ % k);
    const names = [...groups.keys()].sort(), matrix = names.map(() => Array(names.length).fill(0)), misses = [], rounds = [];
    for (let f = 0; f < k; f++) {
      const { score } = trainer(data, options, { train: data.filter(e => place.get(e) !== f), test: data.filter(e => place.get(e) === f) }).finish();
      rounds.push(score.accuracy); misses.push(...score.misses); score.matrix.forEach((r, i) => r.forEach((n, j) => { matrix[i][j] += n; }));
    }
    const total = rounds.length && matrix.flat().reduce((a, b) => a + b, 0), right = matrix.reduce((a, r, i) => a + r[i], 0);
    return { folds: k, total, right, accuracy: right / total, rounds, labels: names.map((label, i) => ({ label, right: matrix[i][i], count: matrix[i].reduce((a, b) => a + b, 0) })), matrix, misses };
  }

  /* ---------- 6. reading data ---------- */
  // In many countries Excel separates columns with semicolons.
  function separator(text) {
    const count = { ',': 0, ';': 0, '\t': 0 }; let quoted = false;
    for (const c of text) { if (c === '"') quoted = !quoted; else if (!quoted && c === '\n') break; else if (!quoted && c in count) count[c]++; }
    return Object.keys(count).reduce((a, b) => count[b] > count[a] ? b : a);
  }
  function parseCSV(text, sep = separator(text)) {
    const rows = [[]]; let cell = '', quoted = false; const s = text.replace(/^\uFEFF/, '');
    const end = () => { rows.at(-1).push(cell); cell = ''; };
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else if (c === '"' && !cell) quoted = true; else if (c === sep) end();
      else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; end(); rows.push([]); } else cell += c;
    }
    if (quoted) throw new Error('A quote in this CSV is never closed.');
    end(); return rows.filter(r => r.some(c => c.trim()));
  }
  function readExamples(text) {
    const t = text.trim(); let list;
    if (t[0] === '{') list = t.split(/\r?\n/).filter(l => l.trim()).map((l, i) => { try { return JSON.parse(l); } catch { throw new Error(`Line ${i + 1} is not valid JSON.`); } });
    else {
      const rows = parseCSV(text), head = (rows[0] || []).map(c => c.trim().toLowerCase()), a = head.indexOf('text'), b = head.indexOf('label');
      if (a < 0 || b < 0) throw new Error('The first row must name the columns "text" and "label".');
      list = rows.slice(1).map(r => ({ text: r[a], label: r[b] }));
    }
    const out = clean(list); if (!out.length) throw new Error('No examples with both a text and a label.');
    return out;
  }
  // Adds a label and a confidence column to each row. Other columns are left alone.
  function labelCSV(model, text) {
    const sep = separator(text), rows = parseCSV(text, sep); if (!rows.length) throw new Error('This file is empty.');
    const at = rows[0].findIndex(c => c.trim().toLowerCase() === 'text'); if (at < 0 && rows.some(r => r.length > 1)) throw new Error('Name the column to read "text".');
    const cell = v => /["\r\n]/.test(v) || v.includes(sep) ? '"' + v.replace(/"/g, '""') + '"' : v, counts = {}, body = at < 0 ? rows : rows.slice(1);
    const taken = new Set(at < 0 ? [] : rows[0].map(c => c.trim().toLowerCase())), name = n => taken.has(n) ? 'predicted_' + n : n;
    const out = [[...(at < 0 ? ['text'] : rows[0]), name('label'), name('confidence')], ...body.map(r => { const p = model.predict(r[Math.max(0, at)] ?? ''), label = p.known ? p.label : 'not sure', full = at < 0 ? r : Array.from({ length: Math.max(r.length, rows[0].length) }, (_, i) => r[i] ?? ''); counts[label] = (counts[label] || 0) + 1; return [...full, label, p.known ? p.confidence.toFixed(3) : '']; })];
    return { csv: out.map(r => r.map(cell).join(sep)).join('\n') + '\n', rows: body.length, counts };
  }
  const toCSV = list => 'text,label\n' + list.map(e => [e.text, e.label].map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n') + '\n';

  return { version: '1.2.0', words, features, train, trainer, crossCheck, evaluate, split, clean, lossAndGrad, vector, Model, readExamples, labelCSV, toCSV };
})();
