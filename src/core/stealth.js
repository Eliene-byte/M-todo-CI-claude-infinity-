// src/core/stealth.js — blindagem anti-ban
// Regras que reduzem sinal de automacao no ciclo de rotacao.
// Nada aqui promete anonimato total; e higiene de comportamento + ritmo.
export const rules = {
  // ritmo: nunca trocar de conta em rajada
  minGapBetweenSwitchesMs: 15_000,      // troca rapida: 15s entre contas (o teto real fica no pace.js)
  jitterMs: 5_000,                       // aleatoriedade +-5s
  maxSwitchesPerHour: 20,                // teto de rotacoes/hora (pace.js ainda limita a 15/h por padrao)
  // atraso humano antes de acoes
  humanize: { minMs: 60, maxMs: 220 },
  // dia/noite: reduz atividade em horario de pico?
  quietHours: null,                      // ex: [0, 6]
  // fingerprint: 1 perfil persistente por conta (nao trocar user-agent)
  perAccountProfile: true,
  // links: sempre reemitir, nunca reusar
  freshLinkOnly: true,
  // rotacao por uso: espalha chamadas (round-robin) em vez de esgotar uma conta
  spreadUsage: true,
};

const lastSwitch = { t: 0, count: 0, hourStart: 0 };

export function canSwitch(now = Date.now()) {
  if (now - lastSwitch.t < rules.minGapBetweenSwitchesMs) return { ok: false, waitMs: rules.minGapBetweenSwitchesMs - (now - lastSwitch.t) };
  return { ok: true };
}

export function markSwitch(now = Date.now()) {
  lastSwitch.t = now; lastSwitch.count++;
  if (now - lastSwitch.hourStart > 3600_000) { lastSwitch.hourStart = now; lastSwitch.count = 0; }
}

export function jitter(rng = Math.random) { return Math.round(rules.humanize.minMs + rng() * (rules.humanize.maxMs - rules.humanize.minMs)); }

export function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export async function humanPause(rng = Math.random) { await sleep(jitter(rng)); }

export function checkRate(now = Date.now()) {
  if (now - lastSwitch.hourStart > 3600_000) return { ok: true };
  return { ok: lastSwitch.count < rules.maxSwitchesPerHour, count: lastSwitch.count };
}
