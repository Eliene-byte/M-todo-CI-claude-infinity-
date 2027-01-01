// src/core/router-pool.js — "esgotou? vai pra proxima; esgotou todas? cria uma ONDA NOVA" — roteador de contas.
// ONDAS: cada rodada de criacao gera um waveId; o alvo conta SO as contas daquela onda (contas antigas nao contam).
// O roteador opera somente na onda atual: quando ela toda esgota, cria uma onda nova com exatamente o tamanho do alvo.
import { Pool } from './pool.js';
import { runPool, getSharedBrowser } from '../workers/pool-worker.js';
import { createAccounts, makeGenLauncher } from './generator.js';
import * as progress from './progress.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Um passo do roteador:
 *  1) roda as contas disponiveis DA ONDA ATUAL -> ativa/rotaciona, marca esgotadas
 *  2) se a onda esgotou (ou nao existe onda), cria uma ONDA NOVA com `target` contas novas
 * @returns {Promise<{rotated:Array, generated:number, exhausted:number, available:number, waitMs:number, waveId:string|null}>}
 */
export async function routerStep({ provider = 'claude', parallel = 1, target = null, caveman = true, headless = false, log = console.log, genOpts = {}, poolOpts = {}, run = null } = {}) {
  const pool = new Pool();
  const tgt = Math.max(1, Math.min(7000, parseInt(target || pool.state.target || pool.state.total || 20, 10) || 20));
  const out = { rotated: [], generated: 0, exhausted: 0, available: 0, waitMs: 0, waveId: null };
  const wave = pool.currentWave();
  const waveId = wave ? wave.id : null;
  out.waveId = waveId;

  // 1) tenta as contas disponiveis DA ONDA ATUAL (contas antigas sem waveId ficam de fora)
  const avail = waveId ? pool.available(provider, { waveId }).filter(a => a.email) : [];
  out.available = avail.length;
  if (avail.length) {
    // barra de progresso com % da onda (visivel antes/durante o uso)
    try { log('  ' + progress.line(avail.length, avail.length, 'contas da onda disponiveis (' + (waveId || 'sem onda') + ')')); } catch {}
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
      out.rotated = await runPool(provider, parallel, { ...poolOpts, caveman, headless, waveId });
    }
    out.exhausted = out.rotated.filter(r => r && r.exhausted).length;
    const after = new Pool();
    out.available = after.available(provider, { waveId }).filter(a => a.email).length;
  }

  // 2) onda sem conta disponivel -> esgotou de verdade? cria uma ONDA NOVA do tamanho do alvo
  //    (se so ha conta em geladeira transitoria, espera esfriar em vez de criar)
  if (out.available === 0) {
    const fresh = new Pool();
    const waveTotal = waveId ? fresh.waveAccounts(waveId, provider).length : 0;
    const waveExhausted = waveId ? fresh.exhaustedAccounts(provider, { waveId }).length : 0;
    const transientOnly = waveId && waveTotal > 0 && waveExhausted < waveTotal;
    if (transientOnly) {
      const now = Date.now();
      const cools = fresh.byProvider(provider)
        .filter(a => a.waveId === waveId && a.coolUntil && Date.parse(a.coolUntil) > now)
        .map(a => Date.parse(a.coolUntil) - now);
      out.waitMs = cools.length ? Math.max(5000, Math.min(Math.min(...cools), 60 * 60 * 1000)) : 60000;
      log('  ⟳ rodada: contas da onda em geladeira/falha transitoria — aguardando ' + Math.ceil(out.waitMs / 1000) + 's para esfriar, sem gerar mais');
    } else {
      log('  ⟳ rodada: ' + (waveId ? 'onda ' + waveId + ' esgotou' : 'sem onda ativa') + ' — criando ' + tgt + ' conta(s) NOVA(S) (contas antigas nao contam)');
      // reusa o navegador app-auto se ja estiver aberto (max 2 janelas: chat + criacao)
      const sb = getSharedBrowser();
      let gen = null, launchPage = null, sharedCtx = sb && sb.context;
      if (sharedCtx && sharedCtx.pages && sharedCtx.pages().length) {
        const pg = sharedCtx.pages()[0];
        launchPage = async () => ({ page: pg, ctx: sharedCtx, bucket: 0 });
      } else {
        gen = makeGenLauncher({ headless, log: (m) => log('  ' + m) });
        launchPage = gen.launch;
      }
      try {
        await createAccounts(null, tgt, { log: (m) => log(String(m)), launchPage, newWave: true, ...genOpts });
      } catch (e) {
        log('  ! falha ao criar contas: ' + String((e && e.message) || e).slice(0, 140));
      } finally {
        if (gen) await gen.closeAll().catch(() => {});
      }
      const afterGen = new Pool();
      const nw = afterGen.currentWave();
      out.waveId = nw ? nw.id : null;
      out.generated = out.waveId ? afterGen.waveCount(out.waveId, provider) : 0;
      out.available = out.waveId ? afterGen.available(provider, { waveId: out.waveId }).filter(a => a.email).length : 0;
    }
  }
  return out;
}

/**
 * Laco continuo: rotaciona a onda atual -> esgotou? cria onda nova -> volta a rotacionar.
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
        log('  rodada ' + n + ': onda=' + (r.waveId || '-') + ' rotacionadas=' + r.rotated.length + ' esgotadas=' + r.exhausted + ' criadas=' + r.generated + ' disponiveis=' + r.available + ' (' + ((Date.now() - t0) / 1000).toFixed(0) + 's)');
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
