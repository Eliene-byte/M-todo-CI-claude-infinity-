// src/core/cookies.js — cofre de cookies/sessao por conta.
// Salva os cookies do claude.ai (sessionKey etc.) depois de cada login/ativacao em
// .m-todo/cookies/<id>.json (0600) e re-injeta no browser antes de tentar login.
// Assim, se o e-mail parar de funcionar (link expirado/inbox fora), a conta continua
// entrando pelo cookie salvo. No `vault save` os cookies vao junto (cifrados).
import fs from 'node:fs';
import path from 'node:path';

const DIR = () => path.join(process.cwd(), '.m-todo', 'cookies');
const safe = (id) => String(id || 'conta').replace(/[^a-z0-9_.-]/gi, '_');
export function cookiePath(id) { return path.join(DIR(), safe(id) + '.json'); }

const KEEP_DOMAIN = /(^|\.)(claude\.ai|anthropic\.com|claudeusercontent\.com)$/i;

function pickCookies(cookies) {
  return (cookies || []).filter(c => c && typeof c.name === 'string' && KEEP_DOMAIN.test(String(c.domain || '')));
}

export function hasCookies(id) {
  try { const j = JSON.parse(fs.readFileSync(cookiePath(id), 'utf8')); return Array.isArray(j.cookies) && j.cookies.length > 0; } catch { return false; }
}

export function loadCookies(id) {
  try { return JSON.parse(fs.readFileSync(cookiePath(id), 'utf8')); } catch { return null; }
}

export function cookieInfo(id) {
  const j = loadCookies(id);
  if (!j) return { exists: false, count: 0 };
  const now = Date.now() / 1000;
  const alive = (j.cookies || []).filter(c => !c.expires || c.expires < 0 || c.expires > now).length;
  return { exists: true, count: (j.cookies || []).length, alive, savedAt: j.savedAt || null, email: j.email || null, org: j.org || null };
}

/** Salva os cookies do contexto (Playwright BrowserContext) para a conta. */
export async function saveCookiesFromContext(id, context, meta = {}) {
  try {
    const raw = await context.cookies();
    const cookies = pickCookies(raw);
    if (!cookies.length) return { ok: false, error: 'nenhum cookie claude.ai no contexto' };
    fs.mkdirSync(DIR(), { recursive: true });
    const jar = {
      savedAt: new Date().toISOString(),
      id,
      email: meta.email || null,
      org: meta.org || null,
      cookies,
    };
    fs.writeFileSync(cookiePath(id), JSON.stringify(jar, null, 1), { mode: 0o600 });
    try { fs.chmodSync(cookiePath(id), 0o600); } catch {}
    return { ok: true, count: cookies.length, path: cookiePath(id), savedAt: jar.savedAt };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 140) };
  }
}

/** Salva cookies direto de uma lista (ex.: context.cookies() ja obtido). */
export function saveCookies(id, cookies, meta = {}) {
  const list = pickCookies(cookies);
  if (!list.length) return { ok: false, error: 'lista vazia' };
  fs.mkdirSync(DIR(), { recursive: true });
  const jar = { savedAt: new Date().toISOString(), id, email: meta.email || null, org: meta.org || null, cookies: list };
  fs.writeFileSync(cookiePath(id), JSON.stringify(jar, null, 1), { mode: 0o600 });
  return { ok: true, count: list.length, path: cookiePath(id) };
}

/** Re-injeta os cookies salvos no contexto antes de abrir o claude.ai. */
export async function restoreCookies(context, id) {
  const jar = loadCookies(id);
  if (!jar || !Array.isArray(jar.cookies) || !jar.cookies.length) return 0;
  try {
    const now = Date.now() / 1000;
    const valid = jar.cookies.filter(c => c && c.name && c.domain && (!c.expires || c.expires < 0 || c.expires > now))
      .map(c => ({
        name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
        expires: typeof c.expires === 'number' ? c.expires : -1,
        httpOnly: !!c.httpOnly, secure: c.secure !== false,
        ...(c.sameSite ? { sameSite: c.sameSite } : {}),
      }));
    if (!valid.length) return 0;
    await context.addCookies(valid);
    return valid.length;
  } catch { return 0; }
}

/**
 * Troca a conta DENTRO do mesmo navegador/aba, sem fechar nada:
 * limpa os cookies do claude.ai, injeta o cookie da conta alvo e recarrega /chat.
 * As conversas ficam no servidor de cada conta (historico preservado ao voltar).
 */
export async function switchAccount(page, context, id, { log = () => {} } = {}) {
  try {
    await context.clearCookies().catch(() => {});
    const n = await restoreCookies(context, id);
    if (!n) { log('  troca: conta ' + id + ' sem cookie salvo'); return { ok: false, reason: 'sem cookie' }; }
    await page.goto('https://claude.ai/chat', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    let org = null;
    for (let i = 0; i < 4 && !org; i++) {
      org = await page.evaluate(async () => {
        try {
          const r = await fetch('/api/organizations', { credentials: 'include' });
          if (!r.ok) return null;
          const j = await r.json();
          return (j && j[0] && j[0].uuid) || null;
        } catch { return null; }
      }).catch(() => null);
      if (!org) await new Promise(r => setTimeout(r, 800));
    }
    if (org) return { ok: true, org, via: 'cookie' };
    return { ok: false, reason: 'cookie expirado' };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e).slice(0, 120) };
  }
}

export function removeCookies(id) {
  try { fs.rmSync(cookiePath(id), { force: true }); return true; } catch { return false; }
}

export function listCookies(accounts = []) {
  return accounts.map(a => ({ id: a.id, email: a.email || null, ...cookieInfo(a.id) }));
}
