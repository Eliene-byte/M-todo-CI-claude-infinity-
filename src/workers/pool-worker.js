// multi-perfil: Playwright com janela VISIVEL (headless false) — tudo a vista
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { getConnector } from '../core/router.js';
import { Pool } from '../core/pool.js';
import { launchPersistent } from '../core/antidetect.js';
import { resolve as resolveCaptcha } from '../core/captcha.js';
import { newestMessage } from '../core/inbox.js';
import { paceWait } from '../core/pace.js';
import { listProxies, proxyForBucket, proxyIndexOf, recordProxyBan, recordProxyOk, coolingBuckets } from '../core/proxies.js';
import { checkAccountExhausted, attachUsageWatcher, matchBanText } from '../core/usage.js';
import { restoreCookies, saveCookiesFromContext, hasCookies, switchAccount } from '../core/cookies.js';
import { syncConversations } from '../core/conversations.js';

const require = createRequire(import.meta.url);

function profileDir(provider, id) {
  const base = path.join(process.cwd(), '.m-todo', 'profiles');
  fs.mkdirSync(base, { recursive: true });
  return path.join(base, (provider + '_' + id).replace(/[^a-z0-9_.-]/gi, '_'));
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const C = { clay: '\x1b[38;5;173m', dim: '\x1b[38;5;244m', off: '\x1b[0m', bold: '\x1b[1m' };
function step(tag, msg) { console.log(C.clay + '  │ ' + C.off + C.bold + tag + C.off + '  ' + msg); }
function warn(msg) { console.log(C.clay + '  ! ' + C.off + msg); }

export async function latestMagicLink(email, inboxUrl = 'https://inboxzu.com/mail') {
  const m = await newestMessage(email, inboxUrl).catch(() => null);
  return m && (m.link || m.code) ? { id: m.id, link: m.link, code: m.code || null } : null;
}

// pergunta sim/nao no terminal (pra confirmar antes de usar o metodo automatico)
export function confirm(question) {
  return new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(C.clay + '  ? ' + C.off + question + ' [s/N] ', a => { rl.close(); res(/^s|y/i.test(a.trim())); });
  });
}

// detecta o aviso de "gateway"/Cloudflare na pagina (o Claude mostra quando ha interceptacao)
export async function detectGateway(page) {
  const txt = await page.evaluate(() => (document.body?.innerText || '').slice(0, 2000)).catch(() => '');
  const body = String(txt || '');
  return {
    gateway: /gateway|gateway|intercept|cloudflare|warp/i.test(body) && /verific|verification|checking/i.test(body),
    text: body.slice(0, 240),
  };
}

// navegador unico do usuario (modo "app"): troca de conta dentro dele, sem fechar abas
let sharedBrowser = null;

export function getSharedBrowser() { return sharedBrowser; }
export function setSharedBrowser(b) { sharedBrowser = b; return sharedBrowser; }

// espera a janela compartilhada fechar (mantem o processo vivo para o navegador continuar aberto)
export function waitForSharedClose() {
  return new Promise((res) => {
    const ctx = sharedBrowser && sharedBrowser.context;
    if (!ctx) return res({ closed: true });
    let done = false;
    const fin = () => { if (!done) { done = true; try { sharedBrowser = null; } catch {} res({ closed: true }); } };
    ctx.once('close', fin);
    const iv = setInterval(() => { try { if (!ctx.pages || ctx.pages().length === 0) { /* mantem se ainda ha processo */ } } catch { clearInterval(iv); fin(); } }, 2000);
    iv.unref && iv.unref();
  });
}

// no navegador compartilhado: a automacao roda na ABA DE TRABALHO (page) — a aba do usuario NUNCA e' navegada nem fechada.
// So garante que a aba de trabalho esta em /chat.
async function tidyShared(ctx, page) {
  try {
    const u = page.url() || '';
    if (u && !/\/chat(\/|$|\?)/.test(u) && !/\/new(\/|$|\?)/.test(u)) {
      await page.goto('https://claude.ai/chat', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }
  } catch {}
}

export async function runAccount(account, { headless = false, ask = true, keepOpenOnFail = true, keepOpen = false, captchaTimeoutMs = 0, acceptTimeoutMs = 0, pace = true, caveman = true, cavemanTimeoutMs = 45000, name = null, sharedCtx = null, sharedPage = null, skipExhausted = true } = {}) {
  const conn = getConnector(account.provider);
  const t0 = Date.now();
  step('1/5', 'conta: ' + (account.email || account.id));

  if (account.provider === 'codex') {
    const r = await conn.switchAuth(account);
    return { id: account.id, provider: 'codex', ok: !!r?.ok, ms: Date.now() - t0, ...r };
  }

  // 0) conta ESGOTADA ainda na geladeira: nem abre browser (volta sozinha depois do cooldown)
  if (skipExhausted && account.exhausted && (!account.exhaustedUntil || Date.parse(account.exhaustedUntil) > Date.now())) {
    return { id: account.id, provider: 'claude', ok: false, skipped: true, exhausted: true, exhaustedReason: account.exhaustedReason || 'limite', ms: Date.now() - t0 };
  }

  const usingShared = !!(sharedCtx && sharedPage && !sharedPage.isClosed());
  // proxy/IP da conta: mesmo bucket usado na geracao (ou hash do id se nao tiver)
  const proxies = listProxies();
  const bucket = usingShared ? 0 : (proxies.length
    ? (Number.isInteger(account.proxyBucket) ? ((account.proxyBucket % proxies.length) + proxies.length) % proxies.length : proxyIndexOf(account.id))
    : 0);
  const accountProxy = usingShared ? null : proxyForBucket(bucket);
  let ctx, page;
  if (usingShared) {
    ctx = sharedCtx; page = sharedPage;
    step('2/5', 'trocando de conta no navegador aberto (sem fechar aba)…');
  } else {
    step('2/5', 'abrindo a aba (visivel)…' + (accountProxy ? ' · proxy ip#' + bucket + ' ' + accountProxy.server : ''));
    let launched;
    try {
      launched = await launchPersistent(profileDir('claude', account.id), { headless, log: (m) => step('2/5', m), proxy: accountProxy });
    } catch (e) {
      return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e) };
    }
    ctx = launched.context;
    page = ctx.pages()[0] || await ctx.newPage();
    if (keepOpen) { sharedBrowser = launched; try { ctx.once('close', () => { if (sharedBrowser && sharedBrowser.context === ctx) sharedBrowser = null; }); } catch {} }
  }
  // a janela nunca fecha sozinha quando keepOpen/shared (o usuario decide)
  const mayClose = !keepOpen && !usingShared;
  page.on('console', msg => { if (/gateway|cloudflare|warp/i.test(msg.text())) warn('page: ' + msg.text().slice(0, 120)); });
  // watcher de rede: captura 429/402 e mensagens de limite em qualquer resposta da API (pega o esgotado na hora)
  const usageWatcher = attachUsageWatcher(page);
  if (usageWatcher) { try { usageWatcher.hits.length = 0; } catch {} }

  try {
    // 1) tenta entrar pelos cookies salvos ANTES de qualquer e-mail (funciona mesmo com a caixa de e-mail fora)
    if (account.provider === 'claude' && hasCookies(account.id)) {
      if (usingShared) {
        // troca a sessao DENTRO do mesmo navegador/aba: limpa cookies, injeta os da conta e recarrega /chat
        step('3/5', 'trocando sessao no navegador pelos cookies salvos (sem e-mail)');
        const sw = await switchAccount(page, ctx, account.id, { log: (m) => step('3/5', m), org: account.org || null }).catch(() => null);
        if (sw && sw.ok) {
          const saved = await saveCookiesFromContext(account.id, ctx, { email: account.email, org: sw.org }).catch(() => null);
          step('5/5', 'conta ativa no navegador por cookie (org ' + String(sw.org).slice(0, 8) + '…)' + (saved && saved.ok ? ' · cookie renovado' : ''));
          // a conta pode ter esgotado o uso — confere antes de dizer que ta ok
          const ex = await checkAccountExhausted(page, sw.org, { watcher: usageWatcher }).catch(() => ({ exhausted: false }));
          if (ex.exhausted) {
            warn('conta ' + (account.email || account.id) + ' ESGOTOU (' + ex.reason + ') — vai para a geladeira e o roteador troca para a proxima');
            await tidyShared(ctx, page);
            return { id: account.id, provider: 'claude', ok: false, exhausted: true, exhaustedReason: ex.reason, org: sw.org, via: 'cookie', ms: Date.now() - t0, name: account.name || null, cookies: saved };
          }
          await tidyShared(ctx, page);
          // salva as conversas da conta (inclusive antigas) — 100% local, a cada troca de conta
          let conv = null; try { conv = await syncConversations(page, sw.org, account); } catch {}
          return { id: account.id, provider: 'claude', ok: true, org: sw.org, via: 'cookie', ms: Date.now() - t0, name: account.name || null, cookies: saved, conversations: conv };
        }
        step('3/5', 'cookie expirou — renovando por e-mail na mesma aba');
      } else {
        const restored = await restoreCookies(ctx, account.id).catch(() => 0);
        if (restored) {
          step('3/5', 'cookies salvos restaurados (' + restored + ') — tentando entrar sem e-mail');
          const ck = await conn.cookieLogin(page, { onStep: (t, m) => step('4/5', t + (m ? ' - ' + m : '')) }).catch(() => null);
          if (ck && ck.ok) {
            const saved = await saveCookiesFromContext(account.id, ctx, { email: account.email, org: ck.org }).catch(() => null);
            step('5/5', 'conta ativa por cookie (org ' + String(ck.org).slice(0, 8) + '…)' + (saved && saved.ok ? ' · cookie renovado' : ''));
            const ex = await checkAccountExhausted(page, ck.org, { watcher: usageWatcher }).catch(() => ({ exhausted: false }));
            if (ex.exhausted) {
              warn('conta ' + (account.email || account.id) + ' ESGOTOU (' + ex.reason + ') — indo para a proxima');
              if (mayClose && !keepOpenOnFail) await ctx.close().catch(() => {});
              return { id: account.id, provider: 'claude', ok: false, exhausted: true, exhaustedReason: ex.reason, org: ck.org, via: 'cookie', ms: Date.now() - t0, name: account.name || null, cookies: saved };
            }
            if (mayClose && !keepOpenOnFail) await ctx.close().catch(() => {});
            return { id: account.id, provider: 'claude', ok: true, org: ck.org, via: 'cookie', ms: Date.now() - t0, name: account.name || null, cookies: saved };
          }
          step('3/5', 'cookie expirou — renovando por e-mail');
        }
      }
    }
    if (usingShared) { try { await ctx.clearCookies(); } catch {} }

    const pre = await detectGateway(page);
    if (pre.gateway) {
      // gateway/interceptacao na rede: NAO bloqueia, so avisa e segue (metodo automatico liberado)
      warn('gateway/interceptacao detectado na rede — seguindo mesmo assim (sem bloqueio)');
    }

    // NAO espera captcha aqui: a pagina ainda esta em branco (sem captcha).
    // O captcha e tratado dentro do login, depois do clique em "Continuar com e-mail".

    // AQUECIMENTO (conta nova/recem-gerada): primeiro login so' um passeio pelo claude.ai
    // (home + /new), com pausa curta, para virar cookie de sessao antes do login pesado por e-mail.
    const warmup = account.fresh === true;
    if (warmup) {
      step('3/5', 'aquecimento: conta nova — passeio curto no claude.ai antes do login');
      try {
        await page.goto('https://claude.ai/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await sleep(1800 + Math.floor(Math.random() * 2200));
        await page.goto('https://claude.ai/new', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        await sleep(1500 + Math.floor(Math.random() * 2000));
        step('3/5', 'aquecimento concluido');
      } catch (e) { step('3/5', 'aquecimento parcial: ' + String((e && e.message) || e).slice(0, 80)); }
    }

    // ritmo anti-ban: espacamento + teto por hora POR IP antes de cada login/ativacao
    if (pace) await paceWait('login', { log: (m) => step('3/5', String(m).trim()), bucket });

    step('3/5', 'login: digitando ' + account.email + ' e enviando o link');
    const accWithName = { ...account, name: name || account.name || null };
    const r = await conn.login(page, accWithName, {
      latestMagicLink,
      captchaTimeoutMs: captchaTimeoutMs || undefined,
      acceptTimeoutMs: acceptTimeoutMs || undefined,
      caveman, cavemanTimeoutMs,
      onStep: (t, m) => step('4/5', t + (m ? ' - ' + m : '')),
    });
    let ckSaved = null;
    if (r.ok) ckSaved = await saveCookiesFromContext(account.id, ctx, { email: account.email, org: r.org }).catch(() => null);
    // saude do proxy: sucesso renova confianca; bloqueio/recusa do Claude marca o IP como queimado (cooldown)
    if (proxies.length && !usingShared) {
      if (r.ok) recordProxyOk(bucket);
      else if (/recusado|403|bloquei|cloudflare|challenge|acesso negado|forbidden|expirado/i.test(String(r.error || ''))) {
        const ban = recordProxyBan(bucket, r.error);
        if (ban) warn('proxy ip#' + bucket + ' marcado como queimado (' + ban.banned + 'x) — geladeira por ' + ban.coolHours + 'h');
      }
    }
    // BANIDO/SUSPENSO? (diferente de limite): marca banned e nao usa mais
    if (r.ok) {
      const bodyTxt = await page.evaluate(() => (document.body?.innerText || '').slice(0, 4000)).catch(() => '');
      const banHit = matchBanText(bodyTxt);
      if (banHit) {
        warn('CONTA BANIDA/SUSPENSA: ' + (account.email || account.id) + ' — ' + banHit.slice(0, 100));
        if (mayClose) await ctx.close().catch(() => {});
        return { id: account.id, provider: 'claude', ok: false, banned: true, error: 'conta banida: ' + banHit.slice(0, 120), org: r.org };
      }
    }
    // confere se a conta esgotou o uso (limite do Claude) antes de considerar ativa
    let ex = { exhausted: false };
    if (r.ok) ex = await checkAccountExhausted(page, r.org, { watcher: usageWatcher }).catch(() => ({ exhausted: false }));
    step('5/5', r.ok ? (ex.exhausted ? 'conta ESGOTOU (limite) — vai para a geladeira' : 'conta ativa (org ' + String(r.org).slice(0, 8) + '…)' + (r.name ? ' · nome ' + r.name : '') + (r.caveman ? ' · caveman ' + (r.caveman.ok ? 'on' : 'off') : '') + (ckSaved && ckSaved.ok ? ' · cookie salvo (' + ckSaved.count + ')' : '')) : 'nao ativou');
    if (ex.exhausted) warn('ESGOTOU ' + (account.email || account.id) + ' (' + (ex.reason || 'limite') + ') — trocando para a proxima conta');
    if (usingShared && r.ok) await tidyShared(ctx, page);
    // salva as conversas da conta (inclusive antigas) — 100% local, a cada troca de conta
    let conv = null;
    if (r.ok) { try { conv = await syncConversations(page, r.org, account); } catch {} }
    if (mayClose && (r.ok && !keepOpen || !keepOpenOnFail)) await ctx.close().catch(() => {});
    return { id: account.id, provider: 'claude', ok: !!r.ok && !ex.exhausted, exhausted: !!ex.exhausted, exhaustedReason: ex.reason || null, org: r.org, ms: Date.now() - t0, linkId: r.linkId, name: r.name || accWithName.name, caveman: r.caveman || null, cookies: ckSaved, conversations: conv, warmed: warmup };
  } catch (e) {
    warn('falhou: ' + String(e.message || e).slice(0, 120));
    if (proxies.length && !usingShared && /recusado|403|bloquei|cloudflare|challenge|acesso negado|forbidden/i.test(String(e.message || e))) {
      const ban = recordProxyBan(bucket, String(e.message || e));
      if (ban) warn('proxy ip#' + bucket + ' marcado como queimado (' + ban.banned + 'x) — geladeira por ' + ban.coolHours + 'h');
    }
    if (usingShared || keepOpen || keepOpenOnFail) {
      warn('a janela continua aberta para voce ver/continuar (nao fecha sozinha)');
      return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e), windowKept: true };
    }
    await ctx.close().catch(() => {});
    return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e) };
  }
  // NOTA: sem finally { ctx.close() } — a janela nao fecha do nada.
}

/**
 * Executa uma TAREFA no navegador do app com contingencia automatica:
 * se o limite acabar no meio, marca a conta, troca para a proxima e REPETE a tarefa (sem parar).
 * @param {Function} fn async (page, account) => any  (lanca/retorna {limit:true} quando estourar limite)
 */
export async function runTaskWithFailover(fn, { provider = 'claude', log = (m) => step('task', String(m).trim()), maxTries = 20, prompt = null, resume = true } = {}) {
  const { withLimitFailover } = await import('../core/failover.js');
  // reaproveita o navegador do app se ja estiver aberto (economia de RAM em notebook fraco)
  let launched = sharedBrowser;
  if (!launched || !launched.context || launched.context.pages().length === 0) {
    launched = await launchPersistent(path.join(process.cwd(), '.m-todo', 'profiles', 'app'), { headless: false, log: () => {} });
    sharedBrowser = launched;
  }
  const ctx = launched.context;
  const page = ctx.pages()[0] || await ctx.newPage();
  const res = await withLimitFailover(page, ctx, fn, { provider, log, maxTries, prompt, resume });
  return { ...res, ctx, page };
}

export async function runPool(provider, parallel = 1, opts = {}) {
  const pool = new Pool();
  // so usa contas disponiveis (pula as ESGOTADAS que ainda estao na geladeira).
  // opts.waveId: opera SO nas contas daquela onda (contas antigas ignoradas).
  let accounts = pool.available(provider).filter(a => a.email);
  if (opts.waveId) accounts = accounts.filter(a => a.waveId === opts.waveId);
  if (!accounts.length) { warn('nenhuma conta disponivel' + (opts.waveId ? ' na onda ' + opts.waveId : '') + ' — rode m-todo gen para criar contas novas'); return []; }
  const results = [];
  let idx = 0;
  // modo padrao (claude): UM navegador visivel que troca de conta por cookie, sem fechar abas.
  // Cada conta continua no navegador; o historico/conversas ficam na conta no servidor.
  const shared = provider === 'claude' && opts.sharedBrowser !== false;
  let sharedCtx = opts.sharedCtx || null, sharedPage = opts.sharedPage || null;
  if (shared && !sharedCtx) {
    // usa o primeiro proxy fora da geladeira (se todos estiverem, usa o primeiro mesmo)
    let appProxy = null;
    if (opts.proxy !== undefined) appProxy = opts.proxy;
    else {
      const px = listProxies();
      const blocked = new Set([...coolingBuckets()]);
      appProxy = px.find((_, i) => !blocked.has(i)) || px[0] || null;
    }
    const launched = await launchPersistent(path.join(process.cwd(), '.m-todo', 'profiles', 'app-auto'), { headless: opts.headless === true, log: (m) => step('2/5', m), proxy: appProxy });
    sharedCtx = launched.context;
    // NAO usa a aba do usuario: abre uma aba propria da automacao (a aba que o usuario esta vendo fica intacta)
    sharedPage = opts.sharedPage || await sharedCtx.newPage();
    sharedPage.on('console', (msg) => { if (/gateway|cloudflare|warp/i.test(msg.text())) warn('page: ' + msg.text().slice(0, 120)); });
    sharedBrowser = launched;
    const onClose = () => { if (sharedBrowser && sharedBrowser.context === sharedCtx) sharedBrowser = null; };
    try { sharedCtx.once('close', onClose); } catch {}
  } else if (shared && sharedCtx && !sharedPage) {
    sharedPage = await sharedCtx.newPage();
  }
  async function worker() {
    while (idx < accounts.length) {
      const acc = accounts[idx++];
      const r = await runAccount(acc, {
        headless: false, ...opts,
        ...(shared ? { sharedCtx, sharedPage, keepOpen: true } : {}),
      }).catch(e => ({ id: acc.id, ok: false, error: String((e && e.message) || e) }));
      results.push(r);
      if (r && r.ok) {
        if (r.name) pool.setName(acc.id, r.name);
        if (acc.fresh) pool.markWarmed(acc.id);
        pool.markOk(acc.id);
        pool.markActive(acc.id, r.org || null);
        // se o runAccount detectou esgotamento mesmo entrando, marca esgotada
        if (r.exhausted) pool.markExhausted(acc.id, r.exhaustedReason || 'limite');
      } else if (r && r.banned) {
        pool.markBanned(acc.id, r.error || 'banido');
        warn('conta ' + (acc.email || acc.id) + ' BANIDA — removida da rotacao');
      } else if (r && r.exhausted) {
        pool.markExhausted(acc.id, r.exhaustedReason || 'limite');
        warn('conta ' + (acc.email || acc.id) + ' marcada como ESGOTADA — rotacao vai pular ela');
      } else {
        // falha transitoria: NAO joga a conta pra "failed" de vez; guarda motivo e conta 3x -> geladeira 15min
        pool.markFailed(acc.id, { soft: true, reason: (r && (r.error || r.reason)) || 'falha' });
        warn('falha transitoria em ' + (acc.email || acc.id) + ' (cookie preservado)' + (r && r.windowKept ? ' — janela mantida' : ''));
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, accounts.length) }, worker));
  return results;
}

if (process.argv[1] && process.argv[1].endsWith('pool-worker.js')) {
  const prov = process.argv[2] || 'claude';
  const par = Number(process.argv[3] || 1);
  runPool(prov, par).then(r => { console.log(JSON.stringify(r, null, 2)); process.exit(0); });
}
