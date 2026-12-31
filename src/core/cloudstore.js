// src/core/cloudstore.js — salva TUDO na conta Discord do usuario (contas + cookies + conversas + config).
// Como funciona:
//  1) `m-todo cloud setup` pede o client_id do bot (uma vez) ENVIA um link OAuth (discord.com/oauth2/authorize)
//     JA na janela do terminal e COPIA o link para a area de transferencia (clip) — o usuario abre no navegador,
//     autoriza e cola o code/token de volta. O token fica em .m-todo/cloud.json (0600) — so pra API.
//  2) O sync pega o estado local (state.json + cookies + conversations) e grava UM arquivo JSON no canal privado
//     do bot (DMs ou canal privado configurado): o "cofre na nuvem".
//  3) Em maquina nova / depois de trocar, `m-todo cloud pull` le o arquivo de volta e restaura contas, cookies
//     e conversas (a ultima conta ativa e as conversas dela vem juntas — nada se perde).
// Env: DISCORD_CLIENT_ID, DISCORD_BOT_TOKEN, DISCORD_CHANNEL_ID (ou .m-todo/cloud.json)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { load, save } from './state.js';
import { loadCookies, saveCookies } from './cookies.js';
import { loadConversations, saveConversations } from './conversations.js';

const DIR = () => path.join(process.cwd(), '.m-todo');
const FILE = () => path.join(DIR(), 'cloud.json');
const CLOUD_NAME = 'm-todo-backup.json';

function readCfg() { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')) || {}; } catch { return {}; } }
function writeCfg(c) { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(c, null, 2), { mode: 0o600 }); return FILE(); }

export function config() {
  const c = readCfg();
  return {
    clientId: c.clientId || process.env.DISCORD_CLIENT_ID || null,
    token: c.token || process.env.DISCORD_BOT_TOKEN || null,
    channelId: c.channelId || process.env.DISCORD_CHANNEL_ID || null,
    guildId: c.guildId || process.env.DISCORD_GUILD_ID || null,
    userId: c.userId || process.env.DISCORD_USER_ID || null,
    dm: !!c.dm,
  };
}

export function status() {
  const c = config();
  return {
    configured: !!(c.clientId && c.token && (c.channelId || c.userId)),
    clientId: c.clientId ? c.clientId.slice(0, 6) + '…' : null,
    token: c.token ? 'presente' : null,
    channelId: c.channelId || null,
    userId: c.userId || null,
    dm: c.dm,
    file: FILE(),
  };
}

/** Copia texto para a area de transferencia (Windows clip / xclip / pbcopy). */
export function copyToClipboard(text) {
  try {
    if (process.platform === 'win32') { execFileSync('clip', { input: text, timeout: 5000 }); return true; }
    if (process.platform === 'darwin') { execFileSync('pbcopy', { input: text, timeout: 5000 }); return true; }
    execFileSync('xclip', ['-selection', 'clipboard'], { input: text, timeout: 5000 });
    return true;
  } catch { try { execFileSync('powershell', ['-NoProfile', '-Command', `Set-Clipboard -Value '${String(text).replace(/'/g, "''")}'`], { timeout: 6000 }); return true; } catch { return false; } }
}

/** Gera o link OAuth de convite do bot e copia para a area de transferencia (imprime no terminal). */
export function inviteLink({ clientId, scope = 'bot applications.commands', permissions = '68608' } = {}) {
  const c = config();
  const id = clientId || c.clientId;
  if (!id) throw new Error('sem client_id do Discord — use: m-todo cloud setup --client-id SEU_ID');
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(id)}&scope=${encodeURIComponent(scope)}&permissions=${permissions}`;
}

/** Imprime o link no terminal, tenta copiar e devolve {ok, link, copied}. */
export function promptInviteLink(opts = {}) {
  const link = inviteLink(opts);
  const copied = copyToClipboard(link);
  console.log('');
  console.log('  ============================================================');
  console.log('   LINK DE AUTORIZACAO DO DISCORD (abra no navegador e autorize)');
  console.log('  ============================================================');
  console.log('   ' + link);
  console.log('  ============================================================');
  console.log('   ' + (copied ? '✓ link copiado para a area de transferencia — cole no navegador' : '(copie o link acima manualmente)'));
  console.log('');
  return { ok: true, link, copied };
}

/** Salva a config do Discord (clientId/token/channelId). */
export function configure({ clientId, token, channelId, guildId, userId, dm } = {}) {
  const c = readCfg();
  if (clientId) c.clientId = clientId;
  if (token) c.token = token;
  if (channelId) c.channelId = channelId;
  if (guildId) c.guildId = guildId;
  if (userId) c.userId = userId;
  if (dm !== undefined) c.dm = !!dm;
  writeCfg(c);
  return status();
}

const API = 'https://discord.com/api/v10';
async function discord(method, urlPath, { body, token } = {}) {
  const tk = token || config().token;
  if (!tk) throw new Error('sem token do Discord (m-todo cloud setup)');
  const r = await fetch(API + urlPath, { method, headers: { authorization: 'Bot ' + tk, 'user-agent': 'DiscordBot (https://github.com/Eliene-byte/M-todo-CI-claude-infinity-, 1.0)' } });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch {}
  return { s: r.status, j, t };
}

/** Empacota TUDO (state + cookies + conversas) num unico JSON. */
export function buildCloudPayload() {
  const s = load();
  const accounts = (s.accounts || []).map(a => ({
    ...a,
    cookies: loadCookies(a.id) || null,
    conversations: loadConversations(a.id) || null,
  }));
  return { version: 1, exportedAt: new Date().toISOString(), host: process.platform, owner: s.owner || null, target: s.target || null, wave: s.wave || null, cursor: s.cursor || 0, conversation: s.conversation || null, accounts };
}

/** Aplica o payload na maquina atual (restaura state, cookies e conversas). */
export function applyCloudPayload(payload) {
  if (!payload || !Array.isArray(payload.accounts)) return { ok: false, error: 'payload invalido' };
  // state sem os blobs pesados
  const st = load();
  st.accounts = payload.accounts.map(a => { const { cookies, conversations, ...rest } = a; return rest; });
  st.owner = payload.owner || st.owner || null;
  st.target = payload.target || st.target || null;
  st.wave = payload.wave || st.wave || null;
  st.cursor = payload.cursor || 0;
  st.conversation = payload.conversation || null;
  save(st);
  let ck = 0, cv = 0;
  for (const a of payload.accounts) {
    if (a.cookies && Array.isArray(a.cookies.cookies) && a.cookies.cookies.length && a.id) { if (saveCookies(a.id, a.cookies.cookies, { email: a.email, org: a.org }).ok) ck++; }
    if (a.conversations && Array.isArray(a.conversations.conversations) && a.id) { saveConversations(a.id, { email: a.email, org: a.org, conversations: a.conversations.conversations }); cv++; }
  }
  return { ok: true, accounts: payload.accounts.length, cookies: ck, conversations: cv };
}

// ---- DM (conversa direta) com o usuario: guarda o backup no proprio Discord dele, nao num server ----
/** Cria (ou reutiliza) o canal DM entre o bot e o usuario. */
export async function openDmChannel(userId) {
  const c = config();
  const tk = c.token;
  if (!tk) throw new Error('sem token do Discord (m-todo cloud setup --token ...)');
  if (!userId) throw new Error('sem user_id do Discord (m-todo cloud setup --user SEU_ID)');
  const r = await fetch(API + '/users/@me/channels', { method: 'POST', headers: { authorization: 'Bot ' + tk, 'content-type': 'application/json' }, body: JSON.stringify({ recipient_id: String(userId) }) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error('abrir DM HTTP ' + r.status + ': ' + (j && j.message ? j.message : t.slice(0, 120)));
  return j.id;
}

/** Configura o modo DM: pega o user_id (ou detecta quem e pelo profile do bot/token) e abre o DM. */
export async function configureDm({ userId = null } = {}) {
  const c = config();
  await configure({ userId: userId || c.userId || undefined });
  const uid = userId || config().userId;
  if (!uid) throw new Error('sem user_id — use: m-todo cloud setup --user ID_DO_SEU_DISCORD');
  const ch = await openDmChannel(uid);
  await configure({ channelId: ch, dm: true });
  return { ok: true, userId: uid, channelId: ch, dm: true };
}

/** Envia o backup pro Discord: tenta como mensagem DM do bot no canal configurado; se falhar, usa anexo. */
export async function pushCloud({ channelId = null } = {}) {
  const c = config();
  let ch = channelId || c.channelId;
  if (!ch && c.userId) ch = await openDmChannel(c.userId);
  if (!ch) throw new Error('sem channel_id do Discord — configure com: m-todo cloud setup --channel CH_ID ou --user SEU_ID');
  const payload = buildCloudPayload();
  const json = JSON.stringify(payload);
  const buf = Buffer.from(json, 'utf8');
  const tk = c.token;
  // apaga mensagens antigas do backup no canal (evita acumular)
  try {
    const hist = await discord('GET', `/channels/${ch}/messages?limit=50`, { token: tk });
    for (const m of (hist.j || [])) {
      if (m && m.content && m.content.includes('mtodo-cloud') && m.author && m.author.bot) await discord('DELETE', `/channels/${ch}/messages/${m.id}`, { token: tk });
    }
  } catch {}
  // envia como anexo (mais confiavel para payload grande; json vai como arquivo)
  const boundary = '----mtodo' + Date.now().toString(16);
  const parts = [];
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n` + JSON.stringify({ content: 'mtodo-cloud backup ' + payload.exportedAt, attachments: [{ id: 0, filename: CLOUD_NAME }] }) + `\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files[0]"; filename="${CLOUD_NAME}"\r\nContent-Type: application/json\r\n\r\n`));
  parts.push(buf);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  const bodyB64 = Buffer.concat(parts).toString('base64');
  const r = await fetch(`${API}/channels/${ch}/messages`, { method: 'POST', headers: { authorization: 'Bot ' + tk, 'content-type': 'multipart/form-data; boundary=' + boundary, 'content-length': String(Buffer.byteLength(bodyB64, 'base64')) }, body: Buffer.from(bodyB64, 'base64') });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error('Discord HTTP ' + r.status + ': ' + (j && j.message ? j.message : t.slice(0, 120)));
  return { ok: true, channelId: ch, accounts: payload.accounts.length, bytes: buf.length, messageId: (j && j.id) || null, at: payload.exportedAt };
}

/** Baixa o backup mais recente do Discord e aplica. */
export async function pullCloud({ channelId = null, apply = true } = {}) {
  const c = config();
  let ch = channelId || c.channelId;
  if (!ch && c.userId) ch = await openDmChannel(c.userId);
  if (!ch) throw new Error('sem channel_id do Discord — configure com: m-todo cloud setup --channel CH_ID ou --user SEU_ID');
  const hist = await discord('GET', `/channels/${ch}/messages?limit=50`, { token: c.token });
  const msgs = (hist.j || []).filter(m => m && m.content && m.content.includes('mtodo-cloud') && m.attachments && m.attachments.length);
  if (!msgs.length) throw new Error('nenhum backup mtodo-cloud encontrado no canal');
  msgs.sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')));
  const att = msgs[0].attachments.find(a => /m-todo-backup\.json/.test(a.filename || '')) || msgs[0].attachments[0];
  const r = await fetch(att.url, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error('download do anexo falhou (HTTP ' + r.status + ')');
  const payload = await r.json();
  const res = apply ? applyCloudPayload(payload) : { ok: true, accounts: payload.accounts.length };
  return { ...res, fromMessage: msgs[0].id, at: payload.exportedAt || null, applied: apply };
}

/** Sync completo: salva local (state/cookies/conversas) e envia pro Discord se configurado. */
export async function syncCloud({ log = () => {} } = {}) {
  const c = config();
  if (!c.token || (!c.channelId && !c.userId)) {
    const invite = c.clientId ? inviteLink({ clientId: c.clientId }) : null;
    return { ok: false, savedLocal: true, cloud: false, reason: 'discord nao configurado', invite };
  }
  try {
    const r = await pushCloud();
    log('  cloud: backup enviado pro Discord (' + r.accounts + ' conta(s), ' + r.bytes + ' bytes)');
    return { ...r, savedLocal: true };
  } catch (e) {
    log('  cloud: falhou (' + String((e && e.message) || e).slice(0, 120) + ') — backup local mantido');
    return { ok: false, savedLocal: true, cloud: false, error: String((e && e.message) || e).slice(0, 140) };
  }
}
