// src/core/rapid.js — modo ULTRA RAPIDO: encurta todas as esperas do FLUXO (clique/tecla/polling)
// sem tocar no placar anti-ban (pace.js continua mandando no teto por hora/IP).
// O que muda:
//  - delays de digitacao, sleeps de onboarding, polling do inbox/login/chat: ~3-4x menores
//  - jitter do pace: range menor (mas o teto e a janela curta continuam iguais)
//  - waitForResponse confere a cada ~400ms em vez de 1,2s
// Ativar: m-todo rapid on  (ou MTODO_RAPID=1)
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.cwd(), '.m-todo', 'rapid.json');

export function rapidOn() {
  const env = (process.env.MTODO_RAPID || '').trim().toLowerCase();
  if (env === '1' || env === 'on' || env === 'true') return true;
  if (env === '0' || env === 'off' || env === 'false') return false;
  try { const j = JSON.parse(fs.readFileSync(FILE(), 'utf8')); return !!(j && j.on); } catch { return false; }
}

export function setRapid(on) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true });
  const v = (on === true || on === 'on' || on === '1' || on === 'true');
  fs.writeFileSync(FILE(), JSON.stringify({ on: v, at: new Date().toISOString() }));
  return { on: v };
}

/** Fator de aceleracao: 1 = normal, 0.28 = ultra rapido. */
export function speedFactor() { return rapidOn() ? 0.28 : 1; }
export function fast(ms) { return Math.max(40, Math.round(ms * speedFactor())); }
export function fastDelay(min, max) { const a = fast(min), b = fast(max); return a + Math.floor(Math.random() * Math.max(1, b - a)); }
export function rapidStatus() { return { on: rapidOn(), factor: speedFactor(), note: rapidOn() ? 'ultra rapido: esperas do fluxo ~3.5x menores; teto anti-ban (pace) intacto' : 'normal' }; }
