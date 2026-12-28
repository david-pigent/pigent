'use strict';
/* ---------- voice: listen, write it down on this PC, send it, read the answer ---------- */
const V = { lang: 'app', send: true, read: false, free: false, ...(() => { try { return JSON.parse(localStorage.voice) || {}; } catch { return {}; } })() };
const keepVoice = p => { Object.assign(V, p); localStorage.voice = JSON.stringify(V); };
if (!['app', 'en', 'zh', 'auto'].includes(V.lang)) V.lang = 'app';
const speechLang = () => V.lang === 'app' ? lang : V.lang;
let ear = null, lastReply = '';

function toWav(parts) {
  const n = parts.reduce((s, p) => s + p.length, 0), b = new DataView(new ArrayBuffer(44 + n * 2)), text = (at, s) => { for (let i = 0; i < 4; i++) b.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); text(8, 'WAVE'); text(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true); b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); text(36, 'data'); b.setUint32(40, n * 2, true);
  let at = 44; for (const p of parts) for (const v of p) { b.setInt16(at, Math.max(-1, Math.min(1, v)) * 32767, true); at += 2; }
  return b.buffer;
}
// Records until you stop talking. Gives back the sound, or null when nobody spoke.
async function record(level, signal) {
  let mic; try { mic = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); } catch (e) { throw new Error(e.name === 'NotFoundError' ? L('No microphone found.', '没有找到麦克风。') : L('The browser did not get the microphone. Allow it next to the address bar.', '浏览器无法使用麦克风，请在地址栏旁边允许。')); }
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    await ctx.audioWorklet.addModule('recorder.js'); if (signal.aborted) return null;
    const node = new AudioWorkletNode(ctx, 'recorder', { numberOfOutputs: 0 }), parts = []; ctx.createMediaStreamSource(mic).connect(node); await ctx.resume();
    return await new Promise(done => {
      let floor = .004, loud = 0, quiet = 0, spoke = false;
      const end = ok => { node.port.onmessage = null; done(ok && spoke ? toWav(parts) : null); };
      signal.addEventListener('abort', () => end(false), { once: true }); ear.finish = () => end(true);
      node.port.onmessage = ({ data }) => {
        let sum = 0; for (const v of data) sum += v * v; const rms = Math.sqrt(sum / data.length), sec = data.length / 16000, on = rms > Math.max(.01, floor * 3);
        if (!on) floor += (rms - floor) * .08;
        loud = on ? loud + sec : 0; if (loud > .12) spoke = true; quiet = on ? 0 : quiet + sec;
        parts.push(data); if (!spoke && parts.length > 12) parts.shift();   // Keep just a moment before the first word.
        level(Math.min(1, rms * 9)); if ((spoke && quiet > 1.2) || (!spoke && quiet > 9) || parts.length * sec > 58) end(true);
      };
    });
  } finally { mic.getTracks().forEach(t => t.stop()); ctx.close(); level(0); }
}
const hush = () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); };
// Only voices that live on this computer. Some browser voices send the text to a server.
const voiceFor = l => speechSynthesis.getVoices().find(v => v.localService && v.lang.toLowerCase().replace('_', '-').startsWith(l));
const guess = t => { const han = (t.match(/\p{Script=Han}/gu) || []).length, latin = (t.match(/[a-z]+/gi) || []).length; return han > latin ? 'zh' : 'en'; };
function readAloud(text) {
  return new Promise(done => {
    if (!('speechSynthesis' in window)) return done(false);
    const plain = text.replace(/```[\s\S]*?```/g, ' ').replace(/[`*_#>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500), voice = voiceFor(guess(plain)); if (!plain || !voice) return done(false);
    hush(); const parts = plain.match(/[^.!?。！？]+[.!?。！？]*/g) || [plain]; let left = parts.length;
    for (const p of parts) { const u = new SpeechSynthesisUtterance(p); u.voice = voice; u.lang = voice.lang; u.onend = u.onerror = () => { if (!--left) done(true); }; speechSynthesis.speak(u); }
  });
}
// Short sentences that steer the app. Everything else goes to the assistant.
const ORDERS = [
  [/^(new chat|(开始)?新(的)?(对话|聊天)|新建(对话|聊天))$/, () => { chat = null; go('chat'); }],
  [/^(stop|停止|停下|停|结束|关闭麦克风)$/, () => { keepVoice({ free: false }); hush(); toast(L('Microphone off.', '麦克风已关闭。')); }],
  [/^((read|say)( that| it)? again|再(读|说|念)一(遍|次))$/, () => { if (lastReply) readAloud(lastReply).then(ok => { if (!ok) noVoice(); }); }],
  [/^(open memory|打开记忆)$/, () => go('memory')], [/^(open dashboard|打开(概览|仪表盘))$/, () => go('dash')], [/^(open assistants?|打开助手)$/, () => go('assistants')], [/^(open models?|打开模型)$/, () => go('model')], [/^(open scam check|打开诈骗检测)$/, () => go('scam')], [/^(open voice|打开语音)$/, () => go('voice')],
];
const order = t => { const s = t.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').trim(); return ORDERS.find(([r]) => r.test(s))?.[1]; };
const noVoice = () => toast(L('This PC has no voice for that language yet. See the Voice page.', '这台电脑还没有该语言的语音，请查看“语音”页面。'));

async function listen(button, input, submit) {
  if (ear) { if (ear.finish) ear.finish(); return; }
  if (!S.voice.ready) return go('voice');
  if (running) return toast(L('Wait for the answer first.', '请先等回答完成。'));
  hush(); const stop = new AbortController(), me = ear = { stop }; let text = '', silent = false;
  const show = (state, name) => { button.dataset.state = state; button.setAttribute('aria-label', name); button.title = name; };
  const hint = input.placeholder;
  try {
    show('on', L('Listening. Press when you are done.', '正在聆听，说完后可点击。')); input.placeholder = L('Listening…', '正在聆听…');
    const wav = await record(v => button.style.setProperty('--v', v.toFixed(2)), stop.signal); me.finish = null;
    if (stop.signal.aborted) return; if (!wav) { silent = true; return; }
    show('work', L('Writing it down', '正在转成文字')); input.placeholder = L('Writing it down…', '正在转成文字…');
    const r = await fetch('/api/hear?lang=' + speechLang(), { method: 'POST', headers: { 'x-pigent': '1', 'content-type': 'audio/wav' }, body: wav, signal: stop.signal }), o = await r.json(); if (!r.ok) throw new Error(o.error); text = o.text;
  } catch (e) { if (!stop.signal.aborted) { keepVoice({ free: false }); toast(e.message); } return; }
  finally { if (ear === me) ear = null; show('', L('Speak', '说话')); input.placeholder = hint; if (silent) { toast(L('I did not hear anything.', '没有听到声音。')); if (V.free) keepVoice({ free: false }); } }
  if (!text) return toast(L('I could not catch that. Try again.', '没有听清，请再试一次。'));
  const run = order(text); if (run) return run();
  input.value = (input.value.trim() + ' ' + text).trim(); input.dispatchEvent(new Event('input')); if (V.send) submit(); else input.focus();
}
function micButton(input, submit) { const b = h('button.btn.mic', { type: 'button', 'aria-label': L('Speak', '说话'), title: L('Speak', '说话'), onclick: act(() => listen(b, input, submit)) }, icon('mic')); return b; }
// After a spoken question: read the answer, then listen again if hands-free is on.
async function afterAnswer(text, spoken) {
  if (!spoken || !text || view !== 'chat') return;
  if (V.read && !await readAloud(text)) noVoice();
  if (V.free && view === 'chat' && !running && !ear) $('.mic')?.click();
}
const quiet = () => { ear?.stop.abort(); ear = null; hush(); };
addEventListener('keydown', e => { if (e.key === 'Escape' && (ear || window.speechSynthesis?.speaking)) { keepVoice({ free: false }); quiet(); } });

function voicePage() {
  const v = S.voice, bar = h('progress', { max: 1, value: 0 }), note = h('p.hint'), job = h('div', { hidden: true }, bar, note);
  const get = h('button.btn.main', { type: 'button', onclick: act(async () => { get.disabled = true; job.hidden = false; note.textContent = L('Starting…', '正在开始…'); try { for await (const p of stream('voice', {})) { if (p.type === 'error') throw new Error(p.text); if (p.total) { bar.value = p.done / p.total; note.textContent = `${Math.round(bar.value * 100)}% ${L('of', '/')} ${Math.round(p.total / 1e6)} MB`; } } await refresh(); if (view === 'voice') voicePage(); toast(L('Voice is ready ✓', '语音已就绪 ✓')); } finally { get.disabled = false; job.hidden = true; } }) }, icon('download'), L(`Get voice (${v.size} MB)`, `下载语音（${v.size} MB）`));
  const box = (label, small, k) => check(label, small, V[k], { onchange: e => keepVoice({ [k]: e.target.checked }) })[0];
  const own = 'speechSynthesis' in window && voiceFor(lang), name = L('English', '中文');
  page(L('Voice', '语音'), L('Talk to your assistant instead of typing. Your voice is turned into text on this PC and is never saved or sent.', '用说话代替打字。你的声音在这台电脑上转成文字，不会保存，也不会发送。'),
    h('div.card', null, h('h2', null, v.ready ? L('Ready to listen', '可以开始说话') : L('Set up voice', '设置语音')), v.ready ? [h('p', null, L('Open the chat and press the microphone. It stops by itself when you stop talking.', '打开对话并点击麦克风，说完后它会自动停止。')), h('button.btn.main', { type: 'button', onclick: () => { go('chat'); $('.mic').click(); } }, icon('mic'), L('Try it', '试一试'))]
      : v.canInstall ? [h('p', null, L('This downloads whisper.cpp and its speech model once. After that it works offline.', '只需下载一次 whisper.cpp 和语音模型，之后可离线使用。')), get, job] : [h('p', null, L('Install whisper.cpp first, then check again. On a Mac:', '请先安装 whisper.cpp，再重新检查。在 Mac 上：')), h('pre', null, 'brew install whisper-cpp'), h('button.btn', { type: 'button', onclick: act(async () => { await refresh(); voicePage(); }) }, icon('refresh-cw'), L('Check again', '重新检查'))]),
    h('div.card', null, h('h2', null, L('How it behaves', '使用方式')), field(L('Language you speak', '你说的语言'), '', h('select', { onchange: e => keepVoice({ lang: e.target.value }) }, [['app', L('Same as this app', '与应用相同')], ['en', 'English'], ['zh', '中文'], ['auto', L('Guess it (less accurate)', '自动识别（准确度较低）')]].map(([id, t]) => h('option', { value: id, selected: V.lang === id }, t)))),
      box(L('Send right away', '立即发送'), L('Off: you can fix the text first.', '关闭后，你可以先修改文字。'), 'send'), box(L('Read answers aloud', '朗读回答'), L('After you ask by voice, with a voice from this PC.', '用语音提问后，使用这台电脑上的语音朗读。'), 'read'), box(L('Hands-free', '免手动'), L('Listens again after every answer. Say "stop" to end.', '每次回答后继续聆听。说“停止”即可结束。'), 'free'),
      !own && h('p.warn', null, S.voice.system === 'win32' ? L(`This PC has no ${name} voice yet, so answers cannot be read aloud. In Windows, open Settings, Time & language, Speech, then add the ${name} voice and restart the browser.`, `这台电脑还没有${name}语音，无法朗读回答。请在 Windows 的“设置”>“时间和语言”>“语音”中添加${name}语音，然后重启浏览器。`) : L(`This computer has no ${name} voice yet, so answers cannot be read aloud. Add one in the system settings.`, `这台电脑还没有${name}语音，无法朗读回答。请在系统设置中添加。`))),
    h('div.card', null, h('h2', null, L('Things you can say', '你可以这样说')), h('ul.list', null, [['“卫衣多少钱？”', '"How much is the hoodie?"', L('Asks the assistant', '向助手提问')], ['“把总结保存成文件”', '"Save the summary to a file"', L('It asks first. Press the button yourself', '它会先征求同意，按钮仍需你亲自点击')], ['“新对话”', '"New chat"', L('Starts over', '重新开始')], ['“再读一遍”', '"Read that again"', L('Repeats the last answer', '重复上一个回答')], ['“打开记忆”', '"Open memory"', L('Also: assistants, model, scam check, voice', '还有：助手、模型、诈骗检测、语音')], ['“停止”', '"Stop"', L('Turns the microphone off', '关闭麦克风')]].map(([a, b, c]) => h('li', null, h('span', null, L(b, a), h('small', null, c)))))));
}
