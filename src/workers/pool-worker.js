// multi-perfil: Playwright, 1 user-data-dir por conta
import path from 'node:path'; import fs from 'node:fs'; import { createRequire } from 'node:module';
import { getConnector } from '../core/router.js'; import { Pool } from '../core/pool.js';
const require = createRequire(import.meta.url);
function profileDir(provider, id) { const base = path.join(process.cwd(), '.m-todo', 'profiles'); fs.mkdirSync(base, { recursive: true }); return path.join(base, (provider + '_' + id).replace(/[^a-z0-9_.-]/gi, '_')); }
export async function latestMagicLink(email, inboxUrl = 'https://inboxzu.com/mail') {
  const j = await (await fetch(inboxUrl + '?email=' + encodeURIComponent(email), { headers: { accept: 'application/json' } })).json();
  const msgs = (j.emails || []).filter(m => /link seguro/i.test(m.subject || '')).sort((a, b) => b.id - a.id);
  if (!msgs.length) return null;
  const d = await (await fetch(inboxUrl + '?email=' + encodeURIComponent(email) + '&id=' + msgs[0].id, { headers: { accept: 'application/json' } })).json();
  const m = (d.email?.body_html || '').match(/https?:\/\/claude\.ai\/magic-link#[^\s"'<>]+/);
  return m ? { id: msgs[0].id, link: m[0] } : null;
}
export async function runAccount(account, headless = true) {
  const conn = getConnector(account.provider); const t0 = Date.now();
  if (account.provider === 'codex') { const r = await conn.switchAuth(account); return { id: account.id, provider: 'codex', ok: !!r?.ok, ms: Date.now() - t0, ...r }; }
  let chromium; try { chromium = require('playwright').chromium; } catch { return { id: account.id, provider: 'claude', ok: false, error: 'playwright ausente (npm i playwright)' }; }
  const ctx = await chromium.launchPersistentContext(profileDir('claude', account.id), { headless, viewport: { width: 1280, height: 800 } });
  const page = ctx.pages()[0] || await ctx.newPage();
  try { const r = await conn.login(page, account, { latestMagicLink }); return { id: account.id, provider: 'claude', ok: !!r.ok, org: r.org, ms: Date.now() - t0, linkId: r.linkId }; }
  catch (e) { return { id: account.id, provider: 'claude', ok: false, error: String(e.message || e) }; }
  finally { await ctx.close().catch(() => {}); }
}
export async function runPool(provider, parallel = 4) {
  const pool = new Pool(); const accounts = pool.byProvider(provider); const results = []; let idx = 0;
  async function worker() { while (idx < accounts.length) { const acc = accounts[idx++]; const r = await runAccount(acc); results.push(r); pool.markActive(acc.id, r.org || null); } }
  await Promise.all(Array.from({ length: Math.min(parallel, accounts.length) }, worker)); return results;
}
if (process.argv[1] && process.argv[1].endsWith('pool-worker.js')) { runPool(process.argv[2] || 'claude', Number(process.argv[3] || 4)).then(r => { console.log(JSON.stringify(r, null, 2)); process.exit(0); }); }