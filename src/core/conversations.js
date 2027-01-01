// src/core/conversations.js — salva as conversas das contas (inclusive as antigas) em .m-todo/conversations/<id>.json.
// Le a lista de conversas da conta direto da API do claude.ai (fetch dentro da pagina, com o cookie da conta)
// e guarda titulo, uuid, resumo, mensagens (quando a API devolver) e datas. Assim, mesmo que o e-mail pare,
// o historico continua no disco e pode ser reaberto (Claude: a conversa vive na conta; aqui fica a copia local).
import fs from 'node:fs';
import path from 'node:path';

const DIR = () => path.join(process.cwd(), '.m-todo', 'conversations');
const safe = (id) => String(id || 'conta').replace(/[^a-z0-9_.-]/gi, '_');
export function convPath(id) { return path.join(DIR(), safe(id) + '.json'); }

export function loadConversations(id) {
  try { return JSON.parse(fs.readFileSync(convPath(id), 'utf8')); } catch { return null; }
}

export function saveConversations(id, data) {
  try {
    fs.mkdirSync(DIR(), { recursive: true });
    const doc = { savedAt: new Date().toISOString(), id, ...data };
    fs.writeFileSync(convPath(id), JSON.stringify(doc, null, 1), { mode: 0o600 });
    return { ok: true, path: convPath(id), conversations: (doc.conversations || []).length };
  } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 140) }; }
}

/**
 * Le as conversas da conta pela API dentro da page (precisa do cookie da conta carregado).
 * @returns {Promise<{ok:boolean, conversations:Array, error?:string}>}
 */
export async function fetchConversations(page, org) {
  if (!page || !org) return { ok: false, conversations: [], error: 'sem page/org' };
  // tenta ate 3x: se a pagina navegar no meio (Execution context was destroyed) repete
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await page.evaluate(async (org) => {
        const out = { ok: false, conversations: [], error: null };
        try {
          const r = await fetch(`/api/organizations/${org}/chat_conversations_v2?limit=200&offset=0&archived=false&light_settings=true&short_summaries=true&consistency=eventual`, { credentials: 'include' });
          if (!r.ok) { out.error = 'HTTP ' + r.status; return out; }
          const j = await r.json();
          const arr = j.data || j.conversations || (Array.isArray(j) ? j : []);
          out.conversations = arr.map(c => ({
            uuid: c.uuid, name: c.name || c.title || '(sem titulo)', summary: c.summary || null,
            created_at: c.created_at || null, updated_at: c.updated_at || null,
            is_starred: !!c.is_starred, is_archived: !!c.is_archived, model: c.model || null,
            url: 'https://claude.ai/chat/' + c.uuid,
          }));
          out.ok = true;
        } catch (e) { out.error = String((e && e.message) || e).slice(0, 140); }
        return out;
      }, org);
      if (res && res.ok) return res;
      const err = String((res && res.error) || '');
      if (/context was destroyed|navigat|Target closed/i.test(err)) { await new Promise(r => setTimeout(r, 800)); continue; }
      return res || { ok: false, conversations: [], error: 'sem resposta' };
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/context was destroyed|navigat/i.test(msg)) { await new Promise(r => setTimeout(r, 800)); continue; }
      return { ok: false, conversations: [], error: msg.slice(0, 140) };
    }
  }
  return { ok: false, conversations: [], error: 'pagina em navegacao demais' };
}

/**
 * Sincroniza as conversas da conta: le da API, MERGE com o que ja estava salvo (nao perde conversa antiga)
 * e grava no disco. Retorna o doc.
 */
export async function syncConversations(page, org, account = {}) {
  const id = account.id || 'claude:conta';
  const prev = loadConversations(id) || { conversations: [] };
  const fresh = await fetchConversations(page, org);
  if (!fresh.ok) return { ok: false, error: fresh.error, saved: prev.conversations.length };
  const byUuid = new Map();
  for (const c of (prev.conversations || [])) byUuid.set(c.uuid, c);
  for (const c of fresh.conversations) {
    const old = byUuid.get(c.uuid) || {};
    byUuid.set(c.uuid, { ...old, ...c, firstSeenAt: old.firstSeenAt || new Date().toISOString() });
  }
  const all = [...byUuid.values()].sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  saveConversations(id, { email: account.email || prev.email || null, org, conversations: all });
  return { ok: true, saved: all.length, fresh: fresh.conversations.length };
}

export function listConversations(accounts = []) {
  return accounts.map(a => {
    const d = loadConversations(a.id);
    return { id: a.id, email: a.email || null, exists: !!d, count: d ? (d.conversations || []).length : 0, savedAt: d ? d.savedAt : null, last: d && d.conversations && d.conversations[0] ? d.conversations[0].name : null };
  });
}
