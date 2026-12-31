// src/core/watcher.js — monitora a aba EM USO do app: se aparecer "atingiu o limite"/429/limite na tela,
// marca a conta como esgotada, troca para a proxima conta (cookie, sem fechar a aba) e CONTINUA.
// Rodado por `m-todo watch` (fica ligado). A aba e a mesma que o usuario usa — nada fecha.
import path from 'node:path';
import { Pool } from './pool.js';
import { launchPersistent } from './antidetect.js';
import { switchAccount, hasCookies } from './cookies.js';
import { attachUsageWatcher, domExhausted, checkAccountExhausted } from './usage.js';
import { settings as liteSettings } from './lite.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Liga o watcher da aba em uso.
 * @param {object} opts { log, intervalMs, provider, once, maxSwitches }
 * @returns Promise resolved when stopped (SIGINT / maxSwitches / once).
 */
export async function watchInUse({ log = (m) => console.log(String(m)), intervalMs = null, provider = 'claude', maxSwitches = Infinity, exitOnClose = true } = {}) {
  if (!intervalMs) intervalMs = liteSettings().watchIntervalMs;
  const launched = await launchPersistent(path.join(process.cwd(), '.m-todo', 'profiles', 'app'), { headless: false, log: (m) => log('  ' + m) });
  const ctx = launched.context;
  const page = ctx.pages()[0] || await ctx.newPage();
  const netWatcher = attachUsageWatcher(page);   // captura 429/402 e corpos com limite em qualquer resposta
  let stopped = false, switches = 0, busy = false;
  process.on('SIGINT', () => { stopped = true; });
  ctx.once('close', () => { stopped = true; });

  // identifica a conta ativa atual (pelo api/organizations)
  const activeAccount = async () => {
    try {
      const org = await page.evaluate(async () => {
        try { const r = await fetch('/api/organizations', { credentials: 'include' }); if (!r.ok) return null; const j = await r.json(); return (j && j[0] && j[0].uuid) || null; } catch { return null; }
      });
      if (!org) return null;
      const pool = new Pool();
      return (pool.byProvider(provider).find(a => a.email && a.org === org) || null);
    } catch { return null; }
  };

  const switchToNext = async (from, reason) => {
    const pool = new Pool();
    if (from && from.id) pool.markExhausted(from.id, String(reason || 'limite').slice(0, 120));
    const next = new Pool().available(provider).find(a => a.email && (!from || a.id !== from.id) && hasCookies(a.id));
    if (!next) { log('  ⚠ limite: nenhuma outra conta disponivel com cookie — pare por aqui'); return false; }
    const sw = await switchAccount(page, ctx, next.id, { org: next.org || null }).catch(e => ({ ok: false, reason: String((e && e.message) || e) }));
    if (!sw || !sw.ok) { log('  ⚠ limite: troca para ' + (next.email || next.id) + ' falhou (' + ((sw && sw.reason) || '?') + ')'); return false; }
    try { pool.markActive(next.id, sw.org || null); } catch {}
    switches++;
    log('  ↻ limite na conta ' + ((from && from.email) || 'atual') + ' (' + reason + ') — trocado para ' + (next.email || next.id) + ' sem fechar a aba (continuando)');
    return true;
  };

  log('  watch ligado: monitorando a aba em uso (' + (page.url() || 'about:blank') + ') · Ctrl+C para parar');
  while (!stopped && switches < maxSwitches) {
    await sleep(intervalMs);
    if (stopped) break;
    if (busy) continue;
    busy = true;
    try {
      const netHit = netWatcher && netWatcher.exhausted ? netWatcher.last() : null;
      const dom = netHit ? null : await domExhausted(page).catch(() => ({ hit: false }));
      const hit = !!(netHit || (dom && dom.hit));
      if (!hit) { busy = false; continue; }
      const from = await activeAccount();
      // confirma pelo check completo (API) antes de trocar — evita falso positivo
      let confirmed = true;
      if (from && from.org) {
        const ex = await checkAccountExhausted(page, from.org, { watcher: null }).catch(() => ({ exhausted: false }));
        confirmed = !!(ex && ex.exhausted) || !!(netHit && (netHit.s === 429 || netHit.s === 402));
      }
      if (!confirmed) { try { netWatcher.hits.length = 0; } catch {} busy = false; continue; }
      const reason = netHit ? ('http ' + netHit.s) : ((dom && dom.via) || 'limite');
      const ok = await switchToNext(from, reason);
      try { netWatcher.hits.length = 0; } catch {}
      if (!ok) { log('  watch: sem proxima conta; aguardando...'); }
      busy = false;
      if (exitOnClose === false) { /* continua */ }
    } catch (e) { busy = false; log('  watch erro: ' + String((e && e.message) || e).slice(0, 100)); }
  }
  log('  watch encerrado (' + switches + ' troca(s))');
  return { switches, stopped };
}
