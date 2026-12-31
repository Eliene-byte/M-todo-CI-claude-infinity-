// src/core/generator.js — gerador de contas dinâmico (nao depende de lista fixa)
// Gera email no inboxzu, dispara o magic link pelo browser, captura o link
// e devolve { email, magicLink }. O chamador roda com Playwright (hCaptcha).
import { Pool } from './pool.js';
import { gotoClaude } from '../connectors/claude.js';
import { resolve as resolveCaptcha } from './captcha.js';
import { installCaptchaHook } from './solver.js';
import { newestMessage } from './inbox.js';

const INBOX = 'https://inboxzu.com/mail';
const NAMES = 'https://inboxzu.com/assets/js/names.js?v=1795804434';
const DOMAINS = ['vexno.space', 'aznivo.online', 'pro.allasiancoeds.com', 'allasiancoeds.com'];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let _names = null;
async function names() {
  if (_names) return _names;
  const txt = await (await fetch(NAMES)).text();
  const fm = txt.match(/window\.tmFirstNames=(\[[^\]]*\])/);
  const lm = txt.match(/window\.tmLastNames=(\[[^\]]*\])/);
  if (!fm || !lm) throw new Error('names.js do inboxzu mudou de formato');
  _names = { first: JSON.parse(fm[1]), last: JSON.parse(lm[1]) };
  return _names;
}

// normaliza o nome: minusculo, sem acento, so letras a-z
function clean(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

export async function newEmail() {
  const { first, last } = await names();
  for (let tries = 0; tries < 100; tries++) {
    let u = clean(first[Math.floor(Math.random() * first.length)]);
    if (!u) continue;
    if (Math.random() < 0.5) {
      const l = clean(last[Math.floor(Math.random() * last.length)]);
      if (l) u += l;
    }
    const d = Math.floor(Math.random() * 5) + 4;
    u += String(Math.floor(Math.random() * (10 ** d - 10 ** (d - 1)) + 10 ** (d - 1)));
    if (!/^[a-z]+[0-9]{4,8}$/.test(u)) continue;
    const dom = DOMAINS[Math.floor(Math.random() * DOMAINS.length)];
    return u + '@' + dom;
  }
  throw new Error('nao consegui gerar email (names.js sem nomes validos)');
}

export async function newestLink(email) {
  const m = await newestMessage(email).catch(() => null);
  return m && (m.link || m.code) ? m : null;
}

export async function newestMail(email) {
  return newestLink(email);
}

export async function sendMagicLink(page, email, log) {
  await installCaptchaHook(page);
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
 * Enche o pool de contas claude ate o ALVO (quantidade escolhida no wizard/setup/--gen).
 * Cada volta: gera email no inboxzu -> dispara o magic link -> espera o humano no captcha
 * (se houver) -> captura o link mais novo -> grava no pool (preenchendo slot vazio primeiro).
 * Erro numa conta nao derruba o lote: registra, tenta de novo, respeita o teto de tentativas.
 */
export async function createAccounts(page, target, { addToPool = true, log = console.log, maxFactor = 3 } = {}) {
  const want = Math.max(1, Math.min(60, parseInt(target, 10) || 1));
  const pool = addToPool ? new Pool() : null;
  const count = () => (pool ? pool.readyCount('claude') : out.length);
  const out = [];
  if (pool) {
    const have = count();
    if (have >= want) { log('  pool ja tem ' + have + ' conta(s) com e-mail (alvo ' + want + ') — nada a gerar'); return out; }
    if (have) log('  pool tem ' + have + '/' + want + ' — faltam ' + (want - have));
  }
  const maxAttempts = want * maxFactor;
  let attempts = 0;
  let abortedForCaptcha = false;
  while (count() < want && attempts < maxAttempts && !abortedForCaptcha) {
    attempts++;
    const n = count() + 1;
    const tag = '[' + n + '/' + want + ']';
    try {
      const email = await newEmail();
      let magic = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await sendMagicLink(page, email, (m) => log && log(m));
          const cap = await resolveCaptcha(page, { log, timeoutMs: 150000 }).catch((e) => ({ ok: false, how: 'erro', note: String((e && e.message) || e) }));
          if (!cap || !cap.ok) {
            abortedForCaptcha = true;
            lastErr = new Error('captcha nao resolvido (' + String((cap && (cap.how || cap.note)) || 'timeout') + ')');
            log('  ! captcha nao resolvido a tempo - rode com o servico configurado (node bin/m-todo.js captcha set --provider X --key Y) ou resolva na janela; geracao pausada');
            break;
          }
        } catch (e) { lastErr = e; }
        let wait = 1500;
        for (let w = 0; w < 12; w++) {
          magic = await newestLink(email);
          if (magic) break;
          await sleep(wait);
          wait = Math.min(Math.round(wait * 1.6), 8000);
        }
        if (magic) break;
      }
      if (!magic) {
        if (abortedForCaptcha) break;
        log('  ! ' + tag + ' ' + email + ' sem link/codigo' + (lastErr ? ' (' + String((lastErr && lastErr.message) || lastErr).slice(0, 100) + ')' : '') + ' - tentativa ' + attempts + '/' + maxAttempts);
        continue;
      }
      if (pool) {
        try { pool.add({ provider: 'claude', email, magicLink: magic.link || null, code: magic.code || null }); }
        catch (e) { log('  ! ' + tag + ' ' + email + ' ignorado: ' + String((e && e.message) || e).slice(0, 80)); continue; }
      }
      const got = magic.link ? magic.link.slice(0, 42) + '…' : ('codigo ' + magic.code);
      log('  ✓ ' + tag + ' ' + email + '  (' + got + ')');
      out.push({ email, magicLink: magic.link || null, code: magic.code || null });
    } catch (e) {
      log('  ! tentativa ' + attempts + '/' + maxAttempts + ' falhou: ' + String((e && e.message) || e).slice(0, 140));
    }
  }
  const got = count();
  log('  pool: ' + got + '/' + want + ' contas com e-mail' + (abortedForCaptcha ? ' (geracao pausada: captcha nao resolvido)' : (got < want ? ' (teto de ' + maxAttempts + ' tentativas atingido - rode de novo para completar)' : ' - alvo completo')));
  return out;
}
