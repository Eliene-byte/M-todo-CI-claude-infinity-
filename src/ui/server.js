import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { load } from '../core/state.js'; import { providers } from '../core/router.js';
const HERE = path.dirname(fileURLToPath(import.meta.url)); const PUBLIC = path.resolve(HERE, '..', '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
export function start(port = 4173) {
  const srv = http.createServer((req, res) => {
    const s = load();
    if (req.url === '/api/state') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ version: s.version, accounts: s.accounts, cursor: s.cursor, conversation: s.conversation, events: s.events.slice(-50), providers: providers() })); }
    if (req.url === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); const t = setInterval(() => { const st = load(); res.write('data: ' + JSON.stringify({ t: Date.now(), events: st.events.slice(-10) }) + '\n\n'); }, 2000); req.on('close', () => clearInterval(t)); return; }
    const rel = (req.url === '/' ? '/index.html' : req.url).split('?')[0];
    const file = path.join(PUBLIC, rel);
    if (file.startsWith(PUBLIC) && fs.existsSync(file) && fs.statSync(file).isFile()) { res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(file)); }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('nao encontrado');
  });
  srv.listen(port, '127.0.0.1', () => console.log('m-todo UI: http://127.0.0.1:' + port)); return srv;
}