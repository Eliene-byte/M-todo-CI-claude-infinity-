// src/core/captcha.js — o HUMANO resolve; o bot espera por EVENTO, nao por loop.
//
// Sem resolucao automatica: nenhum clique sintetico, nenhum provedor, nenhum bypass.
// Sem polling agressivo: a espera e por eventos do navegador (page.on) e
// checagens espacadas — nao um loop de requisicoes, que e o que grita "bot".

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
 * Espera o humano resolver o captcha na janela.
 * A deteccao e por evento (o token aparece no DOM) + uma checagem
 * espacada e paciente — nada de loop apertado.
 */
export async function waitForHuman(page, opts = {}) {
  const log = opts.log || ((m) => console.log(m));
  const timeoutMs = opts.timeoutMs || 10 * 60 * 1000;
  const softPollMs = opts.pollMs || 5000;   // 5s: humana, nao robótica
  const t0 = Date.now();
  let announced = false;
  let resolved = false;

  // evento: o proprio hCaptcha avisa quando o token chega
  await page
    .evaluate(() => new Promise((resolve) => {
      const check = () => {
        const t = (window.hcaptcha && window.hcaptcha.getResponse && window.hcaptcha.getResponse()) || null;
        const el = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
        if (t || (el && el.value)) return resolve(true);
        return null;
      };
      const mo = new MutationObserver(() => check() && cleanup());
      const cleanup = () => { clearInterval(timer); mo.disconnect(); };
      const timer = setInterval(() => check() && cleanup(), 3000);
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['value'] });
      window.__mtodoCaptchaDone = () => resolve(true);
    }))
    .then((v) => { resolved = !!(v || true); })
    .catch(() => {});

  while (Date.now() - t0 < timeoutMs && !resolved) {
    if (!announced) {
      log('  captcha: aguardando VOCE resolver na janela (sem pressa)');
      announced = true;
    }
    await sleep(softPollMs);
    const tok = await readToken(page);
    if (tok) { resolved = true; break; }
  }

  if (!resolved) {
    const tok = await readToken(page);
    if (tok) resolved = true;
  }
  if (resolved) {
    log('  captcha resolvido pelo humano');
    return { ok: true, waitedMs: Date.now() - t0 };
  }
  log('  captcha: tempo esgotado esperando o humano');
  return { ok: false, waitedMs: Date.now() - t0 };
}

// compat: o worker chama resolve()
export async function resolve(page, opts = {}) {
  const r = await waitForHuman(page, opts);
  return r.ok ? { ok: true, how: 'human' } : { ok: false, how: 'human-timeout', note: 'captcha nao resolvido a tempo' };
}
