// src/core/resilience.js — metodo a prova de falha
// Retry com backoff+jitter, circuit breaker, deteccao de bloqueio e troca de rota.
import { humanPause, sleep } from './stealth.js';

export const policy = {
  maxAttempts: 6,
  baseBackoffMs: 400,
  maxBackoffMs: 30_000,
  jitterMs: 400,
  circuitThreshold: 3,     // falhas seguidas para abrir o circuito
  circuitCooldownMs: 60_000,
  rotateOn: [403, 429, 500, 502, 503, 529],  // rotaciona a rota
};

const cb = { fails: 0, openUntil: 0 };

export function circuitOpen(now = Date.now()) { return now < cb.openUntil; }
export function markFailure(now = Date.now()) {
  cb.fails++;
  if (cb.fails >= policy.circuitThreshold) { cb.openUntil = now + policy.circuitCooldownMs; cb.fails = 0; }
  return { open: circuitOpen(now), fails: cb.fails };
}
export function markSuccess() { cb.fails = 0; cb.openUntil = 0; }

// backoff exponencial + jitter
export function backoffMs(attempt, rng = Math.random) {
  const base = Math.min(policy.maxBackoffMs, policy.baseBackoffMs * 2 ** attempt);
  return Math.round(base + rng() * policy.jitterMs);
}

/**
 * Executa fn com retry e rotacao de rota.
 * rotate() e chamado quando a resposta e de bloqueio (403/429/5xx).
 */
export async function resilient(fn, { rotate, attempts = policy.maxAttempts, onAttempt } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    if (circuitOpen()) {
      await sleep(Math.max(0, cb.openUntil - Date.now()));
      markSuccess();
    }
    await humanPause();
    try {
      const r = await fn(i);
      if (r && r.status && policy.rotateOn.includes(r.status)) {
        last = r;
        markFailure();
        if (rotate) await rotate(r.status);
        await sleep(backoffMs(i));
        continue;
      }
      if (r && r.ok === false && r.retryable) { markFailure(); await sleep(backoffMs(i)); continue; }
      markSuccess();
      return r;
    } catch (e) {
      last = { ok: false, error: String(e.message || e), retryable: true };
      markFailure();
      onAttempt?.(i, last);
      await sleep(backoffMs(i));
    }
  }
  return last || { ok: false, error: 'falhou apos retries' };
}

// deteccao de bloqueio por IP (heuristica): se todos os alvos responderem 403/429
export function looksBlocked(statuses) {
  if (!statuses.length) return false;
  const bad = statuses.filter(s => policy.rotateOn.includes(s)).length;
  return bad / statuses.length >= 0.6;
}
