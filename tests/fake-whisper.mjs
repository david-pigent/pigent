// Stands in for whisper-server in the tests.
import http from 'node:http';
const arg = n => process.argv[process.argv.indexOf(n) + 1], base = arg('--request-path');
http.createServer((q, s) => { if (!q.url.startsWith(base)) return s.writeHead(404).end(); const p = []; q.on('data', c => p.push(c)).on('end', () => { const t = Buffer.concat(p).toString('latin1'), f = n => t.match(new RegExp(`name="${n}"\\r\\n\\r\\n(.*)\\r\\n`))?.[1]; s.end(JSON.stringify({ text: ` [music] hello ${f('language')} ${f('audio_ctx')}\n` })); }); }).listen(+arg('--port'), arg('--host'));
