// src/core/pace.js — ritmo seguro (anti-ban) entre acoes de conta no Claude.
// Rápido por conta, mas com teto real: nunca deixa fazer 100 contas em 30 min.
// Teto padrao: 15 acoes/hora (maximo absoluto 20/h). Janela curta: no maximo ceil(cap/2) a cada 10 min.
// Dentro do teto o fluxo e rapido (gap curto ~36s + jitter); ao bater o teto, espera a janela virar.
// Config em .m-todo/pace.json · eventos em memoria+disco (poda > 2h).
import fs from 'node:fs';
import path from 'node:path';

export const HARD_MAX_PER_HOUR = 20;
export const DEFAULT_PER_HOUR = 15;

const HOME = () => path.join(process.cwd(), '.m-todo');
const FILE = () => path.join(HOME(), 'pace.json');
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function read() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE(), 'utf8'));
    return { hourlyCap: clampRate(j.hourlyCap), events: Array.isArray(j.events) ? j.events.filter(e => e && Number.isFinite(e.t)) : [] };
  } catch {
    return { hourlyCap: DEFAULT_PER_HOUR, events: [] };
  }
}

function write(st) {
  try {
    fs.mkdirSync(HOME(), { recursive: true });
    const now = Date.now();
    st.events = st.events.filter(e => now - e.t < 2 * HOUR).slice(-500);
    fs.writeFileSync(FILE(), JSON.stringify(st, null, 2));
  } catch {}
}

export function clampRate(n) {
  const v = parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return DEFAULT_PER_HOUR;
  return Math.max(1, Math.min(HARD_MAX_PER_HOUR, v));
}

export function paceConfig() {
  const st = read();
  return { hourlyCap: st.hourlyCap, maxAllowed: HARD_MAX_PER_HOUR, minGapMs: gapFor(st.hourlyCap), shortWindowCap: Math.max(2, Math.ceil(st.hourlyCap / 2)) };
}

function gapFor(cap) {
  // espacamento base: 15% do intervalo medio, com piso de 20s. Jitter aplicado na hora de esperar.
  return Math.max(20 * 1000, Math.round((HOUR / cap) * 0.15));
}

export function setRate(n) {
  const raw = parseInt(n, 10);
  const cap = clampRate(raw);
  const st = read();
  st.hourlyCap = cap;
  write(st);
  return { ok: true, hourlyCap: cap, requested: Number.isFinite(raw) ? raw : null, clamped: Number.isFinite(raw) && raw > HARD_MAX_PER_HOUR ? 'teto anti-ban: maximo ' + HARD_MAX_PER_HOUR + '/h' : null };
}

export function paceStatus(now = Date.now()) {
  const st = read();
  const cap = st.hourlyCap;
  const inHour = st.events.filter(e => now - e.t < HOUR).sort((a, b) => a.t - b.t);
  const inShort = inHour.filter(e => now - e.t < 10 * MINUTE);
  const shortCap = Math.max(2, Math.ceil(cap / 2));
  let waitMs = 0;
  if (inHour.length >= cap) waitMs = Math.max(waitMs, inHour[inHour.length - cap].t + HOUR - now);
  if (inShort.length >= shortCap) waitMs = Math.max(waitMs, inShort[inShort.length - shortCap].t + 10 * MINUTE - now);
  const last = inHour[inHour.length - 1];
  if (last) waitMs = Math.max(waitMs, last.t + gapFor(cap) - now);
  return {
    hourlyCap: cap,
    maxAllowed: HARD_MAX_PER_HOUR,
    usedLastHour: inHour.length,
    usedLast10Min: inShort.length,
    shortWindowCap: shortCap,
    remainingThisHour: Math.max(0, cap - inHour.length),
    nextSlotInMs: Math.max(0, Math.round(waitMs)),
    nextSlotInSec: Math.max(0, Math.round(waitMs / 1000)),
  };
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// serializa chamadas concorrentes (parallel>1) para nao furar o teto
let chain = Promise.resolve();

/**
 * Espera ate haver vaga no ritmo seguro e RESERVA a vaga (registra o evento no momento da liberacao).
 * kind: 'gen' (disparo de magic link) | 'login' (entrada/ativacao) — ambos contam no mesmo teto.
 */
export function paceWait(kind = 'gen', { log = () => {}, minGap = null } = {}) {
  const run = async () => {
    let lastLogged = 0;
    for (;;) {
      const st = read();
      const cap = st.hourlyCap;
      const now = Date.now();
      const inHour = st.events.filter(e => now - e.t < HOUR).sort((a, b) => a.t - b.t);
      const inShort = inHour.filter(e => now - e.t < 10 * MINUTE);
      const shortCap = Math.max(2, Math.ceil(cap / 2));
      let wait = 0;
      let why = '';
      if (inHour.length >= cap) {
        wait = Math.max(wait, inHour[inHour.length - cap].t + HOUR - now + 1000);
        why = 'teto de ' + cap + '/hora atingido (aguardando janela de 1h)';
      }
      if (inShort.length >= shortCap) {
        wait = Math.max(wait, inShort[inShort.length - shortCap].t + 10 * MINUTE - now + 1000);
        why = 'janela curta: ' + shortCap + ' acoes a cada 10 min';
      }
      const last = inHour[inHour.length - 1];
      if (last) {
        const base = Math.max(gapFor(cap), minGap || 0);
        const jitter = 1 + (Math.random() * 0.3 - 0.15); // ±15%
        const need = last.t + Math.round(base * jitter) - now;
        if (need > wait) { wait = need; why = 'espacamento minimo entre contas'; }
      }
      if (wait <= 0) {
        st.events.push({ t: Date.now(), kind });
        write(st);
        return 0;
      }
      if (why && Date.now() - lastLogged > 20000) {
        lastLogged = Date.now();
        log('  ⏳ ritmo anti-ban: ' + why + ' — proxima conta em ' + Math.ceil(wait / 1000) + 's (' + kind + ')');
      }
      await sleep(Math.min(wait, 5000));
    }
  };
  const p = chain.then(run);
  chain = p.catch(() => {});
  return p;
}

// registra uma acao manual (ex.: login avulso sem passar por paceWait)
export function paceRecord(kind = 'manual') {
  const st = read();
  st.events.push({ t: Date.now(), kind });
  write(st);
  return paceStatus();
}
