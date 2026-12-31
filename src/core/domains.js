// src/core/domains.js — diversidade de dominio de e-mail (evita concentrar contas no mesmo dominio).
// O generator usa os 4 dominios do inboxzu (principal). Se o Claude recusar o e-mail (dominio queimado),
// o generator cai para um dominio deste arquivo (ou proxies.txt / emails-domains.txt).
import fs from 'node:fs';
import path from 'node:path';

export const INBOXZU_DOMAINS = ['vexno.space', 'aznivo.online', 'pro.allasiancoeds.com', 'allasiancoeds.com'];

const CUSTOM = () => path.join(process.cwd(), '.m-todo', 'extra-domains.txt');

/** Dominios extras configurados pelo usuario (um por linha). */
export function extraDomains() {
  try {
    return fs.readFileSync(CUSTOM(), 'utf8').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(d => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d) && !INBOXZU_DOMAINS.includes(d));
  } catch { return []; }
}

/** Sorteia um dominio: 80% inboxzu (os 4), 20% extras (se o usuario tiver adicionado). */
export function pickDomain() {
  if (Math.random() < 0.8) return { domain: INBOXZU_DOMAINS[Math.floor(Math.random() * INBOXZU_DOMAINS.length)], via: 'inboxzu' };
  const ex = extraDomains();
  if (ex.length) return { domain: ex[Math.floor(Math.random() * ex.length)], via: 'extra' };
  return { domain: INBOXZU_DOMAINS[Math.floor(Math.random() * INBOXZU_DOMAINS.length)], via: 'inboxzu' };
}

/** Lista publica dos 4 dominios do inboxzu (para quem quiser ver/checar). */
export function domainsStatus() {
  const ex = extraDomains();
  return { inboxzu: INBOXZU_DOMAINS, extras: ex, total: INBOXZU_DOMAINS.length + ex.length };
}
