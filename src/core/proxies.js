// src/core/proxies.js — pool de proxies por conta/IP (base do modo turbo 80/h).
// Arquivo: .m-todo/proxies.txt (1 por linha). Formatos aceitos:
//   http://user:pass@host:port   socks5://user:pass@host:port   host:port:user:pass   host:port
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.cwd(), '.m-todo', 'proxies.txt');

export function parseProxy(line) {
  const s = String(line || '').trim();
  if (!s || s.startsWith('#')) return null;
  if (/^[a-z0-9]+:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const server = u.protocol + '//' + u.host;
      const out = { server, raw: s };
      if (u.username) { out.username = decodeURIComponent(u.username); if (u.password) out.password = decodeURIComponent(u.password); }
      return out;
    } catch { return null; }
  }
  const p = s.split(':');
  if (p.length === 4) return { server: 'http://' + p[0] + ':' + p[1], username: p[2], password: p[3], raw: s };
  if (p.length === 2) return { server: 'http://' + p[0] + ':' + p[1], raw: s };
  return null;
}

export function listProxies() {
  try {
    return fs.readFileSync(FILE(), 'utf8').split(/\r?\n/).map(parseProxy).filter(Boolean);
  } catch { return []; }
}

export function addProxies(lines) {
  const cur = listProxies();
  const seen = new Set(cur.map(p => p.raw));
  const add = [];
  let invalid = 0;
  for (const l of lines) {
    const p = parseProxy(l);
    if (!p) { if (String(l || '').trim() && !String(l).trim().startsWith('#')) invalid++; continue; }
    if (!seen.has(p.raw)) { seen.add(p.raw); add.push(p.raw); }
  }
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const old = fs.existsSync(FILE()) ? fs.readFileSync(FILE(), 'utf8') : '';
  fs.writeFileSync(FILE(), (old.trim() ? old.trimEnd() + '\n' : '') + add.join('\n') + (add.length ? '\n' : ''), { mode: 0o600 });
  return { added: add.length, invalid, total: listProxies().length };
}

export function clearProxies() {
  try { fs.rmSync(FILE(), { force: true }); } catch {}
  return { total: 0 };
}

function hash(str) { let h = 0; for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0; return Math.abs(h); }

export function proxyIndexOf(key) {
  const list = listProxies();
  if (!list.length) return -1;
  return hash(String(key || '')) % list.length;
}

/** Proxy fixo da conta (hash pelo id) — usado em contextos por conta. */
export function proxyFor(key) {
  const list = listProxies();
  if (!list.length) return null;
  return list[proxyIndexOf(key)];
}

/** Proxy pelo bucket/indice (mesmo IP usado na geracao). */
export function proxyForBucket(bucket) {
  const list = listProxies();
  if (!list.length) return null;
  const b = Number.isInteger(bucket) ? ((bucket % list.length) + list.length) % list.length : 0;
  return list[b];
}

export function proxyStatus() {
  const list = listProxies();
  return { total: list.length, proxies: list.map((p, i) => ({ i, server: p.server, user: p.username || null })) };
}
