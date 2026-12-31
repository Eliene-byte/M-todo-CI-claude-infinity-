// src/core/router-pool.js — "esgotou? vai pra proxima; esgotou todas? cria mais" — roteador de contas.
// Pensado pra rodar em laco (auto-loop / daemon): decide qual conta usar agora, marca esgotadas,
// e quando nao sobra nenhuma disponivel, dispara a geracao de contas novas e volta a rotacionar.
import { Pool } from './pool.js';
import { runPool } from '../workers/pool-worker.js';
import { createAccounts, makeGenLauncher } from './generator.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Um passo do roteador:
 *  1) roda as contas disponiveis (pool.available) -> ativa/rotaciona, marca esgotadas
 *  2) se TODAS esgotaram, cria mais (createAccounts) e repete
 * @returns {Promise<{rotated:Array, generated:number, exhausted:number, available:number}>}
 */
export async function routerStep({ provider = 'claude', parallel = 1, target = null, caveman = true, headless = false, log = console.log, genOpts = {}, poolOpts = {}, run = null } = {}) {
  const pool = new Pool();
  const tgt = Math.max(1, Math.min(7000, parseInt(target || pool.state.target || pool.state.total || 20, 10) || 20));
  const out = { rotated: [], generated: 0, exhausted: 0, available: 0, waitMs: 0 };

  // 1) tenta as contas disponiveis
  let avail = pool.available(provider).filter(a => a.email);
  out.available = avail.length;
  if (avail.length) {
    if (typeof run === 'function') {
      // permite injetar um executor (testes / modo simulado)
      const p = new Pool();
      for (const acc of avail) {
        const r = await run(acc);
        out.rotated.push(r);
        if (r && r.ok) {
          if (r.name) p.setName(acc.id, r.name);
          p.markOk(acc.id);
          p.markActive(acc.id, r.org || null);
        } else if (r && r.exhausted) p.markExhausted(acc.id, r.exhaustedReason || r.reason || 'limite');
        else p.markFailed(acc.id, { soft: true, reason: r && (r.error || r.reason) });
      }
    } else {
      out.rotated = await runPool(provider, parallel, { ...poolOpts, caveman, headless });
    }
    out.exhausted = out.rotated.filter(r => r && r.exhausted).length;
    out.available = pool.available(provider).filter(a => a.email).length;
  }

  // 2) se nao sobrou nenhuma disponivel -> todas esgotaram -> cria mais
  //    MAS: se o que sobrou sao contas em geladeira/transitorio (nao esgotadas), espera esfriar em vez de criar
  const exhaustedReal = pool.exhaustedAccounts(provider).length;
  const totalReal = pool.byProvider(provider).filter(a => a.email).length;
  const transientOnly = out.available === 0 && exhaustedReal < totalReal;
  if (transientOnly) {
    // espera o menor coolUntil vencer (ou 60s) — evita loop apertado
    const now = Date.now();
    const cools = pool.byProvider(provider).filter(a => a.coolUntil && Date.parse(a.coolUntil) > now).map(a => Date.parse(a.coolUntil) - now);
    out.waitMs = cools.length ? Math.max(5000, Math.min(Math.min(...cools), 60 * 60 * 1000)) : 60000;
    log('  ⟳ rodada: contas temporariamente fora (geladeira/falha transitoria) — aguardando ' + Math.ceil(out.waitMs / 1000) + 's para esfriar, sem gerar mais');
  } else if (out.available === 0) {
    // quantas contas tem no pool (com ou sem email) e quantas vagas o alvo ainda permite
    const totalSlots = pool.byProvider(provider).length;
    const before = pool.readyCount(provider);
    const roomsToTarget = Math.max(0, tgt - totalSlots);
    const batch = roomsToTarget > 0 ? Math.min(tgt, totalSlots + roomsToTarget) : (before + 1);
    log('  ⟳ rodada: todas as contas esgotaram/indisponiveis — criando contas novas (alvo ' + batch + ', existem ' + before + ')');
    const gen = makeGenLauncher({ headless, log: (m) => log('  ' + m) });
    try {
      // gera ate o alvo (ou pelo menos 1 a mais) — o createAccounts respeita o teto anti-ban
      await createAccounts(null, Math.max(batch, before + 1), { log: (m) => log(String(m)), launchPage: gen.launch, ...genOpts });
    } catch (e) {
      log('  ! falha ao criar contas: ' + String((e && e.message) || e).slice(0, 140));
    } finally {
      await gen.closeAll().catch(() => {});
    }
    out.generated = Math.max(0, pool.readyCount(provider) - before);
    out.available = pool.available(provider).filter(a => a.email).length;
  }
  return out;
}

/**
 * Laco continuo: rotaciona -> esgotou tudo? cria mais -> volta a rotacionar.
 * Para com stop() (SIGINT, daemon stop, ou maxIterations).
 */
export function startRouter({ provider = 'claude', parallel = 1, target = null, caveman = true, headless = false, intervalMs = 0, maxIterations = Infinity, log = console.log, run = null } = {}) {
  let stopped = false;
  let n = 0;
  const runLoop = async () => {
    while (!stopped && n < maxIterations) {
      n++;
      const t0 = Date.now();
      log('  ── rodada ' + n + ' ──');
      try {
        const r = await routerStep({ provider, parallel, target, caveman, headless, log, run });
        log('  rodada ' + n + ': rotacionadas=' + r.rotated.length + ' esgotadas=' + r.exhausted + ' criadas=' + r.generated + ' disponiveis=' + r.available + ' (' + ((Date.now() - t0) / 1000).toFixed(0) + 's)');
        // sem progresso (nada rotacionado, nada criado): espera — nunca fica em loop apertado
        const noProgress = (r.rotated || []).length === 0 && !r.generated;
        const wait = Math.max(intervalMs || 0, r.waitMs || 0, noProgress ? 10000 : 0);
        if (!stopped && wait > 0) await sleep(wait);
      } catch (e) {
        log('  rodada ' + n + ' falhou: ' + String((e && e.message) || e).slice(0, 160));
        if (!stopped) await sleep(Math.min(Math.max(intervalMs, 5000), 30000));
      }
    }
  };
  const done = runLoop();
  return { stop: () => { stopped = true; }, done, get iterations() { return n; } };
}
