// src/core/captcha.js — o captcha e do HUMANO por padrao; com servico configurado e 100% automatico.
// Sem auto-resolucao local, sem modelo, sem clique sintetico, sem loop apertado.
//
// Regra de ouro: so age quando HA captcha na pagina. Pagina sem captcha retorna na hora.
import { configured, solveHcaptcha, installCaptchaHook, status as solverStatus } from './solver.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function hasCaptcha(page) {
  return page
    .evaluate(() => {
      const frame = document.querySelector('iframe[src*="hcaptcha"], .h-captcha, #hcaptcha');
      const field = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
      return Boolean(frame || field);
    })
    .catch(() => false);
}

export function readToken(page) {
  return page
    .evaluate(() => {
      const el = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
      if (el && el.value) return el.value;
      if (window.hcaptcha && typeof window.hcaptcha.getResponse === 'function') {
        try { const t = window.hcaptcha.getResponse(); if (t) return t; } catch (e) {}
      }
      return null;
    })
    .catch(() => null);
}

/**
 * Espera o humano resolver o captcha SO quando existe captcha na tela.
 * Checa a cada 5s (paciente, nao robotico). Sem captcha -> retorna na hora.
 * (hCaptcha invisivel que passa sozinho tambem sai daqui: o token aparece em readToken.)
 */
export async function waitForHuman(page, opts = {}) {
  const log = opts.log || ((m) => console.log(m));
  const timeoutMs = opts.timeoutMs || 10 * 60 * 1000;
  const pollMs = opts.pollMs || 5000;
  const t0 = Date.now();

  if (!(await hasCaptcha(page))) {
    return { ok: true, skipped: true, waitedMs: 0 };
  }

  log('  captcha: resolva VOCE na janela — o fluxo espera sem pressa');
  while (Date.now() - t0 < timeoutMs) {
    if (await readToken(page)) {
      log('  captcha resolvido pelo humano');
      return { ok: true, waitedMs: Date.now() - t0 };
    }
    await sleep(pollMs);
  }
  log('  captcha: tempo esgotado esperando o humano');
  return { ok: false, waitedMs: Date.now() - t0 };
}

/**
 * Fluxo completo: sem captcha -> segue; com servico -> resolve automatico;
 * se o servico falhar -> cai na espera humana.
 */
export async function resolve(page, opts = {}) {
  const log = opts.log || ((m) => console.log(m));
  if (!(await hasCaptcha(page))) return { ok: true, how: 'no-captcha' };
  if (configured()) {
    try {
      const token = await solveHcaptcha(page, { log, timeoutMs: opts.solveTimeoutMs || 180000 });
      if (token) {
        const ok = await readToken(page);
        return { ok: true, how: 'auto', token: !!(token || ok) };
      }
      log('  captcha: servico nao devolveu token — caindo na espera humana');
    } catch (e) {
      log('  captcha: erro no servico (' + String((e && e.message) || e).slice(0, 100) + ') — caindo na espera humana');
    }
  }
  const r = await waitForHuman(page, opts);
  if (r.skipped) return { ok: true, how: 'no-captcha' };
  return r.ok ? { ok: true, how: 'human' } : { ok: false, how: 'human-timeout', note: 'captcha nao resolvido a tempo' };
}

export { installCaptchaHook, solverStatus };
