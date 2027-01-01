// src/core/pace.js — ritmo anti-ban por IP com suporte a turbo multi-proxy.
// Regras:
//  - Sem proxies: teto real de 15/h padrao (maximo absoluto 20/h) — um IP so.
//  - Com proxies (.m-todo/proxies.txt): cada IP tem seu proprio teto (padrao 12/h, max 15/h)
//    e o teto global = N_proxies * cap_por_IP. Ex.: 6 proxies * 14 = 84/h (da pra 80/h).
//  - Sempre: janela curta (metade do cap por IP a cada 10 min), espacamento minimo + jitter ±15%.
//  - Cada evento guarda o bucket (indice do proxy) para o teto ser contado POR IP.
// Config em .m-todo/pace.json · eventos em memoria+disco (poda > 2h).
import fs from 'node:fs';
import path from 'node:path';
import { listProxies, coolingBuckets, proxyCount, isRotating } from './proxies.js';

export const HARD_MAX_PER_HOUR = 20;        // teto sem proxy (1 IP)
export const DEFAULT_PER_HOUR = 15;
export const PER_IP_HARD_MAX = 15;          // teto por IP mesmo com proxies
export const PER_IP_DEFAULT = 12;           // cap por IP implicito quando pede turbo
export const ABSOLUTE_MAX_PER_HOUR = 100000;   // teto absoluto (modo rotativo/gateway); sem proxy continua 20/h

const HOME = () => path.join(process.cwd(), '.m-todo');
const FILE = () => path.join(HOME(), 'pace.json');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export function maxAllowedRate() {
  const p = proxyCount();
  if (!p) return HARD_MAX_PER_HOUR;
  if (isRotating()) return ABSOLUTE_MAX_PER_HOUR;   // gateway rotativo: IP muda a cada conexao -> teto vira o global
  return Math.min(ABSOLUTE_MAX_PER_HOUR, p * PER_IP_HARD_MAX);
}

/**
 * Maximo de contas por minuto respeitando o teto duro por IP (15/h por IP).
 * Sem proxy: 20/h = 0.33/min. Com N proxies: N*15/h. O demandado e' limitado a esse teto.
 */
export function maxRatePerMinute(wantPerMin = null) {
  const p = proxyCount();
  const hardPerMin = (p ? Math.min(ABSOLUTE_MAX_PER_HOUR, p * PER_IP_HARD_MAX) : HARD_MAX_PER_HOUR) / 60;
  const want = Number(wantPerMin);
  const picked = Number.isFinite(want) && want > 0 ? Math.min(want, hardPerMin) : hardPerMin;
  return {
    maxPerMinHard: Math.round(hardPerMin * 1000) / 1000,
    wanted: Number.isFinite(want) && want > 0 ? want : null,
    picked: Math.round(picked * 1000) / 1000,
    perHour: Math.round(picked * 60 * 100) / 100,
    hourlyCap: Math.round(picked * 60),
    proxies: p,
    perIpCap: perIpCap(Math.round(picked * 60), p),
    secondsBetween: picked > 0 ? Math.round(60 / picked) : null,
    clamped: Number.isFinite(want) && want > hardPerMin,
    note: p ? 'cada IP fica <= 15/h; adicione mais proxies para passar de ' + Math.round(hardPerMin * 1000) / 1000 + '/min' : 'sem proxy o maximo e 20/h (0.33/min) — adicione proxies',
  };
}

export function clampRate(n) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_PER_HOUR;
  return Math.max(1, Math.min(maxAllowedRate(), v));
}

function normEvent(e, p) {
  let b = Number.isInteger(e.bucket) ? e.bucket : 0;
  if (p === 0) b = 0;
  else if (b !== -1 && (b < 0 || b >= p)) b = 0;
  return { t: e.t, kind: e.kind || '', bucket: b };
}

function read() {
  const p = proxyCount();
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    const cap = clampRate(j.hourlyCap || DEFAULT_PER_HOUR);
    const events = (Array.isArray(j.events) ? j.events : []).filter(e => e && Number.isFinite(e.t)).map(e => normEvent(e, p));
    return { hourlyCap: cap, requestedCap: Number.isFinite(j.requestedCap) ? j.requestedCap : cap, events };
  } catch {
    return { hourlyCap: clampRate(DEFAULT_PER_HOUR), requestedCap: DEFAULT_PER_HOUR, events: [] };
  }
}

function write(st) {
  try {
    fs.mkdirSync(HOME(), { recursive: true });
    const now = Date.now();
    st.events = st.events.filter(e => now - e.t < 2 * HOUR).slice(-5000);
    fs.writeFileSync(FILE(), JSON.stringify(st, null, 2));
  } catch {}
}

// cap por bucket (IP) dado o cap global e a quantidade de proxies
export function perIpCap(cap, p = proxyCount()) {
  if (!p) return cap;
  if (isRotating()) return cap;   // rotativo: sem teto por bucket (cada conexao = IP novo)
  return Math.max(1, Math.min(PER_IP_HARD_MAX, Math.ceil(cap / p)));
}

// MODO SEGURO (anti-ban maximo): jitter maior, gap maior, cooldowns mais longos, teto por IP mais baixo.
// Ativado por padrao (seguro = true); o modo turbo/rotativo usa --fast (ou MTODO_FAST=1) para desligar.
export function gentleMode() {
  const env = (process.env.MTODO_FAST || '').trim().toLowerCase();
  if (env === '1' || env === 'true') return false;
  try { const j = JSON.parse(fs.readFileSync(path.join(HOME(), 'fast.json'), 'utf8')); if (j && j.fast === true) return false; } catch {}
  return true;
}
export function setGentle(on) {
  fs.mkdirSync(HOME(), { recursive: true });
  fs.writeFileSync(path.join(HOME(), 'fast.json'), JSON.stringify({ fast: !on, at: new Date().toISOString() }));
  return { gentle: !!on };
}

function gapFor(bucketCap) {
  if (!gentleMode() && isRotating()) return 250;   // rotativo rapido: 0,25s entre acoes (o gateway troca o IP)
  if (gentleMode()) {
    // seguro: 9% do intervalo medio, piso de 12s por IP (ex.: 15/h => 21.6s entre contas)
    return Math.max(12 * 1000, Math.round((HOUR / Math.max(1, bucketCap)) * 0.09));
  }
  // espacamento base por IP: 4% do intervalo medio, piso de 6s (rapido). Jitter aplicado na hora de esperar.
  return Math.max(6 * 1000, Math.round((HOUR / Math.max(1, bucketCap)) * 0.04));
}

// jitter: seguro = gaussiano +-35% no gap e +-25% no restante; turbo = +-15%
function jitterFor() {
  if (!gentleMode()) return 1 + (Math.random() * 0.3 - 0.15);
  const g = (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; // ~[-1,1] pico no centro
  return 1 + g * 0.35;
}
function shortWindowCapFor(bic) {
  // seguro: janela curta mais apertada (metade do cap a cada 10 min) → evita rajadas
  if (gentleMode()) return Math.max(2, Math.floor(bic * 0.5));
  return Math.max(2, Math.ceil(bic * 0.75));
}

export function paceConfig() {
  const st = read();
  const p = proxyCount();
  const bic = perIpCap(st.hourlyCap, p);
  return {
    hourlyCap: st.hourlyCap,
    maxAllowed: maxAllowedRate(),
    mode: isRotating() && p ? 'rotating-proxy' : (p ? 'turbo-proxies' : 'single-ip'),
    proxies: p,
    perIpCap: bic,
    perIpHardMax: PER_IP_HARD_MAX,
    minGapMs: gapFor(bic),
    shortWindowCap: shortWindowCapFor(bic),
  };
}

export function setRate(n, { requestedRaw = null } = {}) {
  const raw = parseInt(n, 10);
  const p = proxyCount();
  const max = maxAllowedRate();
  const cap = clampRate(raw);
  const st = read();
  st.hourlyCap = cap;
  st.requestedCap = Number.isFinite(raw) ? raw : cap;
  write(st);
  let clamped = null;
  if (Number.isFinite(raw) && raw > max) {
    clamped = p
      ? 'teto por IP ' + PER_IP_HARD_MAX + '/h x ' + p + ' proxies = ' + max + '/h (adicione mais proxies para subir)'
      : 'sem proxies o teto anti-ban e ' + HARD_MAX_PER_HOUR + '/h — adicione proxies (m-todo proxies add) para chegar a 80/h';
  }
  return {
    ok: true, hourlyCap: cap, requested: Number.isFinite(raw) ? raw : null, clamped,
    maxAllowed: max, proxies: p, perIpCap: perIpCap(cap, p), mode: isRotating() && p ? 'rotating-proxy' : (p ? 'turbo-proxies' : 'single-ip'),
    minGapMs: gapFor(perIpCap(cap, p)),
  };
}

// espera (ms) para liberar o bucket informado
function waitForBucket(st, cap, p, bucket, now, minGap) {
  const rotating = isRotating() && p > 0;
  const bic = rotating ? cap : perIpCap(cap, p);
  const shortCap = shortWindowCapFor(bic);
  // rotativo: o teto e' GLOBAL (o gateway troca o IP a cada conexao), entao conta todos os eventos
  const mine = st.events.filter(e => (rotating || p === 0 ? true : e.bucket === bucket)).filter(e => now - e.t < HOUR).sort((a, b) => a.t - b.t);
  const inShort = mine.filter(e => now - e.t < 10 * MINUTE);
  let wait = 0;
  let why = '';
  if (mine.length >= bic) {
    wait = Math.max(wait, mine[mine.length - bic].t + HOUR - now + 1000);
    why = 'teto de ' + bic + '/hora por IP atingido (aguardando janela de 1h)';
  }
  if (inShort.length >= shortCap) {
    wait = Math.max(wait, inShort[inShort.length - shortCap].t + 10 * MINUTE - now + 1000);
    why = 'janela curta: ' + shortCap + ' acoes a cada 10 min por IP';
  }
  const last = mine[mine.length - 1];
  if (last) {
    const base = Math.max(gapFor(bic), minGap || 0);
    const jitter = jitterFor();
    const need = last.t + Math.round(base * jitter) - now;
    if (need > wait) { wait = need; why = 'espacamento minimo entre contas'; }
  }
  return { wait: Math.max(0, wait), why };
}

export function paceStatus(now = Date.now()) {
  const st = read();
  const cap = st.hourlyCap;
  const p = proxyCount();
  const bic = perIpCap(cap, p);
  const buckets = p > 0 ? Array.from({ length: p }, (_, i) => i) : [0];
  const usage = buckets.map(b => {
    const mine = st.events.filter(e => (p === 0 ? true : e.bucket === b) && now - e.t < HOUR);
    return { bucket: b, usedLastHour: mine.length, remaining: Math.max(0, bic - mine.length), nextSlotInSec: Math.ceil(waitForBucket(st, cap, p, b, now, 0).wait / 1000) };
  });
  const best = usage.slice().sort((a, b) => a.nextSlotInSec - b.nextSlotInSec || a.usedLastHour - b.usedLastHour)[0] || { nextSlotInSec: 0 };
  const nextMs = Math.max(0, (best.nextSlotInSec || 0) * 1000);
  const inHour = st.events.filter(e => now - e.t < HOUR);
  return {
    hourlyCap: cap,
    maxAllowed: maxAllowedRate(),
    mode: isRotating() && p ? 'rotating-proxy' : (p ? 'turbo-proxies' : 'single-ip'),
    proxies: p,
    perIpCap: bic,
    usedLastHour: inHour.length,
    usedLast10Min: inHour.filter(e => now - e.t < 10 * MINUTE).length,
    shortWindowCap: shortWindowCapFor(bic),
    remainingThisHour: Math.max(0, cap - inHour.length),
    nextSlotInMs: Math.round(nextMs),
    nextSlotInSec: Math.ceil(nextMs / 1000),
    buckets: usage,
  };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// serializa chamadas concorrentes (parallel>1) para nao furar o teto
let chain = Promise.resolve();

/**
 * Espera ate haver vaga no ritmo seguro e RESERVA a vaga (registra o evento no momento da liberacao).
 * kind: 'gen' (disparo de magic link) | 'login' (entrada/ativacao) — ambos contam no mesmo teto.
 * bucket: indice do proxy/IP (null = escolhe o IP com vaga mais cedo).
 * @returns {Promise<{bucket:number, at:number}>}
 */
export function paceWait(kind = 'gen', { log = () => {}, minGap = null, bucket = null } = {}) {
  const run = async () => {
    let lastLogged = 0;
    for (;;) {
      const st = read();
      const p = proxyCount();
      const cap = st.hourlyCap;
      const now = Date.now();
      const candidates0 = p > 0 ? Array.from({ length: p }, (_, i) => i) : [0];
      // proxies queimados (em cooldown) nao recebem conta nova; se TODOS estiverem em cooldown, volta a usar todos
      const blocked = p > 0 ? coolingBuckets() : new Set();
      let candidates = candidates0.filter(b => !blocked.has(b));
      if (!candidates.length) candidates = candidates0;
      let chosen = null;
      if (Number.isInteger(bucket)) {
        chosen = bucket;
        if (p > 0 && chosen !== -1) chosen = ((chosen % p) + p) % p;
        if (p === 0) chosen = 0;
        if (blocked.has(chosen)) chosen = candidates[0];
      } else if (isRotating() && p > 0) {
        // rotativo: escolhe um bucket aleatorio (cada bucket = sessao/IP diferente no gateway)
        chosen = Math.floor(Math.random() * 256);
      } else if (p > 0) {
        let bestW = Infinity, bestUsed = Infinity;
        for (const b of candidates) {
          const w = waitForBucket(st, cap, p, b, now, minGap).wait;
          const used = st.events.filter(e => e.bucket === b && now - e.t < HOUR).length;
          if (w < bestW - 500 || (Math.abs(w - bestW) <= 500 && used < bestUsed)) { bestW = w; bestUsed = used; chosen = b; }
        }
      } else chosen = 0;
      const { wait, why } = waitForBucket(st, cap, p, chosen, now, minGap);
      if (wait <= 0) {
        st.events.push({ t: Date.now(), kind, bucket: chosen });
        write(st);
        return { bucket: chosen, at: Date.now() };
      }
      if (why && Date.now() - lastLogged > 20000) {
        lastLogged = Date.now();
        log('  ⏳ ritmo anti-ban: ' + why + ' — proxima conta em ' + Math.ceil(wait / 1000) + 's (' + kind + (p > 0 ? ' · ip#' + chosen : '') + ')');
      }
      await sleep(Math.min(wait, 5000));
    }
  };
  const p = chain.then(run);
  chain = p.catch(() => {});
  return p;
}

// registra uma acao manual (ex.: login avulso sem passar por paceWait)
export function paceRecord(kind = 'manual', bucket = 0) {
  const st = read();
  st.events.push({ t: Date.now(), kind, bucket: Number.isInteger(bucket) ? bucket : 0 });
  write(st);
  return paceStatus();
}
