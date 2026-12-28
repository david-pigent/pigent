// Small client for the Ollama API.
import { checkUrl } from './store.mjs';

const cloudName = m => /[:-]cloud$/i.test(m);
const asObject = a => { if (typeof a !== 'string') return a ?? {}; try { return JSON.parse(a) ?? {}; } catch { return {}; } };
export class Ollama {
  constructor(settings) { this.url = checkUrl(settings.ollama, settings.allowRemote); this.from = this.url; }
  async call(path, body, signal) {
    let r;
    try {
      r = await fetch(this.url + path, { method: body ? 'POST' : 'GET', redirect: 'error', signal, ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw Object.assign(new Error(`Ollama is not answering at ${this.url}. Start it, then try again.`), { code: 'offline' });
    }
    if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).error || t; } catch {} throw new Error(`Ollama: ${String(m).slice(0, 300) || r.status}`); }
    return r;
  }
  async models() {
    const { models = [] } = await (await this.call('/api/tags', null, AbortSignal.timeout(4000))).json();
    // Ollama also lists cloud models. Those send the chat to a server, so they never show up here.
    return models.filter(m => !m.remote_host && !m.remote_model && !cloudName(m.name)).map(m => ({ name: m.name, size: m.size }));
  }
  async info(model) {
    if (cloudName(model)) throw new Error('Cloud models are blocked because they send your chat to a server.');
    const i = await (await this.call('/api/show', { model }, AbortSignal.timeout(15000))).json();
    if (i.remote_host || i.remote_model) throw new Error('Cloud models are blocked because they send your chat to a server.');
    return { tools: !!i.capabilities?.includes('tools'), think: !!i.capabilities?.includes('thinking') };
  }
  async *lines(path, body, signal) {
    const r = await this.call(path, body, signal), dec = new TextDecoder(); let rest = '';
    for await (const chunk of r.body) {
      rest += dec.decode(chunk, { stream: true });
      const parts = rest.split('\n'); rest = parts.pop();
      for (const l of parts) if (l.trim()) { const o = JSON.parse(l); if (o.error) throw new Error(`Ollama: ${o.error}`); yield o; }
    }
    if (rest.trim()) { const o = JSON.parse(rest); if (o.error) throw new Error(`Ollama: ${o.error}`); yield o; }
  }
  chat({ model, messages, tools, think, context }, signal) {
    const plain = messages.map(({ role, content, tool_calls, tool_name }) => ({ role, content, ...(tool_calls && { tool_calls: tool_calls.map(c => ({ type: 'function', function: { name: c.function.name, arguments: asObject(c.function.arguments) } })) }), ...(tool_name && { tool_name }) }));
    return this.lines('/api/chat', { model, messages: plain, ...(tools && { tools }), ...(think != null && { think }), options: { num_ctx: context }, keep_alive: '10m', stream: true }, signal);
  }
  pull(model, signal) {
    if (!/^[\w.\-/]+(:[\w.\-]+)?$/.test(model) || cloudName(model)) throw new Error('That is not a local model name.');
    return this.lines('/api/pull', { model, stream: true }, signal);
  }
}
