// src/core/availability.js — detecta e contorna o bloqueio "Claude nao esta disponivel para novos usuarios no momento".
// Esse aviso e' um bloqueio de SAIDA (IP/regiao): o claude.ai fecha o cadastro para novos usuarios naquele IP.
// Como contornar: trocar a saida (proxy/gateway rotativo com {session} -> cada conta em IP/regiao diferente) e,
// se nao houver saida nova, esperar e tentar de novo (cooldown com backoff). O aviso NAO e' ban de conta.
//
// Fluxo: ao detectar o texto no /login (PT/EN), o login:
//   1) se ha proxy/gateway configurado -> marca para trocar de sessao (bucket novo = {session} novo = IP novo) e repete
//   2) sem proxy -> avisa e lanca erro claro (INDISPONIVEL) — nao martela o mesmo IP a toa
//   3) o generator/farm tratam erro.unavailable: aborta a leva, o operador roda `proxies rotate on` ou espera
import { listProxies, isRotating, proxyForBucket } from './proxies.js';

export const UNAVAILABLE_PATTERNS = [
  /n[ãa]o est[áa] dispon[íi]vel para novos usu[áa]rios/i,
  /not (currently )?available (for|to) new (users|signups?)/i,
  /unavailable for new users/i,
  /disponibilidade em breve/i,
  /expand our availability/i,
  /temporarily unavailable for new/i,
];

export function isUnavailable(body) {
  const t = String(body || '');
  for (const re of UNAVAILABLE_PATTERNS) { const m = t.match(re); if (m) return t.slice(Math.max(0, m.index - 60), m.index + m[0].length + 80).replace(/\s+/g, ' ').trim(); }
  return null;
}

/** Proxy para a proxima tentativa: rotativo -> sessao aleatoria ({session} expande); senao -> proximo da lista. */
export function nextProxy(attempt = 0) {
  const px = listProxies();
  if (!px.length) return null;
  if (isRotating()) return proxyForBucket(Math.floor(Math.random() * 256) + attempt);
  return px[attempt % px.length];
}

/** Pais mais propenso a liberar novos usuarios (EUA). */
export const US_LOCALE = { locale: 'en-US', timezone: 'America/New_York' };

/**
 * Executa fn({proxy, locale, timezone, attempt}) com retry em caso de indisponibilidade.
 * Sem proxy: espera cooldownMs e tenta de novo (backoff); com proxy: cada tentativa usa sessao nova.
 */
export async function withAvailabilityRetry(fn, { maxAttempts = 4, log = () => {}, cooldownMs = 45000 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const proxy = nextProxy(attempt);
    const loc = listProxies().length ? US_LOCALE : null;
    log('  tentativa ' + (attempt + 1) + '/' + maxAttempts + (proxy ? ' · proxy ' + proxy.server : ' · sem proxy') + (loc ? ' · locale ' + loc.locale : ''));
    try {
      const r = await fn({ proxy, locale: loc ? loc.locale : null, timezone: loc ? loc.timezone : null, attempt });
      if (r && r.unavailable) {
        lastErr = new Error('INDISPONIVEL: ' + r.unavailable);
        log('  bloqueio "novos usuarios" — ' + (proxy ? 'trocando de saida' : 'aguardando ' + Math.ceil(cooldownMs / 1000) + 's'));
        if (!proxy) await new Promise(res => setTimeout(res, cooldownMs));
        continue;
      }
      return r;
    } catch (e) {
      lastErr = e;
      const hit = isUnavailable((e && e.message) || '');
      if (!hit) throw e;
      log('  bloqueio detectado (' + hit.slice(0, 70) + ') — ' + (proxy ? 'trocando de saida' : 'aguardando ' + Math.ceil(cooldownMs / 1000) + 's'));
      if (!proxy) await new Promise(res => setTimeout(res, cooldownMs));
    }
  }
  throw lastErr || new Error('INDISPONIVEL: Claude nao esta disponivel para novos usuarios no momento. Use gateway rotativo: m-todo proxies add "http://user-session-{session}:pass@gateway:porta" ; m-todo proxies rotate on');
}
