// src/core/antiban.js — sistema anti-ban MULTI-CAMADA para 10 contas / 30s (~1200/h).
// A verdade: sem IP rotativo nao existe 10/30s "seguro" — o conjunto abaixo dilui o sinal ao maximo:
//  1) GATEWAY ROTATIVO OBRIGATORIO: cada conta usa uma sessao ({session}) nova no gateway (IP de saida diferente).
//     Se nao houver proxy/gateway configurado, o sistema AVISA e trava a leva em 1 conta (modo seguro).
//  2) DISTRIBUICAO: sequencia embaralhada de sessoes (0..255) por leva; nunca a mesma sessao 2x seguidas.
//  3) ESPACAMENTO: gap por IP = 21.6s (15/h) + jitter gaussiano +-35% (o pace manda por bucket/sessao).
//  4) DOMINIOS: alterna inboxzu (4 dominios) e derivados (vexno/aznivo/allasiancoeds); troca se o Claude recusar.
//  5) AQUECIMENTO: conta nova faz passeio curto no claude.ai antes do login (cfg no pool-worker).
//  6) COOKIES/SESSAO: cookie-first; cookie queimado cai fora (pool-rotation) e regenera sozinho.
//  7) BAN-STRIKES: conta banida/suspensa e marcada `banned` (nunca mais usada); proxy/sessao que toma 403/recusa entra em geladeira.
//  8) FATIA HORARIA (max 1200/h) + teto absoluto de levas (evita runaway).
//  9) 403/429 -> cooldown + backoff exponencial; nunca insiste no mesmo IP.
// 10) janela curta: no maximo metade do cap por 10 min por sessao.
// Uso: `m-todo antiban` (status) | `m-todo antiban on|off` | `m-todo antiban test` (dry-run da leva 10/30s)
import fs from 'node:fs';
import path from 'node:path';
import { listProxies, isRotating } from './proxies.js';
import * as pace from './pace.js';

const FILE = () => path.join(process.cwd(), '.m-todo', 'antiban.json');

export const TURBO = { batch: 10, windowSec: 30, perHourMax: 1200, minGapMs: 21600, jitterPct: 35, shortWindowPct: 50 };
// MODO SEGURO RAPIDO (sem gateway): ate 3 contas por ciclo de 30s, mas o pace por IP limita o total (~15/h).
export const SAFE_FAST = { batch: 3, windowSec: 30, perHourMax: 15, tabs: 1 };

export function config() {
  let c = { enabled: true, turbo: true, maxPerHour: TURBO.perHourMax, batch: TURBO.batch, windowSec: TURBO.windowSec };
  try { c = { ...c, ...(JSON.parse(fs.readFileSync(FILE(), 'utf8')) || {}) }; } catch {}
  return c;
}
export function setAntiban(patch = {}) {
  const c = { ...config(), ...patch };
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  fs.writeFileSync(FILE(), JSON.stringify(c, null, 2));
  return c;
}

/** Status do anti-ban: o que esta ativo, o que falta pra 10/30s. */
export function status() {
  const c = config();
  const px = listProxies();
  const rot = isRotating();
  const p = pace.paceStatus();
  const gatewayOk = px.length > 0 && rot;
  const ready = gatewayOk && c.enabled;
  return {
    enabled: c.enabled, turbo: c.turbo,
    gateway: { configurado: px.length > 0, rotativo: rot, oks: gatewayOk, proxies: px.length },
    pace: { hourlyCap: p.hourlyCap, perIpCap: p.perIpCap, mode: p.mode, minGapMs: p.config ? p.config.minGapMs : pace.paceConfig().minGapMs },
    camadas: ['gateway rotativo ({session})', 'sequencia embaralhada sem repetir sessao', 'gap 21.6s/IP + jitter ±35%', 'janela curta metade do cap', 'dominios inboxzu + extras', 'aquecimento de conta nova', 'cookie-first + regenera cookie', 'ban-strikes (banned fora da rotacao)', 'proxy/sessao queimado em geladeira 3h/12h', 'cooldown 429 + backoff'],
    meta: { contasPor30s: TURBO.batch, contasPorHora: TURBO.perHourMax, porSessaoPorHora: Math.ceil(TURBO.perHourMax / 256), seguroRapido: SAFE_FAST },
    prontoPara10por30s: ready,
    aviso: ready ? 'gateway rotativo ativo: leva de 10 contas a cada 30s liberada (cada conta em sessao/IP diferente)' : 'sem gateway rotativo: MODO SEGURO — 1 conta por ciclo no mesmo IP (15/h). Rode: m-todo proxies add ...{session}... ; m-todo proxies rotate on ; m-todo antiban on',
  };
}

/** Faz a distribuição da leva: 10 sessoes diferentes, embaralhadas, sem repetir. */
export function planWave(n = TURBO.batch, prev = []) {
  const seed = Array.from({ length: 256 }, (_, i) => i);
  for (let i = seed.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [seed[i], seed[j]] = [seed[j], seed[i]]; }
  // evita repetir as ultimas sessoes usadas
  const last = new Set(prev.slice(-n));
  const pick = seed.filter(b => !last.has(b)).slice(0, n);
  if (pick.length < n) pick.push(...seed.slice(0, n - pick.length));
  return pick;
}

/** dry-run: monta o plano da leva 10/30s e valida (sem browser). */
export function dryRun(n = TURBO.batch) {
  const st = status();
  const sessoes = planWave(n);
  // simulacao da leva: com gateway, 10 sessoes (1 por conta) => gap entre contas = janela/leva; sem gateway, gap = 21.6s/IP
  const gapBetween = Math.round((TURBO.windowSec * 1000) / n);
  return { ok: st.gateway.oks, leva: n, sessoes, sessoesUnicas: new Set(sessoes).size === n, janelaSegundos: TURBO.windowSec, gapEntreContasMs: gapBetween, gapPorIPMs: TURBO.minGapMs, contasPorHora: TURBO.perHourMax, status: st };
}
