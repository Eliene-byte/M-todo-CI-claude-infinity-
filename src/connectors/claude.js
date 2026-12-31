// Claude Web (validado 2026-12-30, 10/10)
// Fluxo: e-mail -> captcha -> pega o e-mail do Claude no inbox -> abre o link OU cola o codigo -> aceita tudo -> /chat + org
import { randomUUID } from 'node:crypto';
import { resolve as resolveCaptcha, installCaptchaHook } from '../core/captcha.js';
import { newestMessage } from '../core/inbox.js';

const ORGS = '/api/organizations';
export const id = 'claude';
export async function valid(page) { const r = await page.request.get('https://claude.ai' + ORGS); return r.status() === 200; }
export async function org(page) { const r = await page.request.get('https://claude.ai' + ORGS); if (r.status() !== 200) return null; const j = await r.json(); return j[0]?.uuid || null; }
export async function exportConversation(page) { const o = await org(page); if (!o) return null; const r = await page.request.get('https://claude.ai/api/organizations/' + o + '/chat_conversations_v2?limit=1&light_settings=true&short_summaries=true&consistency=eventual'); if (!r.ok()) return null; const j = await r.json(); const c = j.data?.[0]; return c ? { provider: 'claude', org: o, uuid: c.uuid, name: c.name } : null; }
export async function rebuildConversation(page, conv) { const o = await org(page); if (!o || !conv) return null; const uuid = randomUUID(); const r = await page.request.post('https://claude.ai/api/organizations/' + o + '/chat_conversations', { data: { uuid, name: conv.name, name_is_placeholder: true, include_conversation_preferences: true, enabled_imagine: true } }); return r.ok() ? { provider: 'claude', org: o, uuid, name: conv.name } : null; }
export async function limits(page) { const r = await page.request.get('https://claude.ai' + ORGS); return { limited: r.status() === 429 || r.status() === 403, status: r.status() }; }

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function gotoClaude(page, path, onStep) {
  const candidates = [path, '/', '/login'];
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = candidates[attempt % candidates.length];
    try {
      const res = await page.goto('https://claude.ai' + p, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const status = res ? res.status() : 0;
      if (status === 403) {
        // resposta 403 do Cloudflare pode ser o desafio JS que resolve sozinho na pagina
        for (let w = 0; w < 6; w++) {
          await sleep(2000);
          const okPage = await page.evaluate(() =>
            !!document.querySelector('input[type=email], input[name=email]') ||
            /Continuar com e-mail|Continue with email/i.test(document.body?.innerText || '')
          ).catch(() => false);
          if (okPage) return;
        }
        onStep && onStep('HTTP 403 — possivel bloqueio Cloudflare/WARP; tentando de novo');
        await sleep(1500 + attempt * 2000);
        await page.goto('about:blank').catch(() => {});
        lastErr = new Error('HTTP 403');
        continue;
      }
      return;
    } catch (e) {
      lastErr = e;
      const msg = String((e && e.message) || e);
      if (/ERR_BLOCKED_BY_RESPONSE/i.test(msg)) {
        onStep && onStep('ERR_BLOCKED_BY_RESPONSE — bloqueio do navegador; limpando e tentando de novo');
        await sleep(1200 + attempt * 2000);
        await page.goto('about:blank').catch(() => {});
        continue;
      }
      if (/net::ERR_/i.test(msg)) {
        onStep && onStep('erro de rede (' + msg.split(/\s/)[0].slice(0, 60) + ') — tentando de novo');
        await sleep(1000 + attempt * 1500);
        await page.goto('about:blank').catch(() => {});
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error('nao consegui abrir claude.ai');
}

// ---- codigo de verificacao (OTP por e-mail) ----
export async function otpKind(page) {
  return page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('readonly') === null;
    const inputs = [...document.querySelectorAll('input')].filter(i => vis(i) && enabled(i));
    const single = inputs.find(i => {
      const s = (i.getAttribute('autocomplete') || '') + ' ' + (i.getAttribute('inputmode') || '') + ' ' + (i.getAttribute('name') || '') + ' ' + (i.id || '') + ' ' + (i.getAttribute('placeholder') || '');
      return /one-time-code/i.test(s) || /code|c[oó]digo|otp|verification|verifica|pin/i.test(s) || /numeric/.test(s) || Number(i.maxLength) === 6;
    });
    if (single) return 'single';
    const ones = inputs.filter(i => Number(i.maxLength) === 1 || /one-time-code/i.test(i.getAttribute('autocomplete') || ''));
    if (ones.length >= 4) return 'multi';
    return null;
  }).catch(() => null);
}

async function enterCode(page, code, onStep) {
  const kind = await otpKind(page);
  if (!kind) return false;
  const digits = String(code).replace(/\s+/g, '');
  if (kind === 'multi') {
    const boxes = page.locator('input[maxlength="1"]');
    const n = await boxes.count();
    for (let i = 0; i < Math.min(n, digits.length); i++) {
      await boxes.nth(i).fill(digits[i]).catch(() => {});
    }
  } else {
    const filled = await page.evaluate((val) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const inputs = [...document.querySelectorAll('input')].filter(i => vis(i) && !i.disabled);
      const inp = inputs.find(i => {
        const s = (i.getAttribute('autocomplete') || '') + ' ' + (i.getAttribute('inputmode') || '') + ' ' + (i.getAttribute('name') || '') + ' ' + (i.id || '') + ' ' + (i.getAttribute('placeholder') || '');
        return /one-time-code/i.test(s) || /code|c[oó]digo|otp|verification|verifica|pin/i.test(s) || /numeric/.test(s) || Number(i.maxLength) === 6;
      });
      if (!inp) return false;
      inp.focus();
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      set.call(inp, val);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, digits).catch(() => false);
    if (!filled) return false;
  }
  onStep && onStep('codigo do e-mail colado: ' + digits);
  await sleep(300);
  // clica verificar/continuar/entrar
  const clicked = await page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    const els = [...document.querySelectorAll('button,[role=button],input[type=submit],a')];
    const re = /^\s*(verificar|verify|continuar|continue|entrar|sign in|log in|confirmar|confirm|enviar|submit|validar)\s*$/i;
    const el = els.find(x => vis(x) && enabled(x) && re.test((x.textContent || x.value || '').trim()));
    if (!el) return false;
    el.click(); return true;
  }).catch(() => false);
  if (!clicked) await page.keyboard.press('Enter').catch(() => {});
  await sleep(1500);
  return true;
}

// ---- aceita tudo (termos, cookies, onboarding) ate /chat ----
export async function acceptAll(page, email, { timeoutMs = 120000, onStep = () => {}, sleepFn = sleep } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastAct = '';
  while (Date.now() < deadline) {
    const st = await page.evaluate((emailArg) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const clickRe = (re) => {
        const els = [...document.querySelectorAll('button,a,[role=button],input[type=submit]')];
        const el = els.find(x => vis(x) && enabled(x) && re.test(norm(x.textContent || x.value || '')));
        if (!el) return null;
        try { el.click(); } catch { return null; }
        return norm(el.textContent || el.value || '').slice(0, 40) || 'click';
      };
      const body = document.body?.innerText || '';
      if (location.pathname.startsWith('/chat')) return { done: true, action: 'chat' };
      if (location.pathname.startsWith('/magic-link') && /Couldn.t verify|Não foi possível verificar|nao foi possivel verificar/i.test(body)) {
        const b = clickRe(/log in with code|entrar com c[oó]digo|usar c[oó]digo|sign in with code|get a new link|reenviar/i);
        if (b) return { action: 'recover:' + b };
      }
      // tela de termos "Vamos criar sua conta"
      if (/Vamos criar sua conta|Let.s create your account|Create your account|Crie sua conta/i.test(body)) {
        const cb = [...document.querySelectorAll('input[type=checkbox]')].filter(x => vis(x) && enabled(x)).find(x => !x.checked);
        if (cb) { cb.click(); return { action: 'check' }; }
        const b = clickRe(/^\s*(criar conta|create account)\s*$/i);
        if (b) return { action: 'create:' + b };
      }
      // escolhas do onboarding
      let b = clickRe(/^\s*Para uso pessoal\s*$/i) || clickRe(/^\s*(Usar o Claude gratuitamente|Use Claude for free|Continuar gratuitamente|Start with free)\s*$/i);
      if (b) return { action: 'onboard:' + b };
      b = clickRe(/^\s*(Configurar depois|Set up later|Do this later|Agora não|Maybe later|Not now)\s*$/i);
      if (b) return { action: 'later:' + b };
      // cookies / termos gerais: aceitar tudo
      b = clickRe(/^\s*(aceitar tudo|accept all|aceitar todos|allow all|aceitar e continuar|accept and continue|aceito|i agree|concordo|concordar)\s*$/i);
      if (b) return { action: 'accept:' + b };
      // qualquer checkbox visivel desmarcado (termos, marketing) -> marca
      const cbs = [...document.querySelectorAll('input[type=checkbox]')].filter(x => vis(x) && enabled(x) && !x.checked);
      if (cbs.length) { cbs[0].click(); return { action: 'check' }; }
      // switch (ex.: compartilhar dados)
      const sw = document.querySelector('[role=switch]');
      if (sw && vis(sw)) {
        if (sw.getAttribute('aria-checked') === 'true') { sw.click(); return { action: 'switch-off' }; }
      }
      // tela de "pular" / nome
      b = clickRe(/^\s*(Pular|Skip|Pular por agora|Skip for now)\s*$/i);
      if (b) return { action: 'skip:' + b };
      if (/nome|name/i.test(body)) {
        const input = [...document.querySelectorAll('input')].find(i => {
          const t = (i.getAttribute('type') || 'text').toLowerCase();
          return (t === 'text' || t === '') && vis(i) && enabled(i);
        });
        if (input) {
          if (!input.value) {
            const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            set.call(input, String(emailArg || '').split('@')[0] || 'user');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return { action: 'name' };
          }
        }
      }
      // botoes finais
      b = clickRe(/^\s*(Concluir|Finish|Ir para o Claude|Open Claude|Começar|Get started|Vamos lá|Let.s go|Entendi|Got it|OK)\s*$/i);
      if (b) return { action: 'finish:' + b };
      b = clickRe(/^\s*(Continuar|Continue|Próximo|Next|Next step|Avançar)\s*$/i);
      if (b) return { action: 'continue:' + b };
      b = clickRe(/^\s*(Ignorar|Dismiss|Fechar|Close)\s*$/i);
      if (b) return { action: 'dismiss:' + b };
      return { action: null };
    }, email).catch(() => ({ action: null }));

    if (st.done) return true;
    if (st.action && st.action !== lastAct) {
      onStep && onStep('onboarding: ' + st.action);
      lastAct = st.action;
    }
    if (!st.action) {
      // as vezes a pagina esta navegando; espera um pouco e tenta de novo
      await sleepFn(400);
    } else {
      await sleepFn(350);
    }
  }
  return await page.evaluate(() => location.pathname.startsWith('/chat')).catch(() => false);
}

export async function login(page, account, opts = {}) {
  const sleepFn = opts.sleep || sleep;
  const onStep = opts.onStep || (() => {});
  const email = account.email;
  if (!email) throw new Error('conta sem e-mail');

  await installCaptchaHook(page);
  await gotoClaude(page, '/login', onStep);
  onStep('abrindo /login');
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => 1));
  await gotoClaude(page, '/login', onStep);
  const inp = page.locator('input[type=email], input[name=email], input[autocomplete=email]').first();
  await inp.waitFor({ timeout: 30000 }); await inp.fill(email);
  onStep('digitando o e-mail');
  await page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email/i }).first().click();
  onStep('enviando o e-mail de login (hCaptcha invisivel)');

  // espera confirmacao OU captcha OU tela de codigo
  await page.waitForFunction(
    () => /Confira seu e-mail/i.test(document.body.innerText || '') || !!document.querySelector('iframe[src*="hcaptcha"], .h-captcha'),
    { timeout: 30000 }
  ).catch(() => {});

  // captcha: com servico configurado resolve automatico; senao espera o humano (ou passa sozinho se invisivel)
  const cap = await resolveCaptcha(page, { log: (m) => onStep(m.trim()) });
  if (cap.how === 'auto') onStep('captcha resolvido automaticamente');
  else if (cap.how === 'human') onStep('captcha resolvido pelo humano');
  else if (cap.how === 'human-timeout') throw new Error('captcha nao resolvido a tempo');

  // espera "Confira seu e-mail" OU campo de codigo
  const ready = await page.waitForFunction(
    () => /Confira seu e-mail/i.test(document.body.innerText || '') || !!document.querySelector('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[maxlength="6"]'),
    { timeout: 180000 }
  ).then(() => true).catch(() => false);
  if (!ready) {
    const snippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 240)).catch(() => '');
    throw new Error('tela "Confira seu e-mail" nao apareceu (a pagina diz: ' + String(snippet).replace(/\s+/g, ' ').trim().slice(0, 120) + ')');
  }

  // pega o e-mail mais novo do Claude no inbox (link e/ou codigo)
  let mail = null;
  let waitMs = 1500;
  for (let i = 0; i < 14 && !mail; i++) {
    mail = await newestMessage(email, opts.inboxUrl).catch(() => null);
    if (!mail) await sleepFn(waitMs);
    waitMs = Math.min(Math.round(waitMs * 1.6), 8000);
  }
  if (!mail && opts.latestMagicLink) {
    // fallback: worker antigo so com link
    for (let i = 0; i < 6 && !mail; i++) {
      const m = await opts.latestMagicLink(email).catch(() => null);
      if (m) mail = { id: m.id, link: m.link, links: [m.link], code: m.code || null };
      else await sleepFn(waitMs);
    }
  }
  if (!mail) throw new Error('sem e-mail do Claude no inbox (link/codigo)');
  onStep('e-mail do Claude recebido (id ' + mail.id + ')' + (mail.code ? ' · codigo ' + mail.code : '') + (mail.link ? ' · link capturado' : ''));

  let enteredCode = false;
  const kind = await otpKind(page);
  if (mail.code && kind) {
    enteredCode = await enterCode(page, mail.code, onStep);
    if (enteredCode) onStep('codigo enviado — aguardando entrar');
  }
  if (!enteredCode && mail.link) {
    onStep('abrindo o link mais novo (id ' + mail.id + ')');
    let opened = false;
    for (let attempt = 0; attempt < 3 && !opened; attempt++) {
      try {
        await page.goto(mail.link, { waitUntil: 'domcontentloaded' });
        opened = true;
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (/ERR_BLOCKED_BY_RESPONSE|net::ERR_/i.test(msg)) {
          onStep('bloqueio ao abrir o link (' + msg.split(/\s/)[0].slice(0, 50) + ') — tentando de novo');
          await page.goto('about:blank').catch(() => {});
          await sleepFn(1500 + attempt * 1500);
          continue;
        }
        throw e;
      }
    }
    if (!opened) throw new Error('nao abriu o link de login (ERR_BLOCKED_BY_RESPONSE?)');
  } else if (!enteredCode) {
    throw new Error('e-mail do Claude sem link nem codigo utilizavel');
  }

  // se abriu o link e a pagina pedir codigo (ex.: "Couldn't verify this link" -> "Log in with code"), tenta de novo
  await sleepFn(1200);
  if (await otpKind(page)) {
    let m2 = mail;
    if (!m2.code) { for (let i = 0; i < 6 && !(m2 && m2.code); i++) { await sleepFn(2000); m2 = await newestMessage(email, opts.inboxUrl).catch(() => null); if (m2 && !m2.code) m2 = m2; } }
    if (m2 && m2.code) await enterCode(page, m2.code, onStep);
  } else {
    // pagina de recuperacao de link: clica "Log in with code" se existir
    const rec = await page.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const els = [...document.querySelectorAll('button,a,[role=button]')];
      const el = els.find(x => vis(x) && /log in with code|entrar com c[oó]digo|usar c[oó]digo/i.test((x.textContent || '').trim()));
      if (!el) return false;
      el.click(); return true;
    }).catch(() => false);
    if (rec) {
      onStep('tela pediu codigo — tentando entrar com codigo');
      await sleepFn(1500);
      // pode pedir o e-mail de novo
      const em = page.locator('input[type=email], input[name=email]').first();
      if (await em.count().catch(() => 0)) {
        await em.fill(email).catch(() => {});
        await page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email|Continuar|Continue/i }).first().click().catch(() => {});
        await resolveCaptcha(page, { log: (m) => onStep(m.trim()) }).catch(() => {});
        await sleepFn(2000);
      }
      let m2 = null;
      for (let i = 0; i < 10 && !m2; i++) {
        m2 = await newestMessage(email, opts.inboxUrl).catch(() => null);
        if (m2 && !m2.code) m2 = null;
        if (!m2) await sleepFn(2500);
      }
      if (m2 && await otpKind(page)) await enterCode(page, m2.code, onStep);
    }
  }

  // aceita tudo (termos, cookies, onboarding) ate cair em /chat
  onStep('aceitando tudo ate entrar no Claude');
  const inChat = await acceptAll(page, email, { timeoutMs: 150000, onStep, sleepFn });

  // a org pode demorar a aparecer depois do onboarding — espera ate 30s
  let o = null;
  for (let i = 0; i < 15 && !o; i++) {
    o = await org(page).catch(() => null);
    if (!o) await sleepFn(2000);
  }
  if (!o && !inChat) {
    const snippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 200)).catch(() => '');
    onStep('aviso: org nao apareceu (pagina: ' + String(snippet).replace(/\s+/g, ' ').trim().slice(0, 90) + ')');
  }
  return { ok: !!o, org: o, linkId: mail.id, code: mail.code || null };
}
