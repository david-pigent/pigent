#!/usr/bin/env node
import { spawn } from 'node:child_process';
if (+process.versions.node.split('.')[0] < 22) { console.error('Pigent needs Node.js 22 or newer: https://nodejs.org'); process.exit(1); }
const { createServer } = await import('./src/server.mjs');
const port = Number(process.env.PORT) || 4321, server = createServer(), url = `http://127.0.0.1:${port}`;
const open = () => {
  if (process.argv.includes('--no-open')) return;
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
};
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0));
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. If Pigent is already running, open ${url}. Otherwise set another PORT.` : e.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => { console.log(`Pigent is running on this computer only: ${url}\nPress Ctrl+C to stop.`); open(); });
