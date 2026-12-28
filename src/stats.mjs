// Numbers for the dashboard. They are counted from the chats on this computer and never leave it.
const KIND = { list_files: 'look', search_files: 'look', read_file: 'look', write_file: 'save', make_graphic: 'save', remember: 'note', check_message: 'scam' };
const args = a => { if (typeof a !== 'string') return a || {}; try { return JSON.parse(a) || {}; } catch { return {}; } };
const empty = () => ({ asked: 0, chats: 0, look: 0, save: 0, note: 0, scam: 0 });

export function stats(chats, now = Date.now(), length = 30) {
  const d = new Date(now), days = Array.from({ length }, (_, i) => ({ at: new Date(d.getFullYear(), d.getMonth(), d.getDate() - length + 1 + i).getTime(), ...empty() })), key = t => new Date(t).toDateString(), byDay = new Map(days.map(x => [key(x.at), x]));
  const total = empty(), assistants = {}, recent = [];
  for (const c of chats) {
    const a = assistants[c.assistant] ??= { chats: 0, asked: 0 }, add = (k, at) => { total[k]++; const day = byDay.get(key(at)); if (day) day[k]++; };
    a.chats++; add('chats', c.messages[0]?.at ?? c.at); let calls = [];
    for (const m of c.messages) {
      if (m.role === 'user') { add('asked', m.at); a.asked++; }
      if (m.role === 'assistant') calls = [...(m.tool_calls || [])];
      if (m.role !== 'tool') continue;
      const call = calls.shift(), k = KIND[m.tool_name]; if (!k) continue;
      if (m.ok) add(k, m.at);   // Refused or failed steps are listed below, but not counted.
      const v = args(call?.function?.arguments); recent.push({ chat: c.id, title: c.title, name: m.tool_name, kind: k, about: String(v.path ?? v.title ?? v.query ?? '').slice(0, 160), ok: !!m.ok, at: m.at });
    }
  }
  return { days, total, assistants, recent: recent.sort((a, b) => b.at - a.at).slice(0, 60) };
}
