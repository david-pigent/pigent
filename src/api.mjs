// Client for any service that speaks the OpenAI chat format: DeepSeek, GLM, Kimi, Qwen, MiniMax, OpenRouter, vLLM, LM Studio...
// With a service on the internet the chat, and any file text the agent reads, is sent there. The page says so.
import { isLoopback } from './store.mjs';

export const SERVICES = [
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-flash', keys: 'platform.deepseek.com' },
  { id: 'openrouter', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4.1-flash-1214', keys: 'openrouter.ai/keys' },
  { id: 'zai', name: 'GLM (Z.ai)', url: 'https://api.z.ai/api/paas/v4', model: '', keys: 'z.ai' },
  { id: 'kimi', name: 'Kimi (Moonshot)', url: 'https://api.moonshot.ai/v1', model: '', keys: 'platform.moonshot.ai' },
  { id: 'qwen', name: 'Qwen (Alibaba)', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: '', keys: 'Alibaba Cloud Model Studio' },
  { id: 'minimax', name: 'MiniMax', url: 'https://api.minimax.io/v1', model: '', keys: 'platform.minimax.io' },
  { id: 'claude', name: 'Claude', url: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', keys: 'platform.claude.com' },
  { id: 'custom', name: 'Other', url: '', model: '', keys: '' },
];

export function checkApi(value) {
  let u;
  try { u = new URL(String(value).trim()); } catch { throw new Error('The service address is not a valid URL.'); }
  if (u.username || u.password || u.search || u.hash) throw new Error('Write only the base address, for example https://api.deepseek.com.');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) throw new Error('A service on the internet must use https.');
  return u.origin + u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

// Our saved messages -> the shape these services expect. Every tool call must have an id and exactly one result.
export function toWire(messages, from) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'tool') continue;
    if (!m.tool_calls) { out.push({ role: m.role, content: m.content }); continue; }
    const results = []; for (let k = i + 1; messages[k]?.role === 'tool'; k++) results.push(messages[k]);
    const calls = m.tool_calls.map((c, n) => ({ id: c.id || `call_${i}_${n}`, type: 'function', function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) }, ...(c.extra_content && m.from === from && { extra_content: c.extra_content }) }));
    // Some reasoning models refuse the next step unless their own reasoning comes back with the tool call.
    out.push({ role: 'assistant', content: m.content || '', ...(m.reason && m.from === from && { ...(m.reason.field && { [m.reason.field]: m.reason.text }), ...(m.reason.details && { reasoning_details: m.reason.details }) }), tool_calls: calls });
    calls.forEach((c, n) => out.push({ role: 'tool', tool_call_id: c.id, content: results[n]?.content || 'No result.' }));
  }
  return out;
}

export class Api {
  constructor(settings, key) { this.url = checkApi(settings.apiUrl); this.key = key || ''; this.host = new URL(this.url).host; this.from = `${this.url} ${settings.apiModel || ''}`; }
  async call(path, body, signal) {
    let r;
    try {
      r = await fetch(this.url + path, { method: body ? 'POST' : 'GET', redirect: 'error', signal, headers: { ...(this.key && { authorization: `Bearer ${this.key}` }), ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    } catch (e) {
      if (signal?.aborted && signal.reason?.name !== 'TimeoutError') throw e;
      throw Object.assign(new Error(`${this.host} is not answering. Check your internet connection and the address.`), { code: 'offline' });
    }
    if (r.ok) return r;
    const t = await r.text(); let m = '';
    try { const j = JSON.parse(t); m = j.error?.message || j.message || (typeof j.error === 'string' ? j.error : ''); } catch {}
    const why = { 401: 'The API key was not accepted.', 402: 'The balance on this account has run out.', 429: 'Too many requests, or the quota has run out. Wait a moment.' }[r.status] || `Error ${r.status}.`;
    // A service may echo the key back in its message. Never show it.
    throw new Error(`${this.host}: ${why} ${this.key ? String(m).replaceAll(this.key, '***') : m}`.trim().slice(0, 400));
  }
  async models() {
    const { data = [] } = await (await this.call('/models', null, AbortSignal.timeout(15000))).json();
    const usd = v => v == null || !(+v >= 0) ? null : +(v * 1e6).toFixed(3);
    return data.filter(m => typeof m.id === 'string' && (!m.supported_parameters || m.supported_parameters.includes('tools')))
      .map(m => ({ name: m.id, ...(m.pricing && { in: usd(m.pricing.prompt), out: usd(m.pricing.completion) }) })).slice(0, 1000);
  }
  async info() { return { tools: true, think: false }; }
  async *chat({ model, messages, tools }, signal) {
    const r = await this.call('/chat/completions', { model, messages: toWire(messages, this.from), stream: true, ...(tools && { tools }) }, signal);
    const dec = new TextDecoder(), calls = []; let rest = '', reason = null; const details = [];
    const read = function* (line) {
      if (!line.startsWith('data:')) return;
      const raw = line.slice(5).trim(); if (!raw || raw === '[DONE]') return;
      const o = JSON.parse(raw); if (o.error) throw new Error(String(o.error.message || o.error).slice(0, 300));
      const d = o.choices?.[0]?.delta; if (!d) return;
      const field = d.reasoning_content ? 'reasoning_content' : d.reasoning ? 'reasoning' : '';
      if (field) { reason ??= { field, text: '' }; if (reason.field === field) reason.text += d[field]; yield { message: { thinking: String(d[field]) } }; }
      // OpenRouter: signed reasoning blocks. They must go back unchanged, so only split text blocks are joined.
      for (const x of Array.isArray(d.reasoning_details) ? d.reasoning_details : []) {
        const last = details.at(-1);
        if (x?.type === 'reasoning.text' && last?.type === x.type && last.index === x.index) { last.text = (last.text || '') + (x.text || ''); if (x.signature) last.signature = x.signature; } else if (x && details.length < 500) details.push({ ...x });
      }
      if (d.content) yield { message: { content: d.content } };
      for (const c of d.tool_calls || []) {
        const at = Number.isInteger(c.index) ? c.index : calls.length; if (at > 63) continue;
        const t = calls[at] ??= { id: '', function: { name: '', arguments: '' } };
        if (c.id) t.id = c.id; if (c.function?.name) t.function.name ||= c.function.name; if (c.function?.arguments) t.function.arguments += c.function.arguments;
        if (c.extra_content) t.extra_content = c.extra_content; // Gemini signs its calls here and refuses the next step without it.
      }
    };
    for await (const chunk of r.body) {
      rest += dec.decode(chunk, { stream: true });
      const lines = rest.split(/\r?\n/); rest = lines.pop();
      for (const l of lines) yield* read(l);
    }
    if (rest) yield* read(rest);
    if (details.length || calls.some(c => c?.extra_content)) reason = { ...reason, ...(details.length && { details }) };
    yield { message: { tool_calls: calls.filter(Boolean) }, reason, done: true };
  }
}
