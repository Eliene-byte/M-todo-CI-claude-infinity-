// multi-perfil: Playwright com janela VISIVEL (headless false) — tudo a vista
import path from 'node:path';
import fs from 'node:fs';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { getConnector } from '../core/router.js';
import { Pool } from '../core/pool.js';
import { resolve as resolveCaptcha } from '../core/captcha.js';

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
  const j = await (await fetch(inboxUrl + '?email=' + encodeURIComponent(email), { headers: { accept: 'application/json' } })).json();
  const msgs = (j.emails || []).filter(m => /link seguro/i.test(m.subject || '')).sort((a, b) => b.id - a.id);
  if (!msgs.length) return null;
  const d = await (await fetch(inboxUrl + '?email=' + encodeURIComponent(email) + '&id=' + msgs[0].id, { headers: { accept: 'application/json' } })).json();
  const m = (d.email?.body_html || '').match(/https?:\/\/claude\.ai\/magic-link#[^\s"'<>]+/);
  return m ? { id: msgs[0].id, link: m[0] } : null;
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

export async function runAccount(account, { headless = false, ask = true } = {}) {
  const conn = getConnector(account.provider);
  const t0 = Date.now();
  step('1/5', 'conta: ' + (account.email || account.id));

  if (account.provider === 'codex') {
    const r = await conn.switchAuth(account);
    return { id: account.id, provider: 'codex', ok: !!r?.ok, ms: Date.now() - t0, ...r };
  }

  let chromium;
  try { chromium = require('playwright').chromium; }
  catch { return { id: account.id, provider: 'claude', ok: false, error: 'playwright ausente (npm i playwright)' }; }

  step('2/5', 'abrindo a aba (visivel)…');
  const ctx = await chromium.launchPersistentContext(profileDir('claude', account.id), {
    headless,
    viewport: { width: 1280, height: 800 },
    locale: 'pt-BR',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('console', msg => { if (/gateway|cloudflare|warp/i.test(msg.text())) warn('page: ' + msg.text().slice(0, 120)); });

  try {
    const pre = await detectGateway(page);
    if (pre.gateway) {
      warn('parece haver um gateway/interceptacao na rede.');
      if (ask) {
        const ok = await confirm('Pode usar o metodo automatico (abrir/rotrar contas) agora?');
        if (!ok) { await ctx.close(); return { id: account.id, provider: 'claude', ok: false, cancelled: true }; }
      }
    }

    // NAO espera captcha aqui: a pagina ainda esta em branco (sem captcha).
    // O captcha e tratado dentro do login, depois do clique em "Continuar com e-mail".

    step('3/5', 'login: digitando ' + account.email + ' e enviando o link');
    const r = await conn.login(page, account, { latestMagicLink, onStep: (t, m) => step('4/5', t + (m ? ' — ' + m : '')) });
    step('5/5', r.ok ? 'conta ativa (org ' + String(r.org).slice(0, 8) + '…)' : 'nao ativou');
    return { id: account.id, provider: 'claude', ok: !!r.ok, org: r.org, ms: Date.now() - t0, linkId: r.linkId };
  } catch (e) {
    warn('falhou: ' + String(e.message || e).slice(0, 120));
    warn('a janela continua aberta para voce ver/continuar (nao fecha sozinha)');
    return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e), windowKept: true };
  }
  // NOTA: sem finally { ctx.close() } — a janela nao fecha do nada.
  // Fecha so quando o usuario quiser (ou quando a conta conclui e --auto-close e passado).
}

export async function runPool(provider, parallel = 1) {
  const pool = new Pool();
  const accounts = pool.byProvider(provider).filter(a => a.email);
  if (!accounts.length) { warn('nenhuma conta com e-mail no pool — rode: m-todo add ...'); return []; }
  const results = [];
  let idx = 0;
  async function worker() {
    while (idx < accounts.length) {
      const acc = accounts[idx++];
      const r = await runAccount(acc, { headless: false });
      results.push(r);
      pool.markActive(acc.id, r.org || null);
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
