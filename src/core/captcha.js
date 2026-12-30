// src/core/captcha.js — o captcha e do HUMANO; o bot apenas espera.
// Sem auto-resolucao, sem clique sintetico, sem provedor, sem loop apertado.
//
// Regra de ouro: so espera quando HA captcha na pagina. Pagina sem captcha
// retorna na hora — nada de ficar consultando pagina em branco (isso e o
// "loop de bot": consultar o que nao existe).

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
      if (window.hcaptcha && typeof window.hcaptcha.getResponse === 'function') {
        const t = window.hcaptcha.getResponse();
        if (t) return t;
      }
      const el = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
      return el && el.value ? el.value : null;
    })
    .catch(() => null);
}

/**
 * Espera o humano resolver o captcha SO quando existe captcha na tela.
 * Checa a cada 5s (paciente, nao robotico). Sem captcha -> retorna na hora.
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

export async function resolve(page, opts = {}) {
  const r = await waitForHuman(page, opts);
  if (r.skipped) return { ok: true, how: 'no-captcha' };
  return r.ok ? { ok: true, how: 'human' } : { ok: false, how: 'human-timeout', note: 'captcha nao resolvido a tempo' };
}
