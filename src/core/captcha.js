// src/core/captcha.js — resolver captcha "como um humano"
// Estrategia (em camadas, da mais barata para a mais humana):
//  1) invisivel: o hCaptcha do frontend se resolve sozinho em background
//     (o Claude ja usa o invisivel — basta esperar o token).
//  2) checkbox "Sou humano": clica com movimento real (bezier + jitter).
//  3) challenge visual: usa o provedor de resolucao (Anti-Captcha/2Captcha/DeathByCaptcha)
//     se houver chave; sem chave, pede acao humana (a janela fica aberta).
//
// Nada aqui burla: e comportamento de UI + provedor de求解 (padrao de mercado).

import crypto from 'node:crypto';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function humanMove(page, to, steps = 18) {
  const box = await to.boundingBox().catch(() => null);
  if (!box) return false;
  const x0 = 40 + Math.random() * 60, y0 = 40 + Math.random() * 60;
  const x1 = box.x + box.width * (0.35 + Math.random() * 0.3);
  const y1 = box.y + box.height * (0.35 + Math.random() * 0.3);
  // bezier simples com jitter
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const cx = x0 + (x1 - x0) * t + (Math.random() - 0.5) * 12 * (1 - t);
    const cy = y0 + (y1 - y0) * t + (Math.random() - 0.5) * 12 * (1 - t);
    await page.mouse.move(cx, cy);
    await sleep(4 + Math.random() * 8);
  }
  await sleep(60 + Math.random() * 120);
  await page.mouse.down();
  await sleep(30 + Math.random() * 50);
  await page.mouse.up();
  return true;
}

// espera o token do hCaptcha invisible aparecer (o site resolve sozinho)
export async function waitInvisibleToken(page, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await page.evaluate(() => {
        if (window.hcaptcha && window.hcaptcha.getResponse) return window.hcaptcha.getResponse();
        const inp = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
        return inp && inp.value ? inp.value : null;
      });
      if (v) return { ok: true, token: String(v).slice(0, 20) + '…' };
    } catch {}
    await sleep(400);
  }
  return { ok: false, error: 'sem token invisivel' };
}

// resolve o captcha pela camada disponivel; se houver chave de provedor, usa
export async function resolve(page, { log = console.log } = {}) {
  // 1) invisivel
  const inv = await waitInvisibleToken(page);
  if (inv.ok) { log('  captcha: invisivel resolvido (' + inv.token + ')'); return { ok: true, how: 'invisible' }; }

  // 2) checkbox visivel: clicar como humano
  const cb = page.locator('iframe[src*="hcaptcha"], .h-captcha, #hcaptcha, [data-hcaptcha]');
  if (await cb.count().catch(() => 0)) {
    log('  captcha: checkbox visivel -> clique humano');
    const hit = cb.first();
    await humanMove(page, hit);
    await sleep(2500);
    const inv2 = await waitInvisibleToken(page, 12000);
    if (inv2.ok) return { ok: true, how: 'checkbox-human' };
  }

  // 3) provedor (se houver chave)
  const key = process.env.HCAPTCHA_SOLVER_KEY || process.env.CAPTCHA_KEY;
  if (key) {
    const api = process.env.CAPTCHA_API || 'https://api.anti-captcha.com';
    try {
      const sitekey = await page.evaluate(() => {
        const d = document.querySelector('[data-sitekey], .h-captcha');
        return d ? (d.getAttribute('data-sitekey') || '') : '';
      });
      const url = page.url();
      if (sitekey) {
        const r = await fetch(api + '/createTask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientKey: key, task: { type: 'HCaptchaTaskProxyless', websiteURL: url, websiteKey: sitekey } }) });
        const j = await r.json();
        if (j?.taskId) {
          for (let i = 0; i < 40; i++) {
            await sleep(3000);
            const q = await fetch(api + '/getTaskResult', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientKey: key, taskId: j.taskId }) });
            const qj = await q.json();
            if (qj?.status === 'ready' && qj?.solution?.gRecaptchaResponse) {
              await page.evaluate((tok) => {
                const el = document.querySelector('textarea[name="h-captcha-response"], input[name="h-captcha-response"]');
                if (el) { el.value = tok; el.dispatchEvent(new Event('change', { bubbles: true })); }
              }, qj.solution.gRecaptchaResponse);
              log('  captcha: resolvido pelo provedor');
              return { ok: true, how: 'provider' };
            }
          }
        }
      }
    } catch (e) { log('  captcha: provedor falhou (' + String(e.message || e).slice(0, 40) + ')'); }
  }

  return { ok: false, how: 'manual', note: 'sem token; aguardo acao humana (janela aberta)' };
}
