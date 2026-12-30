// Claude Web (validado 2026-12-30, 10/10)
import { randomUUID } from 'node:crypto';
import { resolve as resolveCaptcha, installCaptchaHook } from '../core/captcha.js';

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

export async function login(page, account, opts = {}) {
  const sleepFn = opts.sleep || sleep;
  const onStep = opts.onStep || (() => {});
  const latestMagicLink = opts.latestMagicLink;
  const email = account.email;
  if (!latestMagicLink) throw new Error('latestMagicLink ausente (worker precisa passar)');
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
  onStep('enviando o magic link (hCaptcha invisivel)');

  // espera "Confira seu e-mail" OU o captcha aparecer (o hCaptcha so aparece aqui)
  await page.waitForFunction(
    () => /Confira seu e-mail/i.test(document.body.innerText || '') || !!document.querySelector('iframe[src*="hcaptcha"], .h-captcha'),
    { timeout: 30000 }
  ).catch(() => {});

  // captcha: com servico configurado resolve automatico; senao espera o humano (ou passa sozinho se invisivel)
  const cap = await resolveCaptcha(page, { log: (m) => onStep(m.trim()) });
  if (cap.how === 'auto') onStep('captcha resolvido automaticamente');
  else if (cap.how === 'human') onStep('captcha resolvido pelo humano');
  else if (cap.how === 'human-timeout') throw new Error('captcha nao resolvido a tempo');

  // agora sim espera a tela de confirmacao (com tempo de sobra)
  const confirmed = await page.waitForFunction(() => /Confira seu e-mail/i.test(document.body.innerText || ''), { timeout: 180000 })
    .then(() => true).catch(() => false);
  if (!confirmed) {
    const snippet = await page.evaluate(() => (document.body?.innerText || '').slice(0, 240)).catch(() => '');
    throw new Error('tela "Confira seu e-mail" nao apareceu (a pagina diz: ' + String(snippet).replace(/\s+/g, ' ').trim().slice(0, 120) + ')');
  }

  // espera o link com backoff paciente (sem poll apertado)
  let mag = null;
  let waitMs = 1500;
  for (let i = 0; i < 12 && !mag; i++) { mag = await latestMagicLink(email); if (!mag) await sleepFn(waitMs); waitMs = Math.min(Math.round(waitMs * 1.6), 8000); }
  if (!mag) throw new Error('sem magic link no inbox');
  onStep('abrindo o link mais novo (id ' + mag.id + ')');
  let opened = false;
  for (let attempt = 0; attempt < 3 && !opened; attempt++) {
    try {
      await page.goto(mag.link, { waitUntil: 'domcontentloaded' });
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
  if (!opened) throw new Error('nao abriu o magic link (ERR_BLOCKED_BY_RESPONSE?)');

  // onboarding: so avanca quando o clique realmente acontece (botao habilitado e visivel)
  await page.waitForFunction((emailArg) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    const click = (re) => {
      const els = [...document.querySelectorAll('button,a,[role=button]')];
      const el = els.find(x => re.test((x.textContent || '').trim()) && enabled(x) && vis(x));
      if (!el) return false;
      el.click(); return true;
    };
    const body = document.body.innerText || '';
    if (location.pathname.startsWith('/chat')) return 'chat';
    if (/Vamos criar sua conta/.test(body)) {
      const cb = document.querySelector('input[type=checkbox]');
      if (cb && !cb.checked) { cb.click(); return false; }
      return click(/^\s*Criar conta\s*$/) ? 'terms' : false;
    }
    if (click(/Para uso pessoal/)) return 'pessoal';
    if (click(/Usar o Claude gratuitamente/)) return 'free';
    if (click(/^\s*Pular\s*$/)) return 'pular';
    const sw = document.querySelector('[role=switch]');
    if (sw && vis(sw)) {
      if (sw.getAttribute('aria-checked') === 'true') { sw.click(); return false; }
      return click(/^\s*Continuar\s*$/) ? 'switch' : false;
    }
    if (/nome/i.test(body)) {
      const input = [...document.querySelectorAll('input')].find(i => {
        const t = (i.getAttribute('type') || 'text').toLowerCase();
        return (t === 'text' || t === '') && vis(i) && enabled(i);
      });
      if (input) {
        if (!input.value) {
          const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          set.call(input, emailArg.split('@')[0]);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return false; // deixa o React habilitar o botao; proximo poll clica
        }
        return click(/^\s*Continuar\s*$/) ? 'name' : false;
      }
    }
    if (click(/Configurar depois/)) return 'area';
    return false;
  }, email, { timeout: 90000, polling: 150 }).catch(() => null);

  onStep('terminando onboarding');
  // a org pode demorar a aparecer depois do onboarding — espera ate 30s
  let o = null;
  for (let i = 0; i < 15 && !o; i++) {
    o = await org(page).catch(() => null);
    if (!o) await sleepFn(2000);
  }
  return { ok: !!o, org: o, linkId: mag.id };
}
