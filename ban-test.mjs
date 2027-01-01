// ban-test.mjs — testa 3 contas (modo seguro: 1 por vez, gap >= 25s) e checa se alguma toma BAN ou LIMITE.
// Procura padroes de ban (uso suspenso/banido/desativado) + 403/429 + status de acesso a /api/organizations.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const APP = pathToFileURL(ROOT + path.sep).href;
process.chdir(ROOT);
const { launchPersistent } = await import(APP + 'src/core/antidetect.js');
const { createAccounts, makeGenLauncher } = await import(APP + 'src/core/generator.js');
const { matchBanText } = await import(APP + 'src/core/usage.js');
const inbox = await import(APP + 'src/core/inbox.js');
const claude = await import(APP + 'src/connectors/claude.js');
const { Pool } = await import(APP + 'src/core/pool.js');

const N = 3, GAP = 25000;
const log = (m) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + m);
const pool = new Pool();
const launcher = await launchPersistent('.m-todo/profiles/ban-test', { headless: false, log: () => {} });
const ctx = launcher.context;
const page = ctx.pages()[0] || await ctx.newPage();
const res = [];
for (let i = 0; i < N; i++) {
  const t0 = Date.now();
  try {
    const gen = await createAccounts(null, 1, { addToPool: false, pace: false, log: () => {}, launchPage: async () => ({ page, ctx, bucket: 0 }) });
    const email = gen && gen[0] && gen[0].email;
    if (!email) { log('[' + (i + 1) + '/' + N + '] sem email'); continue; }
    const acc = pool.add({ provider: 'claude', email, magicLink: gen[0].magicLink, code: gen[0].code });
    log('[' + (i + 1) + '/' + N + '] gerado ' + email);
    let r = null;
    try { r = await claude.login(page, acc, { latestMagicLink: async (e) => { const m = await inbox.newestMessage(e); return m ? { id: m.id, link: m.link, code: m.code } : null; }, caveman: false, onStep: (t, m) => { if (m) log('   ' + String(m).slice(0, 90)); } }); } catch (e) { log('   LOGIN ERR: ' + String(e.message).slice(0, 140)); }
    // checa BAN/LIMITE apos o login
    const bodyTxt = await page.evaluate(() => (document.body?.innerText || '').slice(0, 5000)).catch(() => '');
    const banHit = matchBanText(bodyTxt);
    const orgStatus = await page.evaluate(async () => { try { const r = await fetch('/api/organizations', { credentials: 'include' }); return r.status; } catch (e) { return 0; } }).catch(() => 0);
    const limitHit = /limite|limit reached|too many requests|exceeded/i.test(bodyTxt) && orgStatus !== 200;
    res.push({ email, ok: !!(r && r.ok), org: (r && r.org) || null, ban: banHit ? banHit.slice(0, 80) : null, limit: limitHit, orgStatus, url: page.url(), secs: Math.round((Date.now() - t0) / 1000) });
    log('   resultado: ' + JSON.stringify(res[res.length - 1]).slice(0, 220));
    if (banHit || r && r.ok) pool.markActive(acc.id, (r && r.org) || null);
    if (banHit) pool.markBanned(acc.id, banHit);
  } catch (e) { log('[' + (i + 1) + '/' + N + '] erro: ' + String(e.message).slice(0, 120)); }
  if (i < N - 1) { log('   espera ' + (GAP / 1000) + 's (modo seguro)'); await new Promise(r => setTimeout(r, GAP)); }
}
log('RESUMO: ' + JSON.stringify(res.map(r => ({ email: r.email, ok: r.ok, ban: !!r.ban, limit: r.limit, orgStatus: r.orgStatus }))));
fs.writeFileSync('.m-todo/ban-test.json', JSON.stringify(res, null, 2));
await ctx.close().catch(() => {});
process.exit(0);
