// src/ui/server.js — painel + API (WARP, resiliencia, instalador)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { load } from '../core/state.js';
import { providers } from '../core/router.js';
import * as net from '../core/network.js';
import { circuitOpen, policy } from '../core/resilience.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(HERE, '..', '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

const WARP_MSI_URL = 'https://raw.githubusercontent.com/Eliene-byte/Craude-ultra/main/Cloudflare_WARP_2026.8.2115.0.msi';

async function streamMsi(res) {
  const r = await fetch(WARP_MSI_URL);
  if (!r.ok) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'msi indisponivel no Craude-ultra' })); }
  res.writeHead(200, { 'content-type': 'application/x-msi', 'cache-control': 'no-store' });
  const hash = createHash('sha256');
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(Buffer.from(value));
    res.write(value);
  }
  res.end();
  return hash.digest('hex');
}

export function start(port = 4173) {
  const srv = http.createServer(async (req, res) => {
    const s = load();
    const url = req.url.split('?')[0];

    if (url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ version: s.version, accounts: s.accounts || [], cursor: s.cursor || 0, conversation: s.conversation || null, events: (s.events || []).slice(-50), providers: providers(), owner: s.owner || null, target: s.target || null }));
    }

    if (url === '/api/warp') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ...net.summary(), msi: WARP_MSI_URL }));
    }

    if (url === '/api/resilience') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ circuitOpen: circuitOpen(), policy }));
    }

    if (url === '/installers/cloudflare-warp.msi') {
      try { await streamMsi(res); } catch (e) { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(e.message || e) })); }
      return;
    }

    if (url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const t = setInterval(() => { const st = load(); res.write('data: ' + JSON.stringify({ t: Date.now(), events: (st.events || []).slice(-10) }) + '\n\n'); }, 2000);
      req.on('close', () => clearInterval(t));
      return;
    }

    const rel = (url === '/' ? '/index.html' : url);
    const file = path.join(PUBLIC, rel);
    if ((file === PUBLIC || file.startsWith(PUBLIC + path.sep)) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(file));
    }
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('nao encontrado');
  });
  srv.listen(port, '127.0.0.1', () => console.log('m-todo UI: http://127.0.0.1:' + port));
  return srv;
}