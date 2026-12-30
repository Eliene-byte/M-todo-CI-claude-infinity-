// Claude Web (validado 2026-12-30, 10/10)
import { hasCaptcha, waitForHuman } from '../core/captcha.js';

const ORGS = '/api/organizations';
export const id = 'claude';
export async function valid(page) { const r = await page.request.get('https://claude.ai' + ORGS); return r.status() === 200; }
export async function org(page) { const r = await page.request.get('https://claude.ai' + ORGS); if (r.status() !== 200) return null; const j = await r.json(); return j[0]?.uuid || null; }
export async function exportConversation(page) { const o = await org(page); if (!o) return null; const r = await page.request.get('https://claude.ai/api/organizations/' + o + '/chat_conversations_v2?limit=1&light_settings=true&short_summaries=true&consistency=eventual'); if (!r.ok()) return null; const j = await r.json(); const c = j.data?.[0]; return c ? { provider: 'claude', org: o, uuid: c.uuid, name: c.name } : null; }
export async function rebuildConversation(page, conv) { const o = await org(page); if (!o || !conv) return null; const uuid = crypto.randomUUID(); const r = await page.request.post('https://claude.ai/api/organizations/' + o + '/chat_conversations', { data: { uuid, name: conv.name, name_is_placeholder: true, include_conversation_preferences: true, enabled_imagine: true } }); return r.ok() ? { provider: 'claude', org: o, uuid, name: conv.name } : null; }
export async function limits(page) { const r = await page.request.get('https://claude.ai' + ORGS); return { limited: r.status() === 429 || r.status() === 403, status: r.status() }; }
export async function gotoClaude(page, path, onStep) {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const candidates = [path, '/', '/login'];
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = candidates[attempt % candidates.length];
    try {
      const res = await page.goto('https://claude.ai' + p, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const status = res ? res.status() : 0;
      if (status === 403) {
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
  const sleep = opts.sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  const onStep = opts.onStep || (() => {});
  const latestMagicLink = opts.latestMagicLink; const email = account.email;
  await gotoClaude(page, '/login', onStep);
  onStep('abrindo /login');
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => 1));
  await gotoClaude(page, '/login', onStep);
  const inp = page.locator('input[type=email], input[name=email], input[autocomplete=email]').first();
  await inp.waitFor({ timeout: 20000 }); await inp.fill(email);
  onStep('digitando o e-mail');
  await page.locator('button').filter({ hasText: /Continuar com e-mail|Continue with email/i }).first().click();
  onStep('enviando o magic link (hCaptcha invisivel)');

  // espera "Confira seu e-mail" OU o captcha aparecer (o hCaptcha so aparece aqui)
  await page.waitForFunction(
    () => /Confira seu e-mail/i.test(document.body.innerText || '') || !!document.querySelector('iframe[src*="hcaptcha"], .h-captcha'),
    { timeout: 20000 }
  ).catch(() => {});

  // se apareceu captcha: o humano resolve na janela, o fluxo espera
  if (await hasCaptcha(page)) {
    onStep('captcha na tela — resolva na janela, o fluxo espera');
    await waitForHuman(page, { log: (m) => onStep(m.trim()) });
  }

  // agora sim espera a tela de confirmacao (com tempo de sobra)
  await page.waitForFunction(() => /Confira seu e-mail/i.test(document.body.innerText || ''), { timeout: 180000 });
  // espera o link com backoff paciente (sem poll apertado)
  let mag = null;
  let waitMs = 1500;
  for (let i = 0; i < 12 && !mag; i++) { mag = await latestMagicLink(email); if (!mag) await sleep(waitMs); waitMs = Math.min(Math.round(waitMs * 1.6), 8000); }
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
        await sleep(1500 + attempt * 1500);
        continue;
      }
      throw e;
    }
  }
  if (!opened) throw new Error('nao abriu o magic link (ERR_BLOCKED_BY_RESPONSE?)');
  await page.waitForFunction(() => {
    const click = (re) => { const els = [...document.querySelectorAll('button,a,[role=button]')]; const e = els.find(x => re.test(x.textContent || '')); if (e) { e.click(); return true; } return false; };
    const body = document.body.innerText || '';
    if (location.pathname.startsWith('/chat/')) return 'chat';
    if (/Vamos criar sua conta/.test(body)) { const cb = document.querySelector('input[type=checkbox]'); if (cb && !cb.checked) cb.click(); click(/^\s*Criar conta\s*$/); return 'terms'; }
    if (click(/Para uso pessoal/)) return 'pessoal';
    if (click(/Usar o Claude gratuitamente/)) return 'free';
    if (click(/^\s*Pular\s*$/)) return 'pular';
    const sw = document.querySelector('[role=switch]'); if (sw) { if (sw.getAttribute('aria-checked') === 'true') sw.click(); click(/^\s*Continuar\s*$/); return 'switch'; }
    if (/nome/i.test(body) && document.querySelector('input')) { const input = document.querySelector('input'); const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; set.call(input, email.split('@')[0]); input.dispatchEvent(new Event('input', { bubbles: true })); click(/^\s*Continuar\s*$/); return 'name'; }
    if (click(/Configurar depois/)) return 'area';
    return false;
  }, { timeout: 60000, polling: 120 }).catch(() => null);
  onStep('terminando onboarding');
  const o = await org(page); return { ok: !!o, org: o, linkId: mag.id };
}