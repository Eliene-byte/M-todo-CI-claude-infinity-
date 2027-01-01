// src/core/usage.js — detecta se a conta Claude ESGOTOU (limite de uso) de forma garantida.
// Camadas (todas em paralelo, qualquer uma que acusar = esgotada):
//   1) API: /api/organizations, /usage|/usage_limits|/rate_limits|/limits, /chat_conversations_v2 (429/403, campos de limite)
//   2) INTERCEPTACAO de rede: um NetworkWatcher pendurado na page captura 429/403/402 de /api/ e
//      mensagens de limite em respostas (SSE completion, JSON) — pega o limite mesmo quando o front
//      mostra a tela de um jeito diferente do previsto.
//   3) DOM: texto de limite/atingiu/esgotou/you've reached your limit/usage limit/resets in...
//      + estado do COMPOSER (botao "Enviar mensagem" desabilitado ou ausente numa pagina /chat).
export const EXHAUST_PATTERNS = [
  /limite (di[aá]rio|semanal|de uso|mensagens|mensagens gratuitas|atingido|excedido)/i,
  /atingiu (o )?limite/i,
  /esgotou (o )?(limite|uso|cr[eé]dito)/i,
  /conversa(ç|cao) atingiu (o )?limite/i,
  /limite de (mensagens|uso)/i,
  /you['’]?ve (reached|hit) (your )?(usage |message |daily |weekly )?limit/i,
  /(usage|message|daily|weekly) limit (reached|exceeded|hit)/i,
  /resets? (in|at|on) ?\d/i,
  /too many (requests|messages)/i,
  /out of (messages|usage|credits|free messages)/i,
  /free messages? (left|remaining)/i,
  /limite atingido/i,
  /tente novamente (mais tarde|em \d)/i,
];

/** Verifica os patterns numa string; devolve o trecho que casou ou null. */
export function matchExhaustText(text) {
  const t = String(text || '');
  if (!t) return null;
  for (const re of EXHAUST_PATTERNS) {
    const m = t.match(re);
    if (m) return (t.slice(Math.max(0, (m.index || 0) - 60), (m.index || 0) + m[0].length + 80)).replace(/\s+/g, ' ').trim();
  }
  return null;
}

/** Confere o DOM da pagina atual (texto + estado do composer). */
export async function domExhausted(page) {
  try {
    const txt = await page.evaluate(() => (document.body?.innerText || '').slice(0, 8000));
    const hit = matchExhaustText(txt);
    if (hit) return { hit: true, sample: hit, via: 'dom-text' };
    // composer desabilitado numa tela de chat (limite atingido costuma travar o envio)
    const comp = await page.evaluate(() => {
      const onChat = /\/chat\//.test(location.pathname) || /\/new\/?$/.test(location.pathname);
      if (!onChat) return { onChat: false };
      const btns = [...document.querySelectorAll('button')];
      const send = btns.find(b => /enviar mensagem|send message/i.test(b.getAttribute('aria-label') || ''));
      const input = document.querySelector('.ProseMirror, [contenteditable="true"], textarea');
      return {
        onChat: true,
        sendFound: !!send,
        sendDisabled: !!(send && (send.disabled || send.getAttribute('aria-disabled') === 'true')),
        inputFound: !!input,
        inputDisabled: !!(input && (input.getAttribute('contenteditable') === 'false' || input.disabled === true)),
      };
    });
    if (comp.onChat && comp.inputFound && comp.inputDisabled) return { hit: true, via: 'composer-bloqueado', sample: JSON.stringify(comp) };
    if (comp.onChat && comp.sendFound && comp.sendDisabled && comp.inputDisabled) return { hit: true, via: 'composer-bloqueado', sample: JSON.stringify(comp) };
    return { hit: false };
  } catch { return { hit: false }; }
}

/** Chamadas a API de uso/limites. Tolerante a 404 (ignora) e a 200 com campo de limite. */
export async function apiExhausted(page, org) {
  if (!org) return { hit: false };
  const urls = [
    '/api/organizations/' + org + '/usage',
    '/api/organizations/' + org + '/usage_limits',
    '/api/organizations/' + org + '/rate_limits',
    '/api/organizations/' + org + '/limits',
    '/api/organizations/' + org + '/chat_conversations_v2?limit=1',
  ];
  for (const u of urls) {
    try {
      const r = await page.evaluate(async (u) => {
        try {
          const res = await fetch(u, { credentials: 'include' });
          const t = await res.text().catch(() => '');
          return { s: res.status, t: t.slice(0, 4000) };
        } catch (e) { return { s: 0, t: String(e) }; }
      }, u);
      if (!r) continue;
      if (r.s === 429 || r.s === 402) return { hit: true, via: 'http ' + r.s, url: u };
      // 403 sozinho e' bloqueio/Cloudflare, NAO limite de uso — so conta como esgotado se o corpo falar de limite
      if (r.s === 403) {
        const hit = matchExhaustText(r.t || '');
        if (hit) return { hit: true, via: 'http 403+limite', url: u, sample: hit.slice(0, 120) };
        continue;
      }
      if (r.s === 200 && r.t) {
        try {
          const j = JSON.parse(r.t);
          const flat = JSON.stringify(j).toLowerCase();
          if (/(exhaust|reached|limit_reached|over_limit|usage_limit)/.test(flat)) return { hit: true, via: 'api ' + u, sample: flat.slice(0, 120) };
          if (typeof j.limit === 'number' && typeof j.remaining === 'number' && j.limit > 0 && j.remaining <= 0) return { hit: true, via: 'remaining=0 ' + u };
          if (typeof j.percentage === 'number' && j.percentage >= 100) return { hit: true, via: 'percentage>=100 ' + u };
        } catch {}
      }
    } catch {}
  }
  return { hit: false };
}

/**
 * Watcher de rede: pendura na page e captura QUALQUER sinal de limite em respostas
 * (429/402, SSE `completion`, JSON com mensagens de limite). Guarda em .state.
 */
export function attachUsageWatcher(page) {
  const watcher = { hits: [], startedAt: Date.now(), get exhausted() { return this.hits.length > 0; }, last() { return this.hits[this.hits.length - 1] || null; } };
  try {
    page.on('response', async (r) => {
      try {
        const u = r.url();
        if (!u.includes('/api/')) return;
        const s = r.status();
        if (s === 429 || s === 402) { watcher.hits.push({ t: Date.now(), s, url: u.replace('https://claude.ai', '').slice(0, 120), via: 'http ' + s }); return; }
        if (s === 403) {
          // 403 sozinho = bloqueio/Cloudflare; so marca esgotado se o corpo disser limite/uso
          let t = ''; try { t = await r.text(); } catch {}
          const hit = matchExhaustText(t);
          if (hit) watcher.hits.push({ t: Date.now(), s, url: u.replace('https://claude.ai', '').slice(0, 120), via: 'http 403+limite', sample: hit.slice(0, 160) });
          return;
        }
        if (s >= 200 && s < 300) {
          let t = ''; try { t = await r.text(); } catch { return; }
          if (!t) return;
          const hit = matchExhaustText(t);
          if (hit && /(limit|usage|exhaust|reached|too many|message)/i.test(hit)) {
            watcher.hits.push({ t: Date.now(), s, url: u.replace('https://claude.ai', '').slice(0, 120), via: 'net-body', sample: hit.slice(0, 160) });
          }
        }
      } catch {}
    });
  } catch {}
  return watcher;
}

/** Combinado: watcher de rede + API + DOM. */
export async function checkAccountExhausted(page, org, { watcher = null } = {}) {
  if (watcher && watcher.exhausted) return { exhausted: true, reason: 'net', detail: watcher.last() };
  const api = await apiExhausted(page, org).catch(() => ({ hit: false }));
  if (api.hit) return { exhausted: true, reason: 'api', detail: api };
  const dom = await domExhausted(page).catch(() => ({ hit: false }));
  if (dom.hit) return { exhausted: true, reason: dom.via || 'dom', detail: dom };
  return { exhausted: false };
}

// padroes de BANIDO/CONT A SUSPENSA (diferente de limite de uso)
export const BAN_PATTERNS = [
  /conta (foi )?(suspensa|banida|desativada|desativado|bloqueada)/i,
  /account (has been )?(suspended|banned|disabled|deactivated)/i,
  /violat(ed|ion) of our (usage|terms)/i,
  /your account (has been )?suspended/i,
  /acesso (negado|bloqueado) permanentemente/i,
  /appeal this decision/i,
];
export function matchBanText(text) {
  const t = String(text || '');
  for (const re of BAN_PATTERNS) { const m = t.match(re); if (m) return t.slice(Math.max(0, m.index - 50), m.index + 140).replace(/\s+/g, ' ').trim(); }
  return null;
}
