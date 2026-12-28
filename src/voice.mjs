// Speech to text on this computer, with whisper.cpp. The sound never leaves the PC and is never written to disk.
import fs from 'node:fs';
import net from 'node:net';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';

const REL = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/';
const ENGINES = {
  'win32-x64': { url: REL + 'whisper-bin-x64.zip', size: 9.2e6, sha: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  'win32-arm64': { url: REL + 'whisper-bin-win-cpu-arm64.zip', size: 4.4e6, sha: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd' },
  'linux-x64': { url: REL + 'whisper-bin-ubuntu-x64.tar.gz', size: 10.4e6, sha: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd' },
  'linux-arm64': { url: REL + 'whisper-bin-ubuntu-arm64.tar.gz', size: 4.6e6, sha: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef' },
};
const MODEL = { url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin', size: 190e6, sha: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb' };
export const MAX_AUDIO = 16000 * 2 * 60 + 44;
const wait = ms => new Promise(r => setTimeout(r, ms));
const fail = (text, status = 400) => Object.assign(new Error(text), { status });

// Only the plain format our own page sends: 16 kHz, mono, 16 bit. Returns the length in seconds.
export function wavSeconds(b) {
  const ok = b.length > 44 && b.length <= MAX_AUDIO && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 16) === 'WAVEfmt ' && b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 && b.readUInt32LE(24) === 16000 && b.readUInt16LE(34) === 16 && b.toString('latin1', 36, 40) === 'data';
  if (!ok) throw fail('This sound cannot be read.');
  return (b.length - 44) / 32000;
}
// Whisper writes sounds such as "(music)" or "[BLANK_AUDIO]" between brackets. Those are not words.
export const cleanSpeech = t => String(t ?? '').replace(/\[[^\]]*\]|\([^)]*\)|（[^）]*）|\*[^*]*\*|♪/g, ' ').replace(/\s+/g, ' ').trim();

const findFile = (dir, name) => { try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isFile() && e.name === name) return p; if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; } } } catch {} return ''; };
const freePort = () => new Promise((ok, no) => { const s = net.createServer(); s.on('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

export class Voice {
  constructor(store, { command, idle = 10 * 60_000 } = {}) { this.dir = path.join(store.dir, 'voice'); this.model = path.join(this.dir, 'model.bin'); this.command = command; this.idle = idle; this.pack = ENGINES[`${process.platform}-${process.arch}`]; process.once('exit', () => this.stop()); }
  engine() {
    if (this.command) return this.command;
    const name = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server', own = findFile(path.join(this.dir, 'engine'), name);
    if (own) return [own];
    const other = (process.env.PATH || '').split(path.delimiter).concat(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []).filter(path.isAbsolute).map(d => path.join(d, name)).find(p => fs.existsSync(p));
    return other ? [other] : null;
  }
  status() { const engine = !!this.engine(); return { ready: engine && (!!this.command || fs.existsSync(this.model)), engine, canInstall: engine || !!this.pack, size: Math.round(((engine ? 0 : this.pack?.size || 0) + MODEL.size) / 1e6), system: process.platform }; }

  async download({ url, size, sha }, to, emit, signal) {
    let r; try { r = await fetch(url, { signal }); } catch (e) { if (signal?.aborted) throw e; throw new Error('The download did not start. Check your internet connection.'); }
    if (!r.ok) throw new Error(`The download failed (${r.status}). Try again later.`);
    const part = to + '.part', out = fs.createWriteStream(part), hash = createHash('sha256'), total = +r.headers.get('content-length') || size; let done = 0, last = 0;
    try {
      for await (const c of r.body) { hash.update(c); if (!out.write(c)) await once(out, 'drain'); done += c.length; if (Date.now() - last > 200) { last = Date.now(); emit({ type: 'pull', done, total }); } }
      await new Promise((ok, no) => { out.once('error', no); out.end(ok); });
      if (hash.digest('hex') !== sha) throw new Error('The downloaded file is not the expected one, so it was thrown away.');
      fs.renameSync(part, to);
    } catch (e) { out.destroy(); fs.rmSync(part, { force: true }); throw e; }
  }
  async install(emit, signal) {
    if (this.busy) throw new Error('The voice download is already running.');
    this.busy = true;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (!this.engine()) {
        if (!this.pack) throw new Error('Install whisper.cpp first. On a Mac: brew install whisper-cpp');
        const file = path.join(this.dir, 'engine.pack'), dir = path.join(this.dir, 'engine'); await this.download(this.pack, file, emit, signal); fs.mkdirSync(dir, { recursive: true });
        // Windows 10 and Linux both come with a tar that opens this file.
        const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
        await new Promise((ok, no) => execFile(tar, ['-xf', file, '-C', dir], { windowsHide: true }, e => e ? no(new Error('The voice engine could not be unpacked.')) : ok()));
        fs.rmSync(file, { force: true });
        if (!this.engine()) throw new Error('The voice engine could not be unpacked.');
      }
      if (!fs.existsSync(this.model)) await this.download(MODEL, this.model, emit, signal);
    } finally { this.busy = false; }
  }

  start() { return this.starting ??= this.launch().catch(e => { this.stop(); throw e; }); }
  async launch() {
    const [bin, ...first] = this.engine() || []; if (!bin || !this.status().ready) throw fail('Install the voice engine first.', 409);
    const port = await freePort(), secret = '/' + randomUUID(), threads = String(Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2))));
    // The secret path keeps web pages from using the engine behind the agent's back.
    const run = this.proc = spawn(bin, [...first, '-m', this.model, '--host', '127.0.0.1', '--port', String(port), '--request-path', secret, '-t', threads, '-nt', '-sns'], { stdio: 'ignore', windowsHide: true, cwd: path.dirname(bin), env: { ...process.env, LD_LIBRARY_PATH: path.dirname(bin) } });
    let gone = false; run.on('error', () => { gone = true; }); run.on('exit', () => { gone = true; if (this.proc === run) { this.proc = null; this.starting = null; } });
    for (let i = 0; i < 150; i++) { if (gone) break; try { await fetch(`http://127.0.0.1:${port}${secret}/`, { signal: AbortSignal.timeout(1000) }); return `http://127.0.0.1:${port}${secret}/inference`; } catch {} await wait(200); }
    throw new Error('The voice engine did not start.');
  }
  stop() { clearTimeout(this.timer); this.proc?.kill(); this.proc = null; this.starting = null; }
  async hear(wav, lang = 'auto') {
    const seconds = wavSeconds(wav); if (!/^(auto|[a-z]{2})$/.test(lang)) lang = 'auto';
    const url = await this.start(); clearTimeout(this.timer);
    const form = new FormData(); form.append('file', new Blob([wav]), 'voice.wav'); form.append('response_format', 'json'); form.append('language', lang); if (lang === 'zh') form.append('prompt', '以下是普通话的句子。');   // Steers it to simplified characters.
    form.append('audio_ctx', String(Math.min(1500, Math.ceil(seconds * 50) + 128)));   // Only look at the part that has sound. About three times faster.
    try {
      const r = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(90_000) }), o = await r.json().catch(() => ({}));
      if (!r.ok || typeof o.text !== 'string') throw new Error('The voice engine could not read this. Try again.');
      return cleanSpeech(o.text);
    } finally { this.timer = setTimeout(() => this.stop(), this.idle); this.timer.unref(); }
  }
}
