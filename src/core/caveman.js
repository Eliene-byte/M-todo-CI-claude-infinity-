// src/core/caveman.js — instala o plugin/skill Caveman (github.com/JuliusBrussee/caveman) em toda conta nova.
// Passos (descobertos ao vivo no claude.ai):
//  1) marketplace: POST /api/organizations/{org}/marketplaces/create-account-marketplace {name:'caveman',source:'github',source_url:'JuliusBrussee/caveman'}
//  2) espera sync_status virar 'success' em list-account-marketplaces
//  3) acha o plugin em library/discover/browse?q=caveman filtrando pelo marketplace_id (fallback list-plugins)
//  4) PUT /api/organizations/{org}/plugins/{id}/enabled {enabled:true,...}
//  5) grava a regra caveman-activate em conversation_preferences (PUT /api/account_profile)
export const CAVEMAN_REPO = 'JuliusBrussee/caveman';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export const CAVEMAN_RULE = [
  'Respond terse like smart caveman. All technical substance stay. Only fluff die.',
  '',
  'Rules:',
  '- Answer first: Answer, then reason, then next step.',
  '- Kill ceremony: No greeting, hedging, pleasantries, recap, or closer.',
  '- Short word: "fix" not "implement a solution for".',
  '- Articles optional, meaning never: Drop a/an/the when the sentence still reads in one pass.',
  '- One idea per sentence: ASD-STE100 is the floor: 20 words max, active voice, imperative for instructions, one term per thing, pronoun only with an obvious referent.',
  '- Payload verbatim: Code blocks unchanged.',
  '- Tool runs: bounded status: No text between routine calls.',
  "- User's language: Compress the style, not the language.",
  '- Never perform caveman: No "caveman mode on", no "me think", no "Caveman:" prefix, no normal answer plus caveman copy.',
  '',
  'Switch: /caveman (default), /ultracave (fragments, each fact once), /megacave (Classical Chinese 文言文)',
  'Stop: "stop caveman" or "normal mode"',
  '',
  'Auto-Clarity: plain prose for security warnings, irreversible actions, step order a fragment could scramble, user confused, questions you ask the user. Resume after.',
  '',
  'Boundaries: code, comments, commits, PRs, docs written normal; existing comments kept unless asked to remove.',
].join('\n');

async function findMarketplace(page, org) {
  return page.evaluate(async (org) => {
    try {
      const r = await fetch('/api/organizations/' + org + '/marketplaces/list-account-marketplaces', { credentials: 'include' });
      const j = await r.json().catch(() => null);
      const mp = ((j && j.marketplaces) || []).find(m => /caveman/i.test([m.name, m.description, m.source_url].filter(Boolean).join(' '))) || null;
      return { s: r.status, mp: mp ? { id: mp.id, sync_status: mp.sync_status || '' } : null };
    } catch (e) { return { s: 0, mp: null, e: String((e && e.message) || e) }; }
  }, org).catch(() => ({ s: 0, mp: null }));
}

export async function installCaveman(page, org, { onStep = () => {}, timeoutMs = 45000, preferences = true } = {}) {
  const log = (m) => onStep('caveman: ' + m);
  if (!page || !org) return { ok: false, error: 'sem pagina/org' };
  try {
    let mpRes = await findMarketplace(page, org);
    if (mpRes.s !== 200) { log('marketplace indisponivel (HTTP ' + mpRes.s + ')'); return { ok: false, error: 'marketplace HTTP ' + mpRes.s }; }
    let mp = mpRes.mp;
    if (!mp) {
      log('adicionando marketplace ' + CAVEMAN_REPO);
      const c = await page.evaluate(async ({ org, repo }) => {
        try {
          const r = await fetch('/api/organizations/' + org + '/marketplaces/create-account-marketplace', {
            method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'caveman', source: 'github', source_url: repo }),
          });
          const j = await r.json().catch(() => null);
          return { s: r.status, mp: j && j.id ? { id: j.id, sync_status: j.sync_status || '' } : null };
        } catch (e) { return { s: 0, mp: null, e: String((e && e.message) || e) }; }
      }, { org, repo: CAVEMAN_REPO }).catch(e => ({ s: 0, mp: null, e: String((e && e.message) || e) }));
      if (c.s < 200 || c.s >= 300 || !c.mp) { log('nao consegui adicionar o marketplace (HTTP ' + c.s + ')'); return { ok: false, error: 'create marketplace HTTP ' + c.s }; }
      mp = { id: c.mp.id, sync_status: c.mp.sync_status };
    }
    const mpId = mp.id;
    // espera sincronizar
    let sync = mp.sync_status || 'in_progress';
    const deadline = Date.now() + timeoutMs;
    while (sync !== 'success' && Date.now() < deadline) {
      await sleep(1500);
      const r = await findMarketplace(page, org);
      if (r.mp) sync = r.mp.sync_status || sync;
      if (sync === 'error' || sync === 'failed') break;
    }
    if (sync !== 'success') { log('sync do marketplace nao concluiu (' + sync + ')'); return { ok: false, marketplaceId: mpId, error: 'sync ' + sync }; }
    log('marketplace sincronizado (' + String(mpId).slice(0, 20) + '…)');

    // acha o plugin do nosso marketplace
    const found = await page.evaluate(async ({ org, mpId }) => {
      const grab = (x) => x && (x.id || (x.plugin && (x.plugin.backend_id || x.plugin.id)));
      try {
        const r = await fetch('/api/organizations/' + org + '/library/discover/browse?sort=installs&include_added=true&limit=1000&q=caveman', { credentials: 'include' });
        const j = await r.json().catch(() => null);
        const items = (j && (j.items || j.plugins)) || [];
        const mine = items.filter(x => { try { return JSON.stringify(x).includes(mpId); } catch { return false; } });
        const hit = mine.find(x => /caveman/i.test(String(x.display_name || x.name || ''))) || mine[0];
        let id = grab(hit);
        if (id) return { id, via: 'browse' };
      } catch {}
      try {
        const r = await fetch('/api/organizations/' + org + '/plugins/list-plugins?limit=1000', { credentials: 'include' });
        const j = await r.json().catch(() => null);
        const arr = (j && (j.plugins || j.items)) || [];
        const p = arr.find(x => x.marketplace_id === mpId) || arr.find(x => /caveman/i.test(String(x.name || '') + ' ' + String(x.display_name || '')));
        const id = grab(p);
        return id ? { id, via: 'list-plugins' } : null;
      } catch { return null; }
    }, { org, mpId }).catch(() => null);
    if (!found || !found.id) { log('plugin caveman nao listado ainda'); return { ok: false, marketplaceId: mpId, error: 'plugin nao encontrado' }; }
    const pluginId = found.id;

    // ativa/instala
    const en = await page.evaluate(async ({ org, pluginId }) => {
      try {
        const r = await fetch('/api/organizations/' + org + '/plugins/' + pluginId + '/enabled', {
          method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: true, install_source: 'browse', product_surface: 'claude-web', plugins_unified_ui_served: true }),
        });
        const j = await r.json().catch(() => null);
        return { s: r.status, enabled: j ? j.enabled !== false : r.ok, name: j && (j.name || j.display_name) };
      } catch (e) { return { s: 0, enabled: false, e: String((e && e.message) || e) }; }
    }, { org, pluginId }).catch(e => ({ s: 0, enabled: false, e: String((e && e.message) || e) }));
    if (en.s < 200 || en.s >= 300) { log('falha ao ativar plugin (HTTP ' + en.s + ')'); return { ok: false, marketplaceId: mpId, pluginId, error: 'enable HTTP ' + en.s }; }
    log('plugin ativado (' + String(pluginId).slice(0, 24) + '…)');

    // regra caveman nas preferencias (todo chat)
    let pref = { ok: false };
    if (preferences) {
      pref = await page.evaluate(async ({ rule }) => {
        try {
          const gr = await fetch('/api/account_profile', { credentials: 'include' });
          const cur = (await gr.json().catch(() => ({}))) || {};
          const old = String(cur.conversation_preferences || '');
          if (/Respond terse like smart caveman/i.test(old)) return { ok: true, already: true };
          const val = old.trim() ? old.trim() + '\n\n' + rule : rule;
          const r = await fetch('/api/account_profile', { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversation_preferences: val }) });
          const j = await r.json().catch(() => ({}));
          return { ok: r.ok, s: r.status, len: String(j.conversation_preferences || '').length };
        } catch (e) { return { ok: false, e: String((e && e.message) || e) }; }
      }, { rule: CAVEMAN_RULE }).catch(e => ({ ok: false, e: String(e && e.message || e) }));
      if (pref.ok) log('regra caveman gravada nas preferencias' + (pref.already ? ' (ja estava)' : ''));
      else log('aviso: preferencias nao gravadas' + (pref.s ? ' (HTTP ' + pref.s + ')' : ''));
    }
    return { ok: true, marketplaceId: mpId, pluginId, enabled: true, preferences: !!pref.ok };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 140) };
  }
}
