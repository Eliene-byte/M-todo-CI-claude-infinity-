// src/core/failover.js — se acabar o limite DURANTE uma tarefa, continua na proxima conta como se nada tivesse acontecido.
// Fluxo: executa a tarefa (fn) na conta atual; se o sinal de limite/429/erro de cota aparecer, marca a conta como
// esgotada (geladeira), troca para a proxima conta disponivel (cookie no mesmo navegador do app) e REPETE a tarefa.
// Nada fecha aba do usuario: a troca e' por cookie dentro da aba (switchAccount).
import { Pool } from './pool.js';
import { switchAccount } from './cookies.js';
import { matchExhaustText } from './usage.js';

/** Detecta se a tarefa/erro estourou o limite (texto/HTTP/erro). */
export function isLimitFailure(err) {
  const msg = String((err && (err.message || err)) || err || '');
  if (/limit|limite|exhaust|esgot|429|too many|quota|credit|usage/i.test(msg)) return true;
  return !!matchExhaustText(msg);
}

/**
 * Executa fn(page, account) com failover automatico.
 * @param {object} page - aba compartilhada do app (nao fecha)
 * @param {object} ctx - contexto do navegador (para trocar cookies)
 * @param {Function} fn - async (page, account) => result; deve lancar/retornar erro em limite
 * @param {object} opts - { provider, log, maxTries }
 */
export async function withLimitFailover(page, ctx, fn, { provider = 'claude', log = () => {}, maxTries = 20 } = {}) {
  const tried = new Set();
  let lastErr = null;
  for (let i = 0; i < maxTries; i++) {
    const pool = new Pool();
    const avail = pool.available(provider).filter(a => a.email && !tried.has(a.id));
    if (!avail.length) break;
    const acc = avail[0];
    tried.add(acc.id);
    try {
      // troca a sessao para a conta (cookie) dentro do mesmo navegador
      if (acc.org) {
        const sw = await switchAccount(page, ctx, acc.id, { org: acc.org }).catch(() => null);
        if (!sw || !sw.ok) {
          // cookie quebrado/expirado: tenta por e-mail/janela (runAccount) e depois executa a tarefa
          log('  ↻ contingencia: conta ' + (acc.email || acc.id) + ' precisa renovar sessao — reativando por e-mail');
          const { runAccount } = await import('../workers/pool-worker.js');
          const ra = await runAccount(acc, { keepOpenOnFail: true, pace: true, caveman: false, headless: false, sharedCtx: ctx, sharedPage: page, keepOpen: true }).catch(e => ({ ok: false, error: String((e && e.message) || e) }));
          if (!ra || !ra.ok) { log('  ↻ contingencia: nao consegui reativar ' + (acc.email || acc.id) + ' (' + String((ra && ra.error) || '?').slice(0, 80) + ') — pulando'); continue; }
        }
      }
      const r = await fn(page, acc);
      if (r && r.limit) throw Object.assign(new Error('limite: ' + (r.reason || 'limite')), { limit: true });
      // verificacao de limite no uso real: conta esgotou (429/402/limite na pagina) -> troca e CONTINUA
      try {
        const { checkAccountExhausted } = await import('./usage.js');
        const org = acc.org || null;
        const ex = org ? await checkAccountExhausted(page, org, { watcher: null }).catch(() => ({ exhausted: false })) : { exhausted: false };
        if (ex.exhausted) throw Object.assign(new Error('limite (' + (ex.reason || 'limite') + ')'), { limit: true });
      } catch (e) { if (e && e.limit) throw e; }
      return { ok: true, account: acc, result: r };
    } catch (e) {
      lastErr = e;
      if (isLimitFailure(e)) {
        pool.markExhausted(acc.id, String((e && e.message) || e).slice(0, 120));
        log('  ↻ contingencia: limite na conta ' + (acc.email || acc.id) + ' — trocando para a proxima e continuando a tarefa');
        continue;
      }
      // erro nao-limite: tenta a proxima conta sem matar a atual
      log('  ↻ contingencia: falha em ' + (acc.email || acc.id) + ' (' + String((e && e.message) || e).slice(0, 80) + ') — tentando proxima conta');
      continue;
    }
  }
  return { ok: false, error: String((lastErr && lastErr.message) || lastErr || 'nenhuma conta disponivel'), tried: [...tried] };
}
