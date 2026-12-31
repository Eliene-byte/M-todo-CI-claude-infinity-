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
import { restoreCookies, saveCookiesFromContext, hasCookies } from '../core/cookies.js';

const require = createRequire(import.meta.url);

function profileDir(provider, id) {
  const base = path.join(process.cwd(), '.m-todo', 'profiles');
  fs.mkdirSync(base, { recursive: true });
  return path.join(base, (provider + '_' + id).replace(/[^a-z0-9_.-]/gi, '_'));
}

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

export async function runAccount(account, { headless = false, ask = true, keepOpenOnFail = true, captchaTimeoutMs = 0, acceptTimeoutMs = 0, pace = true, caveman = true, cavemanTimeoutMs = 45000, name = null } = {}) {
  const conn = getConnector(account.provider);
  const t0 = Date.now();
  step('1/5', 'conta: ' + (account.email || account.id));

  if (account.provider === 'codex') {
    const r = await conn.switchAuth(account);
    return { id: account.id, provider: 'codex', ok: !!r?.ok, ms: Date.now() - t0, ...r };
  }

  step('2/5', 'abrindo a aba (visivel)…');
  let launched;
  try {
    launched = await launchPersistent(profileDir('claude', account.id), { headless, log: (m) => step('2/5', m) });
  } catch (e) {
    return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e) };
  }
  const ctx = launched.context;
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('console', msg => { if (/gateway|cloudflare|warp/i.test(msg.text())) warn('page: ' + msg.text().slice(0, 120)); });

  try {
    // 1) tenta entrar pelos cookies salvos ANTES de qualquer e-mail (funciona mesmo com a caixa de e-mail fora)
    if (account.provider === 'claude' && hasCookies(account.id)) {
      const restored = await restoreCookies(ctx, account.id).catch(() => 0);
      if (restored) {
        step('3/5', 'cookies salvos restaurados (' + restored + ') — tentando entrar sem e-mail');
        const ck = await conn.cookieLogin(page, { onStep: (t, m) => step('4/5', t + (m ? ' - ' + m : '')) }).catch(() => null);
        if (ck && ck.ok) {
          const saved = await saveCookiesFromContext(account.id, ctx, { email: account.email, org: ck.org }).catch(() => null);
          step('5/5', 'conta ativa por cookie (org ' + String(ck.org).slice(0, 8) + '…)' + (saved && saved.ok ? ' · cookie renovado' : ''));
          if (!keepOpenOnFail) await ctx.close().catch(() => {});
          return { id: account.id, provider: 'claude', ok: true, org: ck.org, via: 'cookie', ms: Date.now() - t0, name: account.name || null, cookies: saved };
        }
        step('3/5', 'cookie expirou — renovando por e-mail');
      }
    }

    const pre = await detectGateway(page);
    if (pre.gateway) {
      // gateway/interceptacao na rede: NAO bloqueia, so avisa e segue (metodo automatico liberado)
      warn('gateway/interceptacao detectado na rede — seguindo mesmo assim (sem bloqueio)');
    }

    // NAO espera captcha aqui: a pagina ainda esta em branco (sem captcha).
    // O captcha e tratado dentro do login, depois do clique em "Continuar com e-mail".

    // ritmo anti-ban: espacamento + teto por hora antes de cada login/ativacao
    if (pace) await paceWait('login', { log: (m) => step('3/5', String(m).trim()) });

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
    step('5/5', r.ok ? 'conta ativa (org ' + String(r.org).slice(0, 8) + '…)' + (r.name ? ' · nome ' + r.name : '') + (r.caveman ? ' · caveman ' + (r.caveman.ok ? 'on' : 'off') : '') + (ckSaved && ckSaved.ok ? ' · cookie salvo (' + ckSaved.count + ')' : '') : 'nao ativou');
    if (r.ok || !keepOpenOnFail) await ctx.close().catch(() => {});
    return { id: account.id, provider: 'claude', ok: !!r.ok, org: r.org, ms: Date.now() - t0, linkId: r.linkId, name: r.name || accWithName.name, caveman: r.caveman || null, cookies: ckSaved };
  } catch (e) {
    warn('falhou: ' + String(e.message || e).slice(0, 120));
    if (keepOpenOnFail) {
      warn('a janela continua aberta para voce ver/continuar (nao fecha sozinha)');
      return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e), windowKept: true };
    }
    await ctx.close().catch(() => {});
    return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e) };
  }
  // NOTA: sem finally { ctx.close() } — a janela nao fecha do nada.
  // Fecha so quando o usuario quiser (ou quando a conta conclui e --auto-close e passado).
}

export async function runPool(provider, parallel = 1, opts = {}) {
  const pool = new Pool();
  const accounts = pool.byProvider(provider).filter(a => a.email);
  if (!accounts.length) { warn('nenhuma conta com e-mail no pool — rode: m-todo add ...'); return []; }
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < accounts.length) {
      const acc = accounts[idx++];
      const r = await runAccount(acc, { headless: false, ...opts });
      results.push(r);
      if (r && r.ok) {
        if (r.name) pool.setName(acc.id, r.name);
        pool.markActive(acc.id, r.org || null);
      } else pool.markFailed(acc.id);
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
