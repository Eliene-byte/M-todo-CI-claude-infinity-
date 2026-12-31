// src/core/chatflow.js — envio de mensagem no chat do claude.ai com robustez (usado por task/failover/watch).
// Trata os erros comuns do chat:
//  - composer nao pronto / aba em /new ou /chat/... (espera e clica)
//  - botao de enviar ausente (fallback Enter)
//  - 403/Cloudflare/HTML de bloqueio (relanca com flag cloudflare)
//  - resposta vazia ou stream cortado (relanca com flag empty)
//  - limite/429 (relanca com flag limit -> failover troca de conta e continua)
//  - erro de rede no meio (relanca retryable -> tenta de novo/troca)
import { matchExhaustText } from './usage.js';
import { fast, fastDelay } from './rapid.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export const CHAT_ERRORS = {
  LIMIT: 'limit', CLOUDFLARE: 'cloudflare', EMPTY: 'empty', NETWORK: 'network', NO_COMPOSER: 'no-composer', SEND_FAILED: 'send-failed',
};

function err(msg, code, extra = {}) { const e = new Error(msg); e.code = code; Object.assign(e, extra); return e; }

/** Garante o composer pronto: espera ProseMirror/contenteditable, clica e foca. */
export async function ensureComposer(page, { timeoutMs = 45000, log = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const st = await page.evaluate(() => {
        const el = document.querySelector('.ProseMirror, [contenteditable="true"], textarea[placeholder]');
        const visible = el && el.getBoundingClientRect().width > 10;
        const url = location.href;
        const blocked = /cloudflare|challenge|Just a moment|cf-chl/i.test(document.body?.innerText || '');
        return { has: !!visible, url, blocked };
      });
      if (st.has) return st;
      if (st.blocked) throw err('Cloudflare/challenge bloqueou o chat', CHAT_ERRORS.CLOUDFLARE, { url: st.url });
      last = st;
    } catch (e) { if (e && e.code === CHAT_ERRORS.CLOUDFLARE) throw e; last = { error: String((e && e.message) || e) }; }
    await sleep(fast(800));
  }
  throw err('composer nao apareceu (' + JSON.stringify(last || {}).slice(0, 120) + ')', CHAT_ERRORS.NO_COMPOSER);
}

/** Envia o texto e retorna { sent, via }. Nao espera a resposta. */
export async function sendMessage(page, text, { log = () => {}, timeoutMs = 45000 } = {}) {
  await ensureComposer(page, { timeoutMs, log });
  // marca o tamanho do turno atual (pra waitForResponse saber que a resposta e NOVA e nao a anterior)
  const before = await page.evaluate(() => {
    const main = document.querySelector('main')?.innerText || document.body?.innerText || '';
    const idx = Math.max(main.lastIndexOf('Você disse:'), main.lastIndexOf('You said:'));
    const turn = idx >= 0 ? main.slice(idx) : main;
    return { turnLen: turn.length };
  }).catch(() => ({ turnLen: null }));
  const pm = page.locator('.ProseMirror, [contenteditable="true"], textarea[placeholder]').first();
  await pm.click({ timeout: 10000 }).catch(() => {});
  await page.keyboard.type(text, { delay: fastDelay(8, 25) });
  await sleep(fastDelay(250, 550));
  let via = 'enter';
  const btn = page.locator('button[aria-label="Enviar mensagem"], button[aria-label="Send message"]').first();
  if (await btn.count().catch(() => 0)) {
    const disabled = await btn.isDisabled().catch(() => false);
    if (!disabled) { await btn.click({ timeout: 6000 }).catch(() => {}); via = 'button'; }
  }
  if (via === 'enter') await page.keyboard.press('Enter');
  // confirma que a mensagem saiu (composer limpou OU a bolha "Você disse" apareceu)
  for (let i = 0; i < 20; i++) {
    const st = await page.evaluate(() => {
      const el = document.querySelector('.ProseMirror, [contenteditable="true"], textarea[placeholder]');
      const val = el ? (el.innerText || el.value || '') : '';
      const body = document.body?.innerText || '';
      const blocked = /cloudflare|challenge|Just a moment|cf-chl/i.test(body);
      return { cleared: !val || !val.trim(), said: /Você disse:|You said:|Claude respondeu|Claude answered/i.test(body), blocked };
    }).catch(() => null);
    if (st && st.blocked) throw err('Cloudflare/challenge ao enviar', CHAT_ERRORS.CLOUDFLARE);
    if (st && (st.cleared || st.said)) return { sent: true, via, beforeTurnLen: before ? before.turnLen : null };
    await sleep(fast(400));
  }
  throw err('mensagem nao saiu (composer nao limpou e sem bolha)', CHAT_ERRORS.SEND_FAILED);
}

/**
 * Espera a resposta: retorna { ok, done, text, partial, limit, empty, cut }.
 * - detecta limite (texto/429) -> limit true
 * - espera "O Claude respondeu"/"Claude answered" e o texto crescer/estabilizar
 * - stream cortado (botao Parar sumiu sem "Claude respondeu" e texto parou) -> cut true
 */
export async function waitForResponse(page, { timeoutMs = 240000, minLen = 20, log = () => {}, beforeTurnLen = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastText = '', stableTicks = 0, limitHit = false, sawAnswer = false;
  const t0 = Date.now();
  // se antes de enviar ja existia uma resposta antiga, ignora ate o turno MUDAR (turnLen diferente)
  let sawNewTurn = beforeTurnLen === null;
  while (Date.now() < deadline) {
    let st;
    try {
      st = await page.evaluate(() => {
        const body = document.body?.innerText || '';
        const main = document.querySelector('main')?.innerText || body;
        const lastTurn = txt => {
          // pega o ULTIMO turno (depois do ultimo "Você disse:") — ignora respostas antigas
          const idx = Math.max(txt.lastIndexOf('Você disse:'), txt.lastIndexOf('You said:'));
          return idx >= 0 ? txt.slice(idx) : txt;
        };
        const fullTurn = lastTurn(main);
        const turn = lastTurn(main);
        const marks = [...turn.matchAll(/O Claude respondeu:|Claude answered:/g)];
        let text = '';
        if (marks.length) {
          const start = marks[marks.length - 1].index + marks[marks.length - 1][0].length;
          text = turn.slice(start);
          const cuts = [text.indexOf('Você disse:'), text.indexOf('You said:'), text.indexOf('O Claude é uma IA'), text.indexOf('Claude is an AI')].filter(i => i > 0);
          if (cuts.length) text = text.slice(0, Math.min(...cuts));
          // corta rodape de UI ("agora HH:MM", "O Claude terminou a resposta") e controles
          text = text.replace(/[\uE000-\uF8FF]/g, ' ').replace(/\s*agora\s*\d{1,2}:\d{2}\s*$/i, '').replace(/O Claude terminou a resposta\s*$/i, '').replace(/\s+/g, ' ').trim();
        }
        const stopBtn = [...document.querySelectorAll('button')].some(b => /^(parar|stop|parar resposta|stop response)/i.test((b.getAttribute('aria-label') || b.getAttribute('data-testid') || b.textContent || '').trim()));
        const bodyHit = /limite|limit|usage|resets|esgot|atingiu|too many|exceeded/i.test(turn);
        return { text, sawAnswer: marks.length > 0, stopBtn, bodyHit, bodyTail: body.slice(-200), cleared: true, said: true, has: true, blocked: false, url: location.href, turnLen: turn.length, fullTurn };
      });
    } catch (e) { await sleep(fast(700)); continue; }
    if (st.bodyHit) { limitHit = true; lastText = st.text || ''; break; }
    // espera o turno NOVO (evita pegar a resposta anterior)
    if (beforeTurnLen !== null && !sawNewTurn) {
      if (typeof st.turnLen === 'number' && st.turnLen !== beforeTurnLen) sawNewTurn = true;
      await sleep(fast(600)); continue;
    }
    if (st.sawAnswer) {
      sawAnswer = true;
      if (st.text !== lastText) { lastText = st.text; stableTicks = 0; }
      else stableTicks++;
      // pronto: o botao Parar sumiu E o texto parou de crescer (estabilizou) — nao corta resposta no meio
      if (!st.stopBtn && lastText.length >= minLen && stableTicks >= 1) break;
      if (!st.stopBtn && lastText.length > 0 && stableTicks >= 3) break;
    } else {
      // sem "Claude respondeu" ainda: guarda o texto que apareceu (pode estar em stream)
      if (st.text) lastText = st.text;
    }
    await sleep(fast(1200));
  }
  const st = await page.evaluate(() => ({
    body: (document.body?.innerText || '').slice(-300),
    stop: [...document.querySelectorAll('button')].some(b => /parar|stop/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || ''))),
    saw: /O Claude respondeu:|Claude answered:/.test((document.querySelector('main')?.innerText || '') + (document.body?.innerText || '') + ' O Claude respondeu: '),
    text: (() => {
      const main = document.querySelector('main')?.innerText || '';
      let marks = [...main.matchAll(/O Claude respondeu:|Claude answered:/g)];
      if (!marks.length) marks = [{ index: 0, 0: '' }];
      const start = marks[marks.length - 1].index + marks[marks.length - 1][0].length;
      let t = main.slice(start);
      const cuts = [t.indexOf('Você disse:'), t.indexOf('You said:'), t.indexOf('O Claude é uma IA'), t.indexOf('Claude is an AI')].filter(i => i > 0);
      if (cuts.length) t = t.slice(0, Math.min(...cuts));
      return t.replace(/\s+/g, ' ').trim();
    })(),
  })).catch(() => ({}));
  const limit = limitHit || !!matchExhaustText(st.body || '');
  const text = lastText || st.text || '';
  const saw = sawAnswer || !!(st && st.saw);
  const empty = saw && text.trim().length === 0;
  // stream cortado: o botao "Parar" ainda esta ativo no fim do timeout (a resposta nunca terminou)
  const cut = !limit && !empty && st.stop === true && text.trim().length > 0;
  const ok = !limit && !empty && !cut;
  const res = { ok, done: saw && !empty, text, partial: text, limit, empty, cut, elapsedMs: Date.now() - t0 };
  if (process.env.MTODO_DEBUG_CHATFLOW) console.log('[chatflow]', JSON.stringify({ limit, empty, cut, ok, stop: st && st.stop, saw, text: text.slice(0, 40), timeout: Date.now() - t0 >= timeoutMs }));
  return res;
}
