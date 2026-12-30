// src/core/generator.js — gerador de contas dinâmico (nao depende de lista fixa)
// Gera email no inboxzu, dispara o magic link pelo browser, captura o link
// e devolve { email, magicLink }. O chamador roda com Playwright (hCaptcha).
import { Pool } from './pool.js';
import { gotoClaude } from '../connectors/claude.js';
import { resolve as resolveCaptcha } from './captcha.js';

const INBOX = 'https://inboxzu.com/mail';
const NAMES = 'https://inboxzu.com/assets/js/names.js?v=1795804434';
const DOMAINS = ['vexno.space', 'aznivo.online', 'pro.allasiancoeds.com', 'allasiancoeds.com'];

let _names = null;
async function names() {
  if (_names) return _names;
  const txt = await (await fetch(NAMES)).text();
  const first = JSON.parse(txt.match(/window\.tmFirstNames=(\[[^\]]*\])/)[1]);
  const last = JSON.parse(txt.match(/window\.tmLastNames=(\[[^\]]*\])/)[1]);
  _names = { first, last };
  return _names;
}

export async function newEmail() {
  const { first, last } = await names();
  for (let tries = 0; tries < 50; tries++) {
    const n = first[Math.floor(Math.random() * first.length)];
    let u = n;
    if (Math.random() < 0.5) u += last[Math.floor(Math.random() * last.length)];
    const d = Math.floor(Math.random() * 5) + 4;
    u += String(Math.floor(Math.random() * (10 ** d - 10 ** (d - 1)) + 10 ** (d - 1)));
    if (!/^([a-z]+)[0-9]{4,8}$/.test(u)) continue;
    const dom = DOMAINS[Math.floor(Math.random() * DOMAINS.length)];
    return u + '@' + dom;
  }
  throw new Error('nao consegui gerar email');
}

export async function newestLink(email) {
  const j = await (await fetch(INBOX + '?email=' + encodeURIComponent(email), { headers: { accept: 'application/json' } })).json();
  const msgs = (j.emails || []).filter(m => /link seguro/i.test(m.subject || '')).sort((a, b) => b.id - a.id);
  if (!msgs.length) return null;
  const d = await (await fetch(INBOX + '?email=' + encodeURIComponent(email) + '&id=' + msgs[0].id, { headers: { accept: 'application/json' } })).json();
  const m = (d.email?.body_html || '').match(/https?:\/\/claude\.ai\/magic-link#[^\s"'<>]+/);
  return m ? { id: msgs[0].id, link: m[0] } : null;
}

export async function sendMagicLink(page, email, log) {
  await gotoClaude(page, '/login', log);
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => 1));
  await gotoClaude(page, '/login', log);
  const inp = page.locator('input[type=email], input[name=email], input[autocomplete=email]').first();
  await inp.waitFor({ timeout: 30000 });
  await inp.fill(email);
  await page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email/i }).first().click();
  // tolera o hCaptcha aparecer antes da tela de confirmacao
  await page.waitForFunction(
    () => /Confira seu e-mail/i.test(document.body.innerText || '') || !!document.querySelector('iframe[src*="hcaptcha"], .h-captcha'),
    { timeout: 30000 }
  ).catch(() => {});
  return true;
}

/**
 * Cria N contas de verdade. Recebe a page (browser logado/anon) do Playwright.
 * Para cada uma: gera email -> dispara link -> espera o link na caixa ->
 * grava no pool (email + magicLink) e retorna a lista.
 */
export async function createAccounts(page, count, { addToPool = true, log = console.log } = {}) {
  const out = [];
  const pool = addToPool ? new Pool() : null;
  for (let i = 0; i < count; i++) {
    const email = await newEmail();
    let magic = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      await sendMagicLink(page, email, (m) => log && log(m));
      await resolveCaptcha(page, { log, timeoutMs: 10 * 60 * 1000 }).catch(() => {});
      // espera o link chegar com backoff paciente (nao martela a caixa)
      let wait = 1500;
      for (let w = 0; w < 12; w++) {
        magic = await newestLink(email);
        if (magic) break;
        await new Promise(r => setTimeout(r, wait));
        wait = Math.min(wait * 1.6, 8000);
      }
      if (magic) break;
    }
    if (!magic) { log('  ! ' + email + ' sem link (janela continua aberta; tente de novo)'); continue; }
    if (pool) {
      try { pool.add({ provider: 'claude', email, magicLink: magic.link }); }
      catch (e) { /* duplicado: ok */ }
    }
    log('  ✓ ' + email + '  (' + magic.link.slice(0, 42) + '…)');
    out.push({ email, magicLink: magic.link });
  }
  return out;
}
