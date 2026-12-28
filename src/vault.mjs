// The passcode. It locks the app and encrypts the keys. The passcode itself is never stored, so nobody can look it up.
import fs from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';

const FILE = 'vault.json', IDLE = 30 * 60_000;
const fail = (text, status, code) => Object.assign(new Error(text), { status, code });
const derive = (pass, salt) => new Promise((ok, no) => scrypt(pass.normalize('NFKC'), salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 2 ** 20 }, (e, k) => e ? no(e) : ok(k)));
function seal(key, value) { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), data = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]); return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }; }
function open(key, box) { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'), { authTagLength: 16 }); d.setAuthTag(Buffer.from(box.tag, 'base64')); return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')); }

export class Vault {
  constructor(store) { this.store = store; this.key = null; this.sessions = new Map(); this.misses = 0; this.until = 0; }
  get on() { return fs.existsSync(this.store.file(FILE)); }
  // Without a passcode the model keys stay in keys.json, as plain text.
  read() {
    if (!this.on) return { api: this.store.read('keys.json', {}), trade: {} };
    if (!this.key) throw fail('Unlock Pigent first.', 401, 'locked');
    return { api: {}, trade: {}, ...open(this.key, this.store.read(FILE, null)) };
  }
  write(v) {
    if (!this.on) { if (Object.keys(v.trade || {}).length) throw fail('Set a passcode first. It encrypts your exchange key.', 409); this.store.write('keys.json', v.api); return; }
    if (!this.key) throw fail('Unlock Pigent first.', 401, 'locked');
    this.store.write(FILE, { salt: this.store.read(FILE, null).salt, ...seal(this.key, v) });
  }
  async try(pass) {
    const wait = this.until - Date.now(); if (wait > 0) throw fail(`Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.`, 429);
    this.misses++; if (this.misses >= 5) this.until = Date.now() + Math.min(300_000, 5000 * 2 ** (this.misses - 5));   // Counted before the slow part, so parallel guesses do not slip through.
    const box = this.store.read(FILE, null), key = await derive(String(pass ?? ''), Buffer.from(box.salt, 'base64'));
    try { open(key, box); } catch { throw fail('That passcode is not right.', 403); }
    this.misses = 0; this.until = 0; return key;
  }
  async set(pass, old) {
    pass = String(pass ?? ''); if (pass.length < 6 || pass.length > 200) throw fail('Use at least 6 characters.', 400);
    if (this.on) this.key = await this.try(old);
    const now = this.read(), salt = randomBytes(16), key = await derive(pass, salt);
    this.store.write(FILE, { salt: salt.toString('base64'), ...seal(key, now) }); this.key = key; fs.rmSync(this.store.file('keys.json'), { force: true });
    this.sessions.clear(); return this.session();
  }
  // Turning the passcode off throws the exchange keys away, because they may not be kept as plain text.
  async remove(pass) { this.key = await this.try(pass); const { api } = this.read(); fs.rmSync(this.store.file(FILE)); this.key = null; this.sessions.clear(); this.store.write('keys.json', api); }
  async unlock(pass) { this.key = await this.try(pass); return this.session(); }
  session() { const t = randomBytes(32).toString('hex'); this.sessions.set(t, Date.now()); return t; }
  lock() { this.key = null; this.sessions.clear(); }
  // Closes by itself after half an hour without use.
  allowed(token) {
    if (!this.on) return true;
    for (const [t, at] of this.sessions) if (Date.now() - at > IDLE) this.sessions.delete(t);
    if (!this.sessions.size) this.key = null;
    if (!this.key || !this.sessions.has(token)) return false;
    this.sessions.set(token, Date.now()); return true;
  }
}
