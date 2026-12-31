// src/core/usage.js — detecta se a conta Claude ESGOTOU (limite de uso / 429 / tela de "limite atingido").
// Sinais usados (multi-camada):
//   1) API /api/organizations/{org}/usage (ou variantes) — se a conta expor numeros, checa percentual/fim
//   2) fetch feito pela PAGINA (os endpoints reais que o frontend usa) — captura 429 e limites recentes
//   3) DOM: texto de limite/limite atingido/conversa atingiu o limite/"You've reached your limit"
// A resposta tem: { exhausted, reason, detail, org }.
export const EXHAUST_PATTERNS = [
  /limite (di[aá]rio|semanal|de uso|atingido|excedido)/i,
  /atingiu (o )?limite/i,
  /esgotou (o )?(limite|uso|cr[eé]dito)/i,
  /conversa(ç|cao) atingiu (o )?limite/i,
  /limite de (mensagens|mensagens gratuitas|uso)/i,
  /you['’]?ve (reached|hit) (your )?(usage |message )?limit/i,
  /usage limit/i,
  /message limit/i,
  /resets? (in|at) ?\d/i,
  /tente novamente (mais tarde|em \d)/i,
  /too many (requests|messages)/i,
  /limite atingido/i,
];

/** Confere o DOM da pagina atual; retorna o trecho que casou (ou null). */
export async function domExhausted(page) {
  try {
    const txt = await page.evaluate(() => (document.body?.innerText || '').slice(0, 6000));
    for (const re of EXHAUST_PATTERNS) {
      const m = txt.match(re);
      if (m) return { hit: true, sample: (txt.slice(Math.max(0, m.index - 60), m.index + 120) || '').replace(/\s+/g, ' ').trim() };
    }
    return { hit: false };
  } catch { return { hit: false }; }
}

/** Chamadas a API de uso/limites. Usa os endpoints conhecidos e tolera 404 (so ignora). */
export async function apiExhausted(page, org) {
  if (!org) return { hit: false };
  const urls = [
    '/api/organizations/' + org + '/usage',
    '/api/organizations/' + org + '/usage_limits',
    '/api/organizations/' + org + '/rate_limits',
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
      if (r.s === 429 || r.s === 403) return { hit: true, via: 'http ' + r.s, url: u };
      if (r.s === 200 && r.t) {
        try {
          const j = JSON.parse(r.t);
          // heuristica: campos numericos de limite quando existirem
          const flat = JSON.stringify(j).toLowerCase();
          if (/(exhaust|reached|limit_reached|over_limit)/.test(flat)) return { hit: true, via: 'api ' + u };
          if (typeof j.limit === 'number' && typeof j.remaining === 'number' && j.limit > 0 && j.remaining <= 0) return { hit: true, via: 'remaining=0 ' + u };
          if (typeof j.percentage === 'number' && j.percentage >= 100) return { hit: true, via: 'percentage>=100 ' + u };
        } catch {}
      }
    } catch {}
  }
  return { hit: false };
}

/** Combinado: API + DOM. */
export async function checkAccountExhausted(page, org) {
  const api = await apiExhausted(page, org).catch(() => ({ hit: false }));
  if (api.hit) return { exhausted: true, reason: 'api', detail: api };
  const dom = await domExhausted(page).catch(() => ({ hit: false }));
  if (dom.hit) return { exhausted: true, reason: 'dom', detail: dom };
  return { exhausted: false };
}
