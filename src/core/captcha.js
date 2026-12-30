// src/core/captcha.js — SEM resolucao automatica.
// O captcha e resolvido pelo HUMANO na janela do navegador.
// O bot apenas AVISA e ESPERA o token aparecer (o humano clicou).
//
// Nao tenta: clique automatico, provedor, bypass. So espera.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function tokenOnPage() {
  return page.evaluate(() => {
    if (window.hcaptcha && window.hcaptcha.getResponse) {
      const t = window.hcaptcha.getResponse();
      if (t) return t;
    }
    const el = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
    return el && el.value ? el.value : null;
  }).catch(() => null);
}

/**
 * Espera o humano resolver o captcha.
 * @param {Page} page  pagina do Playwright (janela visivel)
 * @param {object} opts { log, timeoutMs, pollMs }
 * @returns {ok, waitedMs}
 */
export async function waitForHuman(page, opts = {}) {
  const log = opts.log || ((m) => console.log(m));
  const timeoutMs = opts.timeoutMs || 10 * 60 * 1000; // 10 min por padrao
  const pollMs = opts.pollMs || 1000;
  const t0 = Date.now();
  let announced = false;

  while (Date.now() - t0 < timeoutMs) {
    const tok = await tokenOnPage();
    if (tok) {
      if (!announced) log('  captcha resolvido pelo humano');
      return { ok: true, waitedMs: Date.now() - t0 };
    }
    if (!announced) {
      log('  captcha: aguardando VOCE resolver na janela (tempo nao conta contra)');
      announced = true;
    }
    await sleep(pollMs);
  }
  log('  captcha: tempo esgotado esperando o humano');
  return { ok: false, waitedMs: Date.now() - t0 };
}

// compat: o worker chama resolve(); aqui vira so espera
export async function resolve(page, opts = {}) {
  const r = await waitForHuman(page, opts);
  return r.ok ? { ok: true, how: 'human' } : { ok: false, how: 'human-timeout', note: 'captcha nao resolvido a tempo' };
}
