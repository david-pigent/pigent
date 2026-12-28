// The agent's only view of the disk: one folder the user picked, text files only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { MAKERS } from './make.mjs';

const TEXT = new Set('.txt .md .markdown .csv .tsv .json .jsonl .log .html .htm .xml .yml .yaml .ini .toml .srt .js .mjs .ts .tsx .jsx .css .py .rs .go .java .c .h .cpp .cs .php .rb .sql .sol'.split(' '));
const ZIPPED = new Set(['.docx', '.xlsx', '.pptx']), limit = ext => ZIPPED.has(ext) ? MAX_BYTES * 5 : MAX_BYTES;
export const readable = ext => TEXT.has(ext) || ZIPPED.has(ext);
const WRITABLE = new Set(['.txt', '.md', '.csv', '.json', '.svg', ...Object.keys(MAKERS)]);
const MAX_BYTES = 2_000_000, MAX_FILES = 3000;
const SKIP = new Set(['node_modules', '__pycache__', '$RECYCLE.BIN', 'System Volume Information']);
const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!path.isAbsolute(r) && r !== '..' && !r.startsWith('..' + path.sep)); };

export function checkFolder(folder, dataDir) {
  const raw = String(folder ?? '').trim();
  if (!raw) return '';
  if (!path.isAbsolute(raw)) throw new Error('Write the full folder path, for example C:\\Users\\you\\Documents\\notes.');
  let real;
  try { real = fs.realpathSync.native(raw); } catch { throw new Error('That folder does not exist.'); }
  if (!fs.statSync(real).isDirectory()) throw new Error('That is a file, not a folder.');
  let data = dataDir; try { data = fs.realpathSync.native(dataDir); } catch {}
  if (real === path.parse(real).root || inside(real, fs.realpathSync.native(os.homedir()))) throw new Error('That folder is too wide. Pick a smaller one with only the files the agent may see.');
  if (inside(real, data) || inside(data, real)) throw new Error('That folder holds the agent\'s own data. Pick another one.');
  return real;
}

// Turns a path written by the model into a real path, or refuses it.
export function resolve(root, rel, { write = false } = {}) {
  const text = String(rel ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = text.split('/').filter(Boolean);
  if (!parts.length || text.startsWith('/') || /[:\0*?"<>|]/.test(text)) throw new Error('Use a path relative to the folder, such as notes/plan.md.');
  if (parts.some(p => p.startsWith('.') || /[. ]$/.test(p) || SKIP.has(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p))) throw new Error('That path is not allowed.');
  const full = path.join(root, ...parts), ext = path.extname(full).toLowerCase();
  if (!inside(root, full)) throw new Error('That path is outside the folder.');
  if (write ? !WRITABLE.has(ext) : !readable(ext)) throw new Error(write ? 'Only .txt, .md, .csv, .json, .docx, .xlsx and .pptx files can be written.' : 'Only text files, .docx, .xlsx and .pptx can be read.');
  // Follow links: the closest part that exists must still be inside the folder.
  let probe = full;
  while (!fs.existsSync(probe)) {
    if (isLink(probe)) throw new Error('That path is a broken link.');
    probe = path.dirname(probe);
  }
  if (!inside(root, fs.realpathSync.native(probe))) throw new Error('That path is outside the folder.');
  return { full, rel: parts.join('/') };
}
function isLink(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }

export function walk(root) {
  const out = [], todo = [''];
  while (todo.length && out.length < MAX_FILES) {
    const dir = todo.shift(); let list;
    try { list = fs.readdirSync(path.join(root, dir), { withFileTypes: true }); } catch { continue; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (rel.split('/').length < 9) todo.push(rel); continue; }
      const ext = path.extname(e.name).toLowerCase();
      if (!e.isFile() || !readable(ext)) continue;
      let s; try { s = fs.statSync(path.join(root, rel)); } catch { continue; }
      if (s.size <= limit(ext)) out.push({ rel, size: s.size, time: s.mtimeMs });
      if (out.length >= MAX_FILES) break;
    }
  }
  return out;
}

const unescapeXml = s => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e) => {
  const named = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()];
  if (named) return named;
  const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
// .docx and .xlsx are zip files with XML inside. Node can unpack them, so no library is needed.
function unzip(buf) {
  let end = buf.length - 22; const found = new Map();
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This file is damaged.');
  let at = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0 && at + 46 <= buf.length && buf.readUInt32LE(at) === 0x02014b50; n--) {
    const nl = buf.readUInt16LE(at + 28); found.set(buf.toString('utf8', at + 46, at + 46 + nl), { method: buf.readUInt16LE(at + 10), size: buf.readUInt32LE(at + 20), local: buf.readUInt32LE(at + 42) });
    at += 46 + nl + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return name => {
    const f = found.get(name); if (!f) return '';
    const start = f.local + 30 + buf.readUInt16LE(f.local + 26) + buf.readUInt16LE(f.local + 28), raw = buf.subarray(start, start + f.size);
    return (f.method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 20_000_000 }) : raw).toString('utf8');
  };
}
export function docxText(buf) {
  const xml = unzip(buf)('word/document.xml'); if (!xml) throw new Error('No text found in this .docx file.');
  return unescapeXml(xml.replace(/<w:tab\b[^>]*>/g, '\t').replace(/<w:br\b[^>]*>|<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')).trim();
}
export function pptxText(buf) {
  const open = unzip(buf), out = [];
  for (let i = 1; i <= 300; i++) { const s = open(`ppt/slides/slide${i}.xml`); if (!s) { if (i > 1) break; continue; } out.push(`# Slide ${i}\n${unescapeXml(s.replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, '')).split('\n').map(l => l.trim()).filter(Boolean).join('\n')}`); }
  if (!out.length) throw new Error('No slides found in this .pptx file.'); return out.join('\n\n');
}
const attr = (s, k) => unescapeXml(s.match(new RegExp(`(?:^|\\s)${k}="([^"]*)"`))?.[1] ?? '');
const runs = s => unescapeXml([...s.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map(m => m[1] || '').join(''));
// Every sheet as rows of tab-separated cells. Formulas show their last saved result, or the formula itself when there is none yet.
export function xlsxText(buf) {
  const open = unzip(buf), book = open('xl/workbook.xml'); if (!book) throw new Error('No sheets found in this .xlsx file.');
  const links = new Map([...open('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)>/g)].map(m => [attr(m[1], 'Id'), attr(m[1], 'Target')])), strings = [...open('xl/sharedStrings.xml').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map(m => runs(m[1] || ''));
  const styles = open('xl/styles.xml'), custom = new Map([...styles.matchAll(/<numFmt\b([^>]*)>/g)].map(m => [attr(m[1], 'numFmtId'), attr(m[1], 'formatCode')])), base = /date1904="(1|true)"/.test(book) ? 24107 : 25569;
  const isDate = [...(styles.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] || '').matchAll(/<xf\b([^>]*)>/g)].map(m => { const id = attr(m[1], 'numFmtId'); return (+id >= 14 && +id <= 22) || /[ymdh]/i.test((custom.get(id) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')); });
  const date = v => { const d = new Date(Math.round((v - base) * 86400) * 1000); return Number.isNaN(+d) ? String(v) : d.toISOString().slice(0, v % 1 ? 16 : 10).replace('T', ' '); }, out = []; let size = 0;
  for (const [, s] of book.matchAll(/<sheet\b([^>]*)>/g)) {
    const to = links.get(attr(s, 'r:id')); if (!to) continue; out.push(`${out.length ? '\n' : ''}# ${attr(s, 'name')}`);
    for (const [, row] of open(to.startsWith('/') ? to.slice(1) : 'xl/' + to).matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells = [];
      for (const [, a, inner = ''] of (row || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = [...attr(a, 'r').replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1, t = attr(a, 't'), v = unescapeXml(inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1] ?? '');
        const text = t === 's' ? strings[+v] ?? '' : t === 'inlineStr' ? runs(inner) : v === '' && /<f\b[^>]*>[^<]/.test(inner) ? '=' + unescapeXml(inner.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1] ?? '') : t === 'b' ? (v === '1' ? 'TRUE' : 'FALSE') : !t || t === 'n' ? (v !== '' && isDate[+attr(a, 's')] ? date(+v) : v) : v;
        if (text !== '') cells[col >= 0 && col < 500 ? col : cells.length] = text.replace(/\s+/g, ' ');
      }
      const line = Array.from(cells, c => c ?? '').join('\t'); if (!line.trim()) continue; out.push(line); size += line.length;
      if (size > MAX_BYTES) return out.join('\n') + '\n...the rest of this workbook is too long';
    }
  }
  return out.join('\n').trim();
}

export function readText(root, rel) {
  const f = resolve(root, rel);
  let s; try { s = fs.statSync(f.full); } catch { throw new Error('There is no file with that name. Use list_files to see the names.'); }
  if (!s.isFile()) throw new Error('That is a folder, not a file.');
  const ext = path.extname(f.full).toLowerCase();
  if (s.size > limit(ext)) throw new Error('That file is too large.');
  const buf = fs.readFileSync(f.full);
  if (ext === '.docx') return docxText(buf);
  if (ext === '.xlsx') return xlsxText(buf);
  if (ext === '.pptx') return pptxText(buf);
  let t = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8');
  if (/\.html?$/i.test(f.full)) t = unescapeXml(t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<\/(p|div|li|h\d|tr)>|<br[^>]*>/gi, '\n').replace(/<[^>]+>/g, ''));
  return t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

// A file the user picks in the browser is copied into the folder. It never replaces one that is there.
export function addFile(root, name, buf) {
  const ext = path.extname(name), stem = path.basename(name, ext); if (/[\\/]/.test(name)) throw new Error('That name is not allowed.');
  if (buf.length > limit(ext.toLowerCase())) throw new Error('That file is too large.');
  for (let n = 1; n < 100; n++) {
    const f = resolve(root, n === 1 ? name : `${stem} (${n})${ext}`);
    try { fs.writeFileSync(f.full, buf, { flag: 'wx' }); return f.rel; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('There are too many files with that name.');
}

export function writeText(root, rel, content, backupDir) {
  const f = resolve(root, rel, { write: true }), text = String(content ?? '');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('That text is too long for one file.');
  const make = MAKERS[path.extname(f.full).toLowerCase()], data = make ? make(text) : text;   // Made first, so a mistake never touches the old file.
  let backup = '';
  if (fs.existsSync(f.full)) {
    if (!fs.statSync(f.full).isFile()) throw new Error('That is a folder, not a file.');
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    backup = path.join(backupDir, `${Date.now()}-${path.basename(f.full)}`);
    fs.copyFileSync(f.full, backup);
  }
  fs.mkdirSync(path.dirname(f.full), { recursive: true });
  fs.writeFileSync(f.full, data);
  return { rel: f.rel, backup };
}

/* ---------- search (BM25 over short passages, rebuilt only for files that changed) ---------- */
// Chinese has no spaces, so it is cut into pairs of characters. Other words need at least two letters.
export const terms = s => (String(s).toLowerCase().normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) || []).flatMap(w => /^\p{Script=Han}/u.test(w) ? w.length < 3 ? [w] : Array.from({ length: w.length - 1 }, (_, i) => w.slice(i, i + 2)) : w.length > 1 ? [w] : []);
function passages(text) {
  const out = []; let cur = '', line = 1, start = 1;
  for (const l of text.split('\n')) {
    for (let i = 0; i === 0 || i < l.length; i += 800) {
      if (cur && cur.length + Math.min(800, l.length - i) > 900) { out.push({ line: start, text: cur.trim() }); cur = ''; start = line; }
      cur += l.slice(i, i + 800) + '\n';
    }
    line++;
  }
  if (cur.trim()) out.push({ line: start, text: cur.trim() });
  return out.filter(p => p.text);
}
const cache = new Map();
export function search(root, query, limit = 5) {
  const files = walk(root), old = cache.get(root) || new Map(), now = new Map();
  for (const f of files) {
    const hit = old.get(f.rel);
    if (hit && hit.time === f.time && hit.size === f.size) { now.set(f.rel, hit); continue; }
    let parts = [];
    try {
      parts = passages(readText(root, f.rel)).map(p => {
        const words = terms(f.rel + ' ' + p.text), tf = new Map();
        for (const w of words) tf.set(w, (tf.get(w) || 0) + 1);
        return { ...p, rel: f.rel, tf, length: words.length };
      });
    } catch { /* unreadable files are left out of the search */ }
    now.set(f.rel, { time: f.time, size: f.size, parts });
  }
  cache.clear(); cache.set(root, now);
  const all = [...now.values()].flatMap(f => f.parts), avg = all.reduce((a, p) => a + p.length, 0) / (all.length || 1), score = new Map();
  for (const w of new Set(terms(query))) {
    const has = all.filter(p => p.tf.has(w)), idf = Math.log(1 + (all.length - has.length + 0.5) / (has.length + 0.5));
    for (const p of has) { const n = p.tf.get(w); score.set(p, (score.get(p) || 0) + idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * p.length / avg))); }
  }
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([p, s]) => ({ file: p.rel, line: p.line, text: p.text, score: +s.toFixed(2) }));
}
