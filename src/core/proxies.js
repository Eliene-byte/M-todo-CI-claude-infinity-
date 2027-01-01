// src/core/proxies.js — pool de proxies por conta/IP (base do modo turbo 80/h).
// Arquivo: .m-todo/proxies.txt (1 por linha). Formatos aceitos:
//   http://user:pass@host:port   socks5://user:pass@host:port   host:port:user:pass   host:port
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.cwd(), '.m-todo', 'proxies.txt');
const MODE_FILE = () => path.join(process.cwd(), '.m-todo', 'proxy-mode.json');

// ---- modo ROTATIVO ("proxy infinito"): um gateway que troca o IP de saida a cada conexao ----
// Suporta placeholders no usuario/senha: {session} (estavel por bucket/conta) e {rand} (aleatorio por conexao).
// Ex.: http://user-session-{session}:pass@gateway.provider.com:7777
export function isRotating() {
  try { return !!(JSON.parse(fs.readFileSync(MODE_FILE(), 'utf8')).rotating); } catch { return false; }
}
export function setRotating(on) {
  fs.mkdirSync(path.dirname(MODE_FILE()), { recursive: true });
  const v = (on === true || on === 'on' || on === '1' || on === 'true');
  fs.writeFileSync(MODE_FILE(), JSON.stringify({ rotating: v, at: new Date().toISOString() }, null, 2));
  return { rotating: v };
}
function expandTemplate(raw, bucket = 0) {
  if (!raw) return raw;
  const token = 'b' + (Number.isInteger(bucket) ? Math.abs(bucket) : 0) + Math.random().toString(36).slice(2, 8);
  return String(raw).replace(/\{session\}/gi, 's' + (Number.isInteger(bucket) ? Math.abs(bucket) : 0)).replace(/\{rand\}/gi, token);
}
export function rotatingProxy(bucket = 0) {
  const list = listProxies();
  if (!list.length) return null;
  const base = list[(Math.abs(Number.isInteger(bucket) ? bucket : 0)) % list.length];
  if (!isRotating()) return base;
  // no modo rotativo, expande o template (sessao estavel por bucket = IP estavel por conta)
  const raw = expandTemplate(base.raw, bucket);
  return parseProxy(raw) || base;
}

export function parseProxy(line) {
  const s = String(line || '').trim();
  if (!s || s.startsWith('#')) return null;
  if (/^[a-z0-9]+:\/\//i.test(s)) {
    try {
      // aceita templates {session}/{rand} no usuario/senha (gateway rotativo)
      const safe = s.replace(/\{session\}/gi, 'sess').replace(/\{rand\}/gi, 'rand');
      const u = new URL(safe);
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

export function proxyCount() { return listProxies().length; }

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

// ---------------- geo/locale por proxy (bate timezone/idioma com o pais do proxy) ----------------
// Mapeia o servidor do proxy (host:port) para o pais detectado. Cache em .m-todo/proxies-geo.json.
const GEO_FILE = () => path.join(process.cwd(), '.m-todo', 'proxies-geo.json');
const COUNTRY_LOCALE = {
  BR: { locale: 'pt-BR', tz: 'America/Sao_Paulo' }, PT: { locale: 'pt-PT', tz: 'Europe/Lisbon' },
  US: { locale: 'en-US', tz: 'America/New_York' }, CA: { locale: 'en-CA', tz: 'America/Toronto' },
  MX: { locale: 'es-MX', tz: 'America/Mexico_City' }, AR: { locale: 'es-AR', tz: 'America/Argentina/Buenos_Aires' },
  CO: { locale: 'es-CO', tz: 'America/Bogota' }, CL: { locale: 'es-CL', tz: 'America/Santiago' },
  GB: { locale: 'en-GB', tz: 'Europe/London' }, IE: { locale: 'en-IE', tz: 'Europe/Dublin' },
  DE: { locale: 'de-DE', tz: 'Europe/Berlin' }, FR: { locale: 'fr-FR', tz: 'Europe/Paris' },
  ES: { locale: 'es-ES', tz: 'Europe/Madrid' }, IT: { locale: 'it-IT', tz: 'Europe/Rome' },
  NL: { locale: 'nl-NL', tz: 'Europe/Amsterdam' }, PL: { locale: 'pl-PL', tz: 'Europe/Warsaw' },
  SE: { locale: 'sv-SE', tz: 'Europe/Stockholm' }, CH: { locale: 'de-CH', tz: 'Europe/Zurich' },
  AT: { locale: 'de-AT', tz: 'Europe/Vienna' }, BE: { locale: 'nl-BE', tz: 'Europe/Brussels' },
  JP: { locale: 'ja-JP', tz: 'Asia/Tokyo' }, KR: { locale: 'ko-KR', tz: 'Asia/Seoul' },
  CN: { locale: 'zh-CN', tz: 'Asia/Shanghai' }, HK: { locale: 'zh-HK', tz: 'Asia/Hong_Kong' },
  TW: { locale: 'zh-TW', tz: 'Asia/Taipei' }, SG: { locale: 'en-SG', tz: 'Asia/Singapore' },
  IN: { locale: 'en-IN', tz: 'Asia/Kolkata' }, ID: { locale: 'id-ID', tz: 'Asia/Jakarta' },
  PH: { locale: 'en-PH', tz: 'Asia/Manila' }, VN: { locale: 'vi-VN', tz: 'Asia/Ho_Chi_Minh' },
  TH: { locale: 'th-TH', tz: 'Asia/Bangkok' }, TR: { locale: 'tr-TR', tz: 'Europe/Istanbul' },
  RU: { locale: 'ru-RU', tz: 'Europe/Moscow' }, UA: { locale: 'uk-UA', tz: 'Europe/Kyiv' },
  AU: { locale: 'en-AU', tz: 'Australia/Sydney' }, NZ: { locale: 'en-NZ', tz: 'Pacific/Auckland' },
  ZA: { locale: 'en-ZA', tz: 'Africa/Johannesburg' }, NG: { locale: 'en-NG', tz: 'Africa/Lagos' },
  AE: { locale: 'ar-AE', tz: 'Asia/Dubai' }, SA: { locale: 'ar-SA', tz: 'Asia/Riyadh' },
  IL: { locale: 'he-IL', tz: 'Asia/Jerusalem' }, EG: { locale: 'ar-EG', tz: 'Africa/Cairo' },
};

export function localeForCountry(cc) {
  const c = String(cc || '').toUpperCase();
  return COUNTRY_LOCALE[c] || { locale: 'en-US', tz: 'America/New_York' };
}

function readGeo() {
  try { return JSON.parse(fs.readFileSync(GEO_FILE(), 'utf8')) || {}; } catch { return {}; }
}

// ip-api do host do proxy: se for IP privado/loopback (10.x, 192.168.x...) nao tem geo -> null
function isPrivateHost(h) {
  const s = String(h || '');
  if (s === 'localhost' || s.endsWith('.local')) return true;
  if (/^127\./.test(s)) return true;
  if (/^10\./.test(s) || /^192\.168\./.test(s)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(s)) return true;
  return false;
}
function writeGeo(map) {
  try { fs.mkdirSync(path.dirname(GEO_FILE()), { recursive: true }); fs.writeFileSync(GEO_FILE(), JSON.stringify(map, null, 2)); } catch {}
}

/** Geo direto por IP/hostname via ip-api (usado para preencher .m-todo/proxies-geo.json). */
export async function detectGeoHost(host, { timeoutMs = 8000 } = {}) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch('http://ip-api.com/json/' + encodeURIComponent(host) + '?fields=status,countryCode,city,timezone,isp', { signal: ctl.signal });
    const j = await r.json();
    if (j && j.status === 'success') return { cc: j.countryCode, city: j.city, tz: j.timezone, isp: j.isp, host };
  } catch {}
  finally { clearTimeout(tm); }
  return null;
}

/**
 * Retorna { cc, locale, timezone } para o proxy. Le do .m-todo/proxies-geo.json (preenchido por
 * `m-todo proxies geo` ou automaticamente pelo host do proxy quando for IP publico).
 */
export async function geoForProxy(proxy) {
  if (!proxy || !proxy.server) return { cc: null, locale: 'pt-BR', timezone: 'America/Sao_Paulo' };
  const key = proxy.server + '|' + (proxy.username || '');
  const map = readGeo();
  let geo = map[key] || null;
  const host = (() => { try { return new URL(proxy.server).hostname; } catch { return ''; } })();
  if ((!geo || !geo.cc) && host && !isPrivateHost(host)) {
    const hit = await detectGeoHost(host).catch(() => null);
    if (hit) { geo = hit; map[key] = hit; writeGeo(map); }
  }
  if (!geo || !geo.cc) return { cc: null, locale: 'en-US', timezone: null };
  const loc = localeForCountry(geo.cc);
  return { cc: geo.cc, locale: loc.locale, timezone: geo.tz || loc.tz, city: geo.city || null, isp: geo.isp || null };
}

/** Detecta o geo de todos os proxies e grava no cache. */
export async function detectAllProxyGeo({ log = () => {} } = {}) {
  const list = listProxies();
  const map = readGeo();
  let ok = 0;
  for (const p of list) {
    const key = p.server + '|' + (p.username || '');
    const host = (() => { try { return new URL(p.server).hostname; } catch { return ''; } })();
    if (isPrivateHost(host)) { log('  ' + host + ' -> IP privado (sem geo)'); continue; }
    const hit = await detectGeoHost(host).catch(() => null);
    if (hit) { map[key] = hit; ok++; log('  ' + host + ' -> ' + hit.cc + (hit.city ? ' / ' + hit.city : '') + (hit.isp ? ' (' + hit.isp + ')' : '')); }
    else log('  ' + host + ' -> geo nao detectado (fallback en-US)');
  }
  writeGeo(map);
  return { total: list.length, detectados: ok };
}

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

/** Proxy pelo bucket/indice (mesmo IP usado na geracao). No modo rotativo, expande a sessao do bucket. */
export function proxyForBucket(bucket) {
  const list = listProxies();
  if (!list.length) return null;
  if (isRotating()) return rotatingProxy(bucket);
  const b = Number.isInteger(bucket) ? ((bucket % list.length) + list.length) % list.length : 0;
  return list[b];
}

export function proxyStatus() {
  const list = listProxies();
  const map = readGeo();
  const health = readHealth();
  const now = Date.now();
  const rotating = isRotating();
  const proxies = list.map((p, i) => {
    const key = p.server + '|' + (p.username || '');
    const g = map[key] || {};
    const h = health[key] || {};
    const cooling = h.coolUntil && h.coolUntil > now;
    return {
      i, server: p.server, user: p.username || null,
      cc: g.cc || null, city: g.city || null, isp: g.isp || null,
      locale: g.cc ? localeForCountry(g.cc).locale : null, timezone: g.tz || null,
      issued: h.issued || 0, banned: h.banned || 0, cooling, coolLeftSec: cooling ? Math.ceil((h.coolUntil - now) / 1000) : 0,
    };
  });
  // diversidade: conta quantos provedores/ASN distintos (6 proxies do mesmo provedor nao valem 6 IPs no Cloudflare)
  const isps = new Set(proxies.map(x => x.isp).filter(Boolean));
  const uniqueIps = new Set(proxies.map(x => { try { return new URL(x.server).hostname; } catch { return x.server; } }));
  return {
    total: list.length,
    rotating,
    diversity: { uniqueIps: uniqueIps.size, providers: isps.size, providersList: [...isps].slice(0, 10) },
    proxies,
  };
}

// ---------------- saude do proxy (detector de proxy queimado) ----------------
// Quando um bucket toma 403/recusa do Claude, marcamos ban e colocamos em cooldown (esfria).
// Depois do cooldown o proxy volta automaticamente; ban recorrente = proxy ruim -> remova.
const HEALTH_FILE = () => path.join(process.cwd(), '.m-todo', 'proxies-health.json');
const BAN_COOLDOWN_MS = 3 * 3600 * 1000;   // 3h de geladeira depois de um ban
const BAN_COOLDOWN_2X_MS = 12 * 3600 * 1000;// reincidencia = 12h

function readHealth() {
  try { return JSON.parse(fs.readFileSync(HEALTH_FILE(), 'utf8')) || {}; } catch { return {}; }
}
function writeHealth(map) {
  try { fs.mkdirSync(path.dirname(HEALTH_FILE()), { recursive: true }); fs.writeFileSync(HEALTH_FILE(), JSON.stringify(map, null, 2)); } catch {}
}
function healthKey(bucket) {
  const list = listProxies();
  if (!list.length || bucket === -1) return null;
  const p = list[((bucket % list.length) + list.length) % list.length];
  return p.server + '|' + (p.username || '');
}

export function recordProxyOk(bucket) {
  const k = healthKey(bucket);
  if (!k) return;
  const h = readHealth();
  const cur = h[k] || {};
  cur.issued = (cur.issued || 0) + 1;
  cur.lastOkAt = Date.now();
  // se ficou um tempo bom, reduz o contador de ban (recuperacao gradual)
  if (cur.banned && cur.lastBanAt && Date.now() - cur.lastBanAt > 12 * 3600 * 1000) cur.banned = Math.max(0, cur.banned - 1);
  h[k] = cur;
  writeHealth(h);
}

export function recordProxyBan(bucket, reason = '') {
  const k = healthKey(bucket);
  if (!k) return null;
  const h = readHealth();
  const cur = h[k] || {};
  cur.banned = (cur.banned || 0) + 1;
  cur.lastBanAt = Date.now();
  cur.reason = String(reason || '').slice(0, 160);
  cur.coolUntil = Date.now() + (cur.banned >= 2 ? BAN_COOLDOWN_2X_MS : BAN_COOLDOWN_MS);
  h[k] = cur;
  writeHealth(h);
  return { key: k, banned: cur.banned, coolUntil: cur.coolUntil, coolHours: Math.round((cur.coolUntil - Date.now()) / 3600000) };
}

/** Buckets que ainda nao estao em cooldown (podem receber a rajada inicial). */
export function freeBuckets() {
  const list = listProxies();
  const blocked = coolingBuckets();
  return list.map((_, i) => i).filter(i => !blocked.has(i));
}

/** Quais buckets estao em cooldown (nao devem receber contas novas). */
export function coolingBuckets() {
  const list = listProxies();
  const h = readHealth();
  const now = Date.now();
  const out = new Set();
  list.forEach((p, i) => {
    const cur = h[p.server + '|' + (p.username || '')];
    if (cur && cur.coolUntil && cur.coolUntil > now) out.add(i);
  });
  return out;
}
