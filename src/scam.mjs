// The Pigent Engine as a scam check. It learns from the samples plus whatever the user corrects.
import fs from 'node:fs';
import './engine.js';

const { Pigent } = globalThis;
export class Scam {
  constructor(store) {
    this.store = store;
    this.base = ['scam-en.csv', 'scam-zh.csv'].flatMap(f => Pigent.readExamples(fs.readFileSync(new URL('./samples/' + f, import.meta.url), 'utf8')));
    this.learn();
  }
  learn() {
    const taught = this.store.read('scam-taught.json', []).map(e => ({ ...e, taught: true }));
    const r = Pigent.train([...this.base, ...taught]);
    this.model = r.model; this.score = { right: r.score.right, total: r.score.total }; this.taught = taught.length;
  }
  check(text) {
    const r = this.model.explain(String(text ?? '').slice(0, 5000));
    return { label: r.label, confidence: r.confidence, known: r.known, words: r.parts.filter(p => p.push > 0 && /\p{L}/u.test(p.word)).sort((a, b) => b.push - a.push).slice(0, 4).map(p => p.word), parts: r.parts.slice(0, 200).map(({ word, push }) => ({ word, push: +push.toFixed(3) })) };
  }
  teach(text, label) {
    const t = String(text ?? '').trim().slice(0, 5000);
    if (!t || !['scam', 'safe'].includes(label)) throw new Error('Give a message and a label.');
    const list = this.store.read('scam-taught.json', []).filter(e => e.text !== t);
    this.store.write('scam-taught.json', [...list, { text: t, label }].slice(-500)); this.learn();
    return this.check(t);
  }
}
