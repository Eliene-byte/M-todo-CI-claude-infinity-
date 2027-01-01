// Claude Web (fluxo real validado pelo HTML/JS de 2026-12-31)
// Fluxo: e-mail -> "Confira seu e-mail" -> pega o e-mail no inbox -> abre o magic link
// em nova aba -> confirma o login (ou captura o codigo exibido em [data-link-code]) -> cola o
// codigo no campo #code da tela de login (data-step="code") -> clica verificar -> aceita tudo -> /chat + org
import { randomUUID } from 'node:crypto';
import { newestMessage } from '../core/inbox.js';
import { installCaveman } from '../core/caveman.js';
import { fast } from '../core/rapid.js';
import { isUnavailable, nextProxy, withAvailabilityRetry, US_LOCALE } from '../core/availability.js';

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
      if (/net::ERR_|NS_ERROR_|NS_BINDING_|Navigation failed|timeout/i.test(msg)) {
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

// aceita o banner de cookies (se aparecer) para nao cobrir o botao/atrapalhar o hCaptcha
export async function acceptCookiesBanner(page) {
  try {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => /aceitar todos os cookies|accept all cookies/i.test((x.textContent || '').trim()));
      if (b) b.click();
    });
  } catch {}
}

/**
 * Preenche o e-mail na tela /login e clica em "Continuar com e-mail" com paciencia de gente:
 *  - aceita cookies primeiro
 *  - espera o hCaptcha invisivel carregar (sem isso o Claude responde "Nao foi possivel verificar seu navegador")
 *  - digita o e-mail com teclado (humanize) em vez de fill instantaneo
 *  - se der erro de verificacao, espera e clica de novo (ate 4x)
 * Retorna { ok:true } quando aparece "Confira seu e-mail" / data-step sent|code.
 */
export async function submitEmailAndWait(page, email, onStep, { tries = 4 } = {}) {
  const log = (m) => onStep && onStep(m);
  await acceptCookiesBanner(page);
  // espera o iframe do hCaptcha (quando existir) carregar
  await page.waitForFunction(
    () => [...document.querySelectorAll('iframe')].some(f => /hcaptcha/i.test(f.src || '')),
    { timeout: 15000 }
  ).catch(() => {});
  await sleep(Math.max(800, fast(2200)) + Math.floor(Math.random() * 300));
  // se a tela /login estiver no chooser (Google/Apple/OU Continuar com e-mail), clica pra abrir o campo de email
  if (!(await page.locator('input[type=email], input[name=email], input[autocomplete=email]').count().catch(() => 0))) {
    const chooser = page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email/i }).first();
    if (await chooser.count().catch(() => 0)) { await chooser.click({ timeout: 8000 }).catch(() => {}); await sleep(900); }
  }
  const inp = page.locator('input[type=email], input[name=email], input[autocomplete=email]').first();
  await inp.waitFor({ timeout: 30000 });
  await inp.click({ timeout: 10000 }).catch(() => {});
  await inp.fill('').catch(() => {});
  log('digitando o e-mail');
  await page.keyboard.type(email, { delay: 25 + Math.floor(Math.random() * 30) }).catch(async () => { await inp.fill(email).catch(() => {}); });
  await sleep(fast(350) + Math.floor(Math.random() * 150));
  for (let a = 1; a <= tries; a++) {
    const btn = page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email/i }).first();
    if (!(await btn.count().catch(() => 0))) {
      const st = await loginState(page);
      if (st && (st.step === 'sent' || st.step === 'code' || st.hasCodeInput || /Confira seu e-mail|We sent|Enviamos/i.test(st.body || ''))) return { ok: true, tries: a };
      return { ok: false, reason: 'botao de e-mail sumiu' };
    }
    await btn.click({ timeout: 15000 }).catch(() => {});
    log('enviando o e-mail de login' + (a > 1 ? ' (tentativa ' + a + '/' + tries + ')' : ''));
    const r = await page.waitForFunction(() => {
      const body = document.body?.innerText || '';
      if (/Confira seu e-mail|We sent|Enviamos/i.test(body) || document.querySelector('[data-step="sent"][data-active], [data-step="code"][data-active]')) return 'sent';
      if (/N.o foi poss.vel verificar seu navegador|Couldn.t verify your browser|verify your browser/i.test(body)) return 'verify';
      if (/n.o parece estar correto|doesn.t look right|invalid email/i.test(body)) return 'bad-email';
      if (/n.o est. dispon.vel para novos usu.rios|not (currently )?available (for|to) new (users|signups?)|unavailable for new users|disponibilidade em breve/i.test(body)) return 'unavailable';
      return false;
    }, { timeout: 20000 }).then(h => h.jsonValue()).catch(() => 'timeout');
    if (r === 'sent') return { ok: true, tries: a };
    if (r === 'unavailable') return { ok: false, unavailable: true, reason: 'Claude indisponivel para novos usuarios' };
    if (r === 'bad-email') {
      const snip = await page.evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 180)).catch(() => '');
      throw new Error('e-mail recusado pelo Claude: ' + snip);
    }
    if (r === 'verify') {
      log('verificacao do navegador falhou — aguardando e tentando de novo (' + a + '/' + tries + ')');
      await sleep(Math.max(900, fast(2500 + a * 1500)));
      continue;
    }
    const st = await loginState(page);
    if (st && (st.step === 'sent' || st.step === 'code' || st.hasCodeInput)) return { ok: true, tries: a };
    await sleep(1500);
  }
  return { ok: false, reason: 'nao passou da verificacao do navegador (hCaptcha)' };
}

// ---- estado da pagina de login (markup real: data-step=sent|code, #code, [data-action=enter-code], [data-submit=code]) ----
async function loginState(page) {
  return page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const active = document.querySelector('[data-step][data-active]');
    const step = active ? active.getAttribute('data-step') : null;
    const body = document.body?.innerText || '';
    const errEl = document.querySelector('[data-slot="code"]:not([hidden])');
    let err = '';
    if (errEl && vis(errEl)) err = (errEl.innerText || errEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const codeInput = document.querySelector('#code, input[data-testid="code"]');
    return {
      path: location.pathname,
      step,
      hasCodeInput: !!(codeInput && vis(codeInput)),
      err,
      body: body.replace(/\s+/g, ' ').trim().slice(0, 500),
    };
  }).catch(() => null);
}

// detecta o campo de codigo (single input #code ou variantes) — mantido para compatibilidade
const OTP_PAGE_FN = () => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('readonly') === null;
  const inputs = [...document.querySelectorAll('input')].filter(i => vis(i) && enabled(i) && !/^(hidden|checkbox|radio|email|password|search|file|submit)$/i.test(i.type || 'text'));
  const label = (i) => [i.getAttribute('autocomplete'), i.getAttribute('inputmode'), i.name, i.id, i.getAttribute('placeholder'), i.getAttribute('aria-label')].join(' ');
  if (inputs.some(i => /one-time-code|numeric|code|c[o\u00f3]digo|otp|verifica|pin/i.test(label(i)))) return true;
  if (inputs.filter(i => Number(i.maxLength) === 1).length >= 4) return true;
  const body = document.body?.innerText || '';
  if (!!document.querySelector('[data-step="code"][data-active]')) return true;
  if (inputs.length >= 1 && inputs.length <= 6 && /c[o\u00f3]digo|verification code|verify your email|confira seu e-mail|we sent|enviamos/i.test(body) && !/Digite seu e-mail|Enter your email/i.test(body)) return true;
  return false;
};

export async function otpKind(page) {
  return page.evaluate((fnSrc) => {
    const fn = eval('(' + fnSrc + ')');
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && el.getAttribute('readonly') === null;
    const inputs = [...document.querySelectorAll('input')].filter(i => vis(i) && enabled(i) && !/^(hidden|checkbox|radio|email|password|search|file|submit)$/i.test(i.type || 'text'));
    const ones = inputs.filter(i => Number(i.maxLength) === 1);
    if (ones.length >= 4) return 'multi';
    const label = (i) => [i.getAttribute('autocomplete'), i.getAttribute('inputmode'), i.name, i.id, i.getAttribute('placeholder'), i.getAttribute('aria-label')].join(' ');
    const single = inputs.find(i => /one-time-code|numeric|code|c[o\u00f3]digo|otp|verifica|pin/i.test(label(i)) || (Number(i.maxLength) >= 4 && Number(i.maxLength) <= 8));
    if (single) return 'single';
    if (inputs.length >= 1 && inputs.length <= 6 && fn()) return 'single';
    return null;
  }, OTP_PAGE_FN.toString()).catch(() => null);
}

// clica no link "Informe o codigo de validacao" da tela "Confira seu e-mail" para abrir o passo do codigo
async function openCodeStep(page) {
  const clicked = await page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const direct = document.querySelector('[data-action="enter-code"] button, [data-testid="enter-code"] button')
      || document.querySelector('[data-action="enter-code"], [data-testid="enter-code"]');
    if (direct && vis(direct)) { direct.click(); return true; }
    const b = [...document.querySelectorAll('button,a,[role=button]')].find(x => vis(x) && !x.disabled && /informe o c[o\u00f3]digo|enter (the )?code|use (a )?code|usar c[o\u00f3]digo|digite o c[o\u00f3]digo/i.test((x.textContent || '').trim()));
    if (b) { b.click(); return true; }
    return false;
  }).catch(() => false);
  if (!clicked) return false;
  for (let i = 0; i < 20; i++) {
    const st = await loginState(page);
    if (st && (st.step === 'code' || st.hasCodeInput)) return true;
    await sleep(300);
  }
  return false;
}

// cola o codigo no campo #code da tela de login e clica em "Verificar endereco de e-mail"
export async function enterCode(page, code, onStep) {
  const clean = String(code || '').replace(/\s+/g, '');
  if (!clean) return false;
  let st = await loginState(page);
  if (!st) return false;
  if (!(st.step === 'code' || st.hasCodeInput)) {
    const opened = await openCodeStep(page);
    if (!opened) return false;
    st = await loginState(page);
    if (!st) return false;
  }
  const filled = await page.evaluate((val) => {
    const inp = document.querySelector('#code') || document.querySelector('input[data-testid="code"]');
    if (!inp) return false;
    inp.focus();
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    set.call(inp, '');
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(inp, val);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return inp.value === val;
  }, clean).catch(() => false);
  if (!filled) return false;
  onStep && onStep('codigo colado no campo #code: ' + clean);
  await sleep(250);
  const clicked = await page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const btn = document.querySelector('[data-submit="code"] button[type="submit"], [data-submit="code"] button, [data-form="code"] button[type="submit"], button[data-testid="continue"][type="submit"]');
    if (btn && vis(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') { btn.click(); return true; }
    // botao pelo texto ("Verificar endereco de e-mail" / "Verificar codigo")
    const cand = [...document.querySelectorAll('button,[role=button],input[type=submit]')].find(b => vis(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && /verificar endere[cç]o de e-?mail|verify e-?mail|verificar c[oó]digo|verificar|confirmar/i.test(norm(b.textContent || b.value || '')));
    if (cand) { try { cand.click(); return true; } catch {} }
    const form = document.querySelector('[data-form="code"]');
    if (form) { try { form.requestSubmit(); return true; } catch {} }
    return false;
  }).catch(() => false);
  if (!clicked) await page.keyboard.press('Enter').catch(() => {});
  return true;
}

// espera o resultado do codigo: saiu de /login = ok; banner de erro = recusado
async function waitCodeResult(page, timeoutMs, sleepFn = sleep) {
  const t0 = Date.now();
  let lastErr = '';
  while (Date.now() - t0 < timeoutMs) {
    const st = await loginState(page);
    if (st) {
      if (st.path && !st.path.startsWith('/login') && !st.path.startsWith('/magic-link')) return { ok: true, st };
      if (st.err) { lastErr = st.err; return { ok: false, err: st.err, st }; }
      if (st.step === 'second_factor' || st.step === 'identity_required' || st.step === 'chooser') return { ok: true, st };
      if (st.err) lastErr = st.err;
    }
    await sleepFn(400);
  }
  return { ok: false, err: lastErr || 'sem resposta do servidor', timeout: true };
}

// ---- abre o magic link em uma nova aba do MESMO contexto (mesmos cookies) e conclui o link ----
async function openLinkTab(page, link, onStep, sleepFn) {
  const ctx = page.context();
  let lp = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      lp = await ctx.newPage();
      await lp.goto(link, { waitUntil: 'domcontentloaded', timeout: 45000 });
      return lp;
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (lp) await lp.close().catch(() => {});
      if (/ERR_BLOCKED_BY_RESPONSE|net::ERR_/i.test(msg)) {
        onStep && onStep('bloqueio ao abrir o link (' + msg.split(/\s/)[0].slice(0, 50) + ') — tentando de novo');
        await sleepFn(1200 + attempt * 1500);
        continue;
      }
      throw e;
    }
  }
  throw new Error('nao abriu o link de login (ERR_BLOCKED_BY_RESPONSE?)');
}

async function linkTabState(lp) {
  return lp.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const body = document.body?.innerText || '';
    const codeStep = !!document.querySelector('[data-step="code"][data-active]');
    const sentStep = !!document.querySelector('[data-step="sent"][data-active]');
    const codeEl = document.querySelector('[data-link-code]');
    let linkCode = '';
    if (codeEl && vis(codeEl)) {
      const c = (codeEl.innerText || codeEl.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^[A-Za-z0-9 -]{4,12}$/.test(c)) linkCode = c;
    }
    const btns = [...document.querySelectorAll('button,[role=button],a')].filter(vis);
    const texts = btns.map(b => (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const email = (document.querySelector('[data-address],.si-address')?.textContent || '').trim().toLowerCase();
    return {
      path: location.pathname,
      codeStep, sentStep, linkCode,
      texts: texts.slice(0, 20),
      addr: email,
      invalid: /couldn.t verify|n[a\u00e3]o foi poss[i\u00ed]vel verificar|link expirou|link expirado|expired|inv[a\u00e1]lido/i.test(body),
      body: body.replace(/\s+/g, ' ').trim().slice(0, 400),
    };
  }).catch(() => null);
}

async function handleLinkTab(lp, email, onStep, sleepFn = sleep) {
  const t0 = Date.now();
  let clicks = 0;
  while (Date.now() - t0 < 45000) {
    let st = null;
    try { st = await linkTabState(lp); } catch { await sleepFn(400); continue; }
    if (!st) { await sleepFn(400); continue; }
    // saiu de /login ou /magic-link = logado (ou caiu em onboarding)
    if (st.path && !/^\/(login|magic-link)/.test(st.path)) return { loggedIn: true };
    if (st.codeStep) return { codeStep: true };
    if (st.linkCode) return { code: st.linkCode };
    if (st.sentStep) {
      await lp.evaluate(() => {
        const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const direct = document.querySelector('[data-action="enter-code"] button, [data-testid="enter-code"] button')
          || document.querySelector('[data-action="enter-code"], [data-testid="enter-code"]');
        if (direct && vis(direct)) direct.click();
      }).catch(() => {});
      await sleepFn(800);
      continue;
    }
    // tela de confirmacao do magic link ("Continuar como <email>")
    const lc = email.toLowerCase();
    const confirm = st.texts.find(t => /continuar como|continue as|entrar como|log in as/i.test(t))
      || st.texts.find(t => lc && t.toLowerCase().includes(lc))
      || st.texts.find(t => /^(continuar|continue)$/i.test(t) && !/cookie/i.test(t));
    if (confirm) {
      if (clicks < 5) {
        clicks++;
        onStep && onStep('confirmando o login no link (' + confirm.slice(0, 46) + ')');
        await lp.evaluate((label) => {
          const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
          const els = [...document.querySelectorAll('button,[role=button],a')].filter(vis);
          const el = els.find(x => ((x.innerText || x.textContent || '').replace(/\s+/g, ' ').trim()) === label);
          if (el) el.click();
        }, confirm).catch(() => {});
        await sleepFn(1300);
        continue;
      }
      await sleepFn(700);
      continue;
    }
    if (st.invalid) return { invalid: true, text: st.body.slice(0, 140) };
    await sleepFn(500);
  }
  return { timeout: true };
}

// ---- aceita tudo (cookies, termos, onboarding, confirmacao de email) ate /chat ----
export async function acceptAll(page, email, { timeoutMs = 150000, onStep = () => {}, sleepFn = sleep, name = '' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastAct = '';
  const displayName = String(name || '').trim() || (String(email || '').split('@')[0] || 'user');
  while (Date.now() < deadline) {
    // TERMOS ("Vamos criar sua conta"): o checkbox e' <cds-checkbox> com <input> dentro de <label>;
    // clique sintetico via evaluate nao marca — usa clique REAL do Playwright (ou Space) e confere checked.
    try {
      const terms = await page.evaluate(() => ({ on: /Vamos criar sua conta|Algumas coisas para voc[êe] revisar|Let.s create your account/i.test(document.body?.innerText || ''), boxes: [...document.querySelectorAll('input[type=checkbox]')].filter(x => x.getBoundingClientRect().width > 0).map(x => x.checked), btn: !![...document.querySelectorAll('button')].find(b => /^criar conta$|^create account$/i.test((b.textContent || '').trim())) })).catch(() => ({ on: false }));
      if (terms.on && terms.btn) {
        for (let i = 0; i < terms.boxes.length; i++) {
          if (terms.boxes[i]) continue;
          const loc = page.locator('input[type=checkbox]').nth(i);
          await loc.click({ timeout: 5000, force: true }).catch(async () => { await loc.focus().catch(() => {}); await page.keyboard.press('Space').catch(() => {}); });
          await sleepFn(fast(350));
          if (!(await loc.isChecked().catch(() => false))) { await loc.focus().catch(() => {}); await page.keyboard.press('Space').catch(() => {}); await sleepFn(fast(250)); }
        }
        const btn = page.locator('button').filter({ hasText: /^Criar conta$|^Create account$/ }).first();
        if (await btn.count().catch(() => 0)) {
          await btn.click({ timeout: 8000 }).catch(() => {});
          onStep && onStep('onboarding: termos aceitos + Criar conta');
          await sleepFn(fast(1500));
          continue;
        }
      }
    } catch {}
    const st = await page.evaluate(({ emailArg, nameArg }) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const clickRe = (re) => {
        const els = [...document.querySelectorAll('button,a,[role=button],input[type=submit]')];
        const el = els.find(x => vis(x) && enabled(x) && !/cookie/i.test(norm(x.textContent || x.value || '')) && re.test(norm(x.textContent || x.value || '')));
        if (!el) return null;
        try { el.click(); } catch { return null; }
        return norm(el.textContent || el.value || '').slice(0, 40) || 'click';
      };
      const body = document.body?.innerText || '';
      const path = location.pathname;
      // /chat e tambem /new (o Claude as vezes cai na tela "Nova conversa") = onboarding concluido
      if (path.startsWith('/chat') || path === '/new' || path.startsWith('/new/')) return { done: true, action: 'chat' };
      // magic-link: confirmacao "Continuar como <email>"
      let b = clickRe(/^continuar como\b|^continue as\b|^entrar como\b|^log in as\b/i);
      if (!b && emailArg) b = clickRe(new RegExp('^' + String(emailArg).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i'));
      if (b) return { action: 'confirm:' + b };
      if (path.startsWith('/magic-link') && /couldn.t verify|n[a\u00e3]o foi poss[i\u00ed]vel verificar/i.test(body)) {
        b = clickRe(/log in with code|entrar com c[o\u00f3]digo|usar c[o\u00f3]digo|sign in with code|get a new link|reenviar/i);
        if (b) return { action: 'recover:' + b };
      }
      // cookies primeiro (nao bloqueiam)
      b = clickRe(/^aceitar todos os cookies$|^accept all cookies$|^aceitar tudo$|^accept all$|^aceitar todos$|^allow all$|^aceitar e continuar$|^accept and continue$/i);
      if (b) return { action: 'cookies:' + b };
      // tela de termos "Vamos criar sua conta" (form data-testid="onboarding-legal-form")
      if (/Vamos criar sua conta|Let.s create your account|Create your account|Crie sua conta|Algumas coisas para voc[êe] revisar/i.test(body)) {
        // checkbox pode ser <input> ou componente (cds-checkbox / role=checkbox)
        const boxes = [...document.querySelectorAll('input[type=checkbox], [role="checkbox"], cds-checkbox')].filter(vis);
        const isChecked = (x) => x.checked === true || x.getAttribute('aria-checked') === 'true' || x.hasAttribute('checked');
        const missing = boxes.filter(x => !isChecked(x));
        if (missing.length) {
          for (const cb of missing) {
            try { (cb.closest('label') || cb).click(); } catch {}
            if (!isChecked(cb)) {
              try {
                if (cb.tagName === 'INPUT') {
                  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked').set;
                  set.call(cb, true);
                  cb.dispatchEvent(new Event('input', { bubbles: true }));
                  cb.dispatchEvent(new Event('change', { bubbles: true }));
                } else { cb.setAttribute('aria-checked', 'true'); cb.click(); }
              } catch {}
            }
          }
          return { action: 'check', checked: boxes.filter(isChecked).length, total: boxes.length };
        }
        b = clickRe(/^criar conta$|^create account$/i);
        if (b) return { action: 'create:' + b };
        // botao "Criar conta" desabilitado (ainda processando o check): espera e tenta de novo
        const btn = [...document.querySelectorAll('button')].find(x => /^criar conta$|^create account$/i.test(norm(x.textContent || '')));
        if (btn && vis(btn) && enabled(btn)) { try { btn.click(); } catch {} return { action: 'create-force' }; }
        if (btn) return { action: 'wait-create' };
      }
      // escolhas do onboarding
      b = clickRe(/^Para uso pessoal$/i) || clickRe(/^(Usar o Claude gratuitamente|Use Claude for free|Continuar gratuitamente|Start with free)$/i);
      if (b) return { action: 'onboard:' + b };
      b = clickRe(/^(Configurar depois|Set up later|Do this later|Agora n[a\u00e3]o|Maybe later|Not now)$/i);
      if (b) return { action: 'later:' + b };
      // qualquer checkbox visivel desmarcado (termos, marketing) -> marca pelo label
      const cbs = [...document.querySelectorAll('input[type=checkbox]')].filter(x => vis(x) && enabled(x) && !x.checked);
      if (cbs.length) {
        for (const cb of cbs) { try { (cb.closest('label') || cb).click(); } catch {} }
        return { action: 'check' };
      }
      // switch (ex.: compartilhar dados) - desliga no maximo 2x para nao ficar alternando
      const sw = document.querySelector('[role=switch]');
      if (sw && vis(sw) && sw.getAttribute('aria-checked') === 'true') {
        window.__mtodo_sw = window.__mtodo_sw || {};
        const key = (sw.getAttribute('aria-label') || sw.getAttribute('data-testid') || sw.id || 'sw');
        window.__mtodo_sw[key] = (window.__mtodo_sw[key] || 0) + 1;
        if (window.__mtodo_sw[key] <= 2) { sw.click(); return { action: 'switch-off' }; }
      }
      b = clickRe(/^(Pular|Skip|Pular por agora|Skip for now)$/i);
      if (b) return { action: 'skip:' + b };
      if (/nome|name/i.test(body) && !/c[o\u00f3]digo|verification code|confira seu e-mail/i.test(body)) {
        const input = [...document.querySelectorAll('input')].find(i => {
          const t = (i.getAttribute('type') || 'text').toLowerCase();
          return (t === 'text' || t === '') && vis(i) && enabled(i);
        });
        if (input && !/email/i.test((input.getAttribute('autocomplete') || '') + ' ' + (input.name || '') + ' ' + (input.id || ''))) {
          if (!input.value) {
            const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            const val = nameArg || (String(emailArg || '').split('@')[0] || 'user');
            set.call(input, val);
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            return { action: 'name' };
          }
        }
      }
      b = clickRe(/^(Concluir|Finish|Ir para o Claude|Open Claude|Come[c\u00e7]ar|Get started|Vamos l[a\u00e1]|Let.s go|Entendi|Got it|OK|Ok)$/i);
      if (b) return { action: 'finish:' + b };
      b = clickRe(/^(Continuar|Continue|Pr[o\u00f3]ximo|Next|Next step|Avan[c\u00e7]ar)$/i);
      if (b) return { action: 'continue:' + b };
      b = clickRe(/^(Ignorar|Dismiss|Fechar|Close)$/i);
      if (b) return { action: 'dismiss:' + b };
      return { action: null };
    }, { emailArg: email, nameArg: displayName }).catch(() => ({ action: null }));

    if (st.done) return true;
    if (st.action && st.action !== lastAct) {
      onStep && onStep('onboarding: ' + st.action);
      lastAct = st.action;
    }
    await sleepFn(st.action ? fast(200) : fast(250));
  }
  return await page.evaluate(() => { const p = location.pathname; return p.startsWith('/chat') || p === '/new' || p.startsWith('/new/') || p.startsWith('/onboarding'); }).catch(() => false);
}

// pede reenvio do e-mail na tela "Confira seu e-mail" e espera chegar um e-mail mais novo que o atual
async function resendAndWait(page, email, prevId, inboxUrl, onStep, sleepFn) {
  const clicked = await page.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const b = document.querySelector('[data-action="resend"] button, [data-testid="login-resend"] button')
      || document.querySelector('[data-action="resend"], [data-testid="login-resend"]');
    if (b && vis(b) && !b.disabled) { b.click(); return true; }
    return false;
  }).catch(() => false);
  if (!clicked) return null;
  onStep && onStep('reenvio solicitado — aguardando novo e-mail');
  let wait = 2000;
  for (let i = 0; i < 12; i++) {
    await sleepFn(wait);
    wait = Math.min(Math.round(wait * 1.5), 6000);
    const m = await newestMessage(email, inboxUrl).catch(() => null);
    if (m && (Number(m.id) !== Number(prevId)) && (m.code || m.link)) return m;
  }
  return null;
}

const LINK_PAGE_RE = /^\/(?:login|magic-link)/;

// ---- completa o login a partir do e-mail (codigo e/ou link) e aceita tudo ----
export async function completeLogin(page, email, mail, opts = {}) {
  const sleepFn = opts.sleep || sleep;
  const onStep = opts.onStep || (() => {});
  const inboxUrl = opts.inboxUrl;

  let current = mail;
  let finalPage = null;
  let lastReason = '';

  for (let round = 0; round < 3 && !finalPage; round++) {
    // A) codigo do e-mail SO quando NAO ha link (o link e' o caminho que funciona; codigo e' fallback)
    if (current.code && !current.link) {
      const entered = await enterCode(page, current.code, onStep);
      if (entered) {
        onStep('codigo enviado — aguardando o Claude verificar');
        const res = await waitCodeResult(page, 30000, sleepFn);
        if (res.ok) { finalPage = page; break; }
        onStep('codigo recusado' + (res.err ? ' (' + res.err + ')' : '') + (current.link ? ' — indo pelo link do e-mail' : ''));
        lastReason = 'codigo recusado: ' + (res.err || 'sem resposta');
      }
    }

    // B) abre o magic link em nova aba (mesmo contexto/cookies)
    if (current.link) {
      onStep('abrindo o link do e-mail (id ' + current.id + ') em nova aba');
      let lp = null;
      try {
        lp = await openLinkTab(page, current.link, onStep, sleepFn);
        const r = await handleLinkTab(lp, email, onStep, sleepFn);
        if (r.loggedIn) {
          onStep('link confirmou o login direto no Claude');
          finalPage = lp;
          break;
        }
        if (r.code || r.codeStep) {
          const c = r.code || current.code || null;
          onStep(r.code ? 'link exibiu o codigo ' + r.code + ' — vou colar na tela de login' : 'link caiu na tela de codigo');
          let ok = false;
          if (c && r.codeStep) {
            // a propria aba do link ja esta no formulario de codigo
            await enterCode(lp, c, onStep);
            const res = await waitCodeResult(lp, 25000, sleepFn);
            ok = res.ok;
            if (!ok) lastReason = 'codigo no link recusado: ' + (res.err || 'sem resposta');
          }
          if (!ok && c) {
            // cola o codigo na aba original do /login (ela abre o passo do codigo sozinha)
            const targets = [page];
            if (lp && lp !== page && !lp.isClosed()) targets.push(lp);
            for (const target of targets) {
              if (await enterCode(target, c, onStep)) {
                const res = await waitCodeResult(target, 30000, sleepFn);
                ok = res.ok;
                if (ok) { finalPage = target; break; }
                lastReason = 'codigo recusado: ' + (res.err || 'sem resposta');
                onStep('codigo recusado' + (res.err ? ' (' + res.err + ')' : ''));
              }
            }
            if (ok) break;
          }
          if (lp && lp !== page && !lp.isClosed()) await lp.close().catch(() => {});
        } else if (r.invalid) {
          lastReason = 'link recusado/expirado';
          onStep('link recusado ou expirado — vou pedir reenvio');
          if (lp && !lp.isClosed()) await lp.close().catch(() => {});
        } else {
          lastReason = 'link nao concluiu a tempo';
          onStep('link nao confirmou a tempo — tentando de novo');
          if (lp && !lp.isClosed()) await lp.close().catch(() => {});
        }
      } catch (e) {
        lastReason = String((e && e.message) || e).slice(0, 140);
        onStep('erro no link: ' + lastReason);
        if (lp && !lp.isClosed()) await lp.close().catch(() => {});
      }
    }

    // C) fallback: tenta o codigo do e-mail na tela de login (abre o passo do codigo se preciso)
    if (!finalPage && current.code && await enterCode(page, current.code, onStep)) {
      const res = await waitCodeResult(page, 30000, sleepFn);
      if (res.ok) { finalPage = page; break; }
      lastReason = 'codigo recusado: ' + (res.err || 'sem resposta');
      onStep('codigo recusado' + (res.err ? ' (' + res.err + ')' : ''));
    }

    // D) sem sucesso: pede reenvio na tela de login e busca um e-mail mais novo
    if (!finalPage) {
      const newer = await resendAndWait(page, email, current.id, inboxUrl, onStep, sleepFn);
      if (newer) { current = newer; onStep('novo e-mail recebido (id ' + newer.id + ')'); continue; }
      if (!lastReason) lastReason = 'sem resposta do Claude';
    }
  }

  if (!finalPage) {
    if (lastReason === 'link recusado/expirado' || /expirado|recusado/i.test(lastReason)) {
      // ultima chance: se ha codigo no e-mail atual, tenta colar
      if (current.code && await enterCode(page, current.code, onStep)) {
        const res = await waitCodeResult(page, 25000, sleepFn);
        if (res.ok) finalPage = page;
      }
    }
  }
  if (!finalPage) throw new Error('login nao concluiu: ' + (lastReason || 'link/codigo sem resposta'));

  // nome da conta: padrao do Claude (prefixo do e-mail) — sem mudar nome
  const displayName = String(opts.name || '').trim() || (String(email || '').split('@')[0] || 'user');

  // aceita tudo (termos, cookies, onboarding) ate cair em /chat
  onStep('aceitando tudo ate entrar no Claude');
  const inChat = await acceptAll(finalPage, email, { timeoutMs: opts.acceptTimeoutMs || 150000, onStep, sleepFn, name: displayName });

  // conclui o onboarding (inclusive a tela de termos "Vamos criar sua conta" que aparece DEPOIS do /chat)
  // ate a pagina ficar de fato em /chat (confirma 2x, porque o Claude as vezes redireciona de volta)
  let o = null;
  for (let round = 0; round < 6; round++) {
    o = o || await org(finalPage).catch(() => null);
    const cur = await finalPage.evaluate(() => location.pathname).catch(() => '');
    const isChat = (p) => p.startsWith('/chat') || p === '/new' || p.startsWith('/new/');
    if (isChat(cur)) {
      await sleepFn(fast(1200));
      const cur2 = await finalPage.evaluate(() => location.pathname).catch(() => '');
      if (isChat(cur2)) { if (!o) o = await org(finalPage).catch(() => null); break; }
    }
    onStep('onboarding pendente (' + (cur || '?') + ') - concluindo...');
    await acceptAll(finalPage, email, { timeoutMs: 30000, onStep, sleepFn, name: displayName });
    await sleepFn(fast(800));
    if (!o) o = await org(finalPage).catch(() => null);
  }
  if (!o) {
    const curNow = await finalPage.evaluate(() => location.pathname).catch(() => '');
    if (!/^\/(chat|new)/.test(curNow)) {
      let chatUrl = 'https://claude.ai/chat';
      try { const u = new URL(finalPage.url()); chatUrl = u.origin + '/chat'; } catch {}
      await finalPage.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }
    for (let i = 0; i < 6 && !o; i++) { o = await org(finalPage).catch(() => null); if (!o) await sleepFn(1000); }
  }
  if (!o && !inChat) {
    const snippet = await finalPage.evaluate(() => (document.body?.innerText || '').slice(0, 200)).catch(() => '');
    onStep('aviso: org nao apareceu (pagina: ' + String(snippet).replace(/\s+/g, ' ').trim().slice(0, 90) + ')');
  }

  // instala o plugin/skill Caveman por padrao em toda conta (desliga com opts.caveman === false)
  let caveman = null;
  if (o && opts.caveman !== false) {
    try {
      caveman = await installCaveman(finalPage, o, { onStep, timeoutMs: opts.cavemanTimeoutMs || 45000, preferences: opts.cavemanPreferences !== false });
      if (caveman.ok) onStep('caveman: instalado e ativado');
      else onStep('caveman: aviso — ' + String(caveman.error || 'nao instalou'));
    } catch (e) {
      caveman = { ok: false, error: String((e && e.message) || e).slice(0, 120) };
      onStep('caveman: aviso — ' + caveman.error);
    }
  }
  // se o login terminou em outra aba (magic link), deixa a pagina ORIGINAL do chamador logada em /chat
  if (finalPage && finalPage !== page) {
    try {
      let chatUrl = 'https://claude.ai/chat';
      try { const u = new URL(finalPage.url()); chatUrl = u.origin + '/chat'; } catch {}
      await page.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
      await sleepFn(fast(700));
      if (!finalPage.isClosed()) await finalPage.close().catch(() => {});
    } catch {}
  }
  return { ok: !!o, org: o, linkId: current.id, code: current.code || null, name: displayName, caveman };
}

// ---- login por cookie salvo (sem e-mail): reusa a sessao do claude.ai ----
export async function cookieLogin(page, opts = {}) {
  const onStep = opts.onStep || (() => {});
  const sleepFn = opts.sleep || sleep;
  try {
    await gotoClaude(page, '/chat', onStep);
    let o = null;
    for (let i = 0; i < 4 && !o; i++) {
      o = await org(page).catch(() => null);
      if (!o) await sleepFn(700);
    }
    if (o) { onStep('sessao restaurada por cookie (sem e-mail)'); return { ok: true, org: o, via: 'cookie' }; }
    return { ok: false };
  } catch { return { ok: false }; }
}

export async function login(page, account, opts = {}) {
  const sleepFn = opts.sleep || sleep;
  const onStep = opts.onStep || (() => {});
  const email = account.email;
  if (!email) throw new Error('conta sem e-mail');

  await gotoClaude(page, '/login', onStep);
  onStep('abrindo /login');
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => 1));
  await gotoClaude(page, '/login', onStep);
  // guarda o id do e-mail mais antigo ANTES de pedir o link (pra nao usar codigo/link expirado de tentativa anterior)
  let prevMailId = 0;
  try { const old = await newestMessage(email, opts.inboxUrl); if (old && old.id) prevMailId = Number(old.id) || 0; } catch {}
  let sub = await submitEmailAndWait(page, email, onStep);
  if (sub && sub.unavailable) {
    // "Claude nao esta disponivel para novos usuarios": troca de saida (gateway/proxy) e tenta de novo
    const px = nextProxy(0);
    onStep('aviso: Claude nao esta disponivel para novos usuarios' + (px ? ' — trocando saida (' + px.server + ')' : ' — sem proxy configurado; tentando com outro perfil/navegador'));
    if (opts.onUnavailable) { try { await opts.onUnavailable({ proxy: px }); } catch {} }
    sub = await submitEmailAndWait(page, email, onStep);   // segunda tentativa (o chamador pode ter recriado o contexto com proxy novo)
  }
  if (!sub.ok) {
    const snippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 240)).catch(() => '');
    throw new Error('tela "Confira seu e-mail" nao apareceu (' + (sub.reason || 'timeout') + '): ' + String(snippet).replace(/\s+/g, ' ').trim().slice(0, 140));
  }
  onStep('tela "Confira seu e-mail" aberta');

  // pega o e-mail mais novo do Claude no inbox (link e/ou codigo) — exige id MAIOR que o anterior (ignora link/codigo velho)
  let mail = null;
  let staleMail = null;
  let waitMs = fast(700);
  for (let i = 0; i < 22 && !mail; i++) {
    const m = await newestMessage(email, opts.inboxUrl).catch(() => null);
    if (m) {
      if (!prevMailId || Number(m.id) > prevMailId) mail = m;
      else { staleMail = m; }
    }
    if (!mail) await sleepFn(waitMs);
    waitMs = Math.min(Math.round(waitMs * 1.45), 4000);
  }
  // se nada novo chegou a tempo, aceita o que houver (mas avisa)
  if (!mail && staleMail) { mail = staleMail; onStep('aviso: so encontrei e-mail antigo (id ' + staleMail.id + ') — tentando mesmo assim'); }
  if (!mail && opts.latestMagicLink) {
    for (let i = 0; i < 6 && !mail; i++) {
      const m = await opts.latestMagicLink(email).catch(() => null);
      if (m) mail = { id: m.id, link: m.link, links: [m.link], code: m.code || null };
      else await sleepFn(waitMs);
    }
  }
  if (!mail) throw new Error('sem e-mail do Claude no inbox (link/codigo)');
  onStep('e-mail do Claude recebido (id ' + mail.id + ')' + (mail.code ? ' · codigo ' + mail.code : '') + (mail.link ? ' · link capturado' : ''));

  return completeLogin(page, email, mail, {
    onStep, sleepFn, inboxUrl: opts.inboxUrl, acceptTimeoutMs: opts.acceptTimeoutMs,
    name: account.name || opts.name || null,
    caveman: opts.caveman, cavemanTimeoutMs: opts.cavemanTimeoutMs,
  });
}
