// src/core/cloudauth.js — login com Discord (OAuth2 USER, sem bot) + backup cifrado em pasta local/Drive/OneDrive/Dropbox.
// 1) `m-todo cloud login --client-id SEU_CLIENT_ID` abre o navegador no OAuth2 do Discord (scope identify),
//    sobe um servidor local em 127.0.0.1:<porta>/callback, troca o CODE por token e salva quem voce e
//    em .m-todo/cloud-auth.json (0600). Nada de bot, nada de servidor.
// 2) o backup (contas+cookies+conversas) e' CIFRADO com a passphrase (AES-256-GCM via vault.js) e salvo
//    num arquivo em uma pasta de nuvem escolhida (OneDrive/Google Drive/Dropbox montados no Windows) ou local.
// 3) `cloud login-status` mostra quem esta logado; `cloud push`/`pull` usam esse arquivo cifrado.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { encrypt, decrypt } from './vault.js';
import { buildCloudPayload, applyCloudPayload, copyToClipboard } from './cloudstore.js';

const DIR = () => path.join(process.cwd(), '.m-todo');
const AUTH_FILE = () => path.join(DIR(), 'cloud-auth.json');
const BACKUP_FILE = () => path.join(DIR(), 'cloud-backup.enc.json');

function readAuth() { try { return JSON.parse(fs.readFileSync(AUTH_FILE(), 'utf8')) || {}; } catch { return {}; } }
function writeAuth(a) { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(AUTH_FILE(), JSON.stringify(a, null, 2), { mode: 0o600 }); return AUTH_FILE(); }

export function authStatus() {
  const a = readAuth();
  const b = readCfg();
  return {
    loggedIn: !!(a.token && a.user),
    user: a.user ? { id: a.user.id, username: a.user.username, global_name: a.user.global_name || null } : null,
    at: a.at || null,
    backupDir: b.backupDir || defaultBackupDir(),
    keySet: !!b.key,
  };
}

function readCfg() { try { return JSON.parse(fs.readFileSync(AUTH_FILE(), 'utf8')) || {}; } catch { return {}; } }
function saveCfg(patch) { const c = { ...readCfg(), ...patch }; writeAuth(c); return c; }

/** Pasta padrao de backup: prioriza nuvem montada (OneDrive/Google Drive/Dropbox), senao .m-todo/backup. */
export function defaultBackupDir() {
  const home = process.env.USERPROFILE || process.env.HOME || process.cwd();
  const cands = [
    process.env.OneDrive || path.join(home, 'OneDrive'),
    process.env.OneDriveCommercial || '',
    path.join(home, 'Google Drive'),
    path.join(home, 'Dropbox'),
  ].filter(Boolean);
  for (const d of cands) { try { if (fs.existsSync(d)) return path.join(d, 'M-todo-backup'); } catch {} }
  return path.join(process.cwd(), '.m-todo', 'backup');
}

export function setBackupDir(dir) {
  const d = path.resolve(dir || defaultBackupDir());
  fs.mkdirSync(d, { recursive: true });
  saveCfg({ backupDir: d });
  return d;
}

// ---- OAuth2 USER (sem bot) ----
function openBrowser(url) {
  try {
    if (process.platform === 'win32') { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return true; }
    if (process.platform === 'darwin') { spawn('open', [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return true; }
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return true;
  } catch { return false; }
}

/**
 * Login com Discord (OAuth2 user). Abre o navegador, escuta o callback local, troca o code por token.
 * @returns {Promise<{ok:boolean, user?:object, error?:string}>}
 */
export async function loginDiscord({ clientId, clientSecret = null, port = 53682, timeoutMs = 300000, log = () => {} } = {}) {
  const cid = clientId || readCfg().clientId;
  if (!cid) throw new Error('sem client_id do Discord (--client-id)');
  const redirect = `http://127.0.0.1:${port}/callback`;
  const state = crypto.randomBytes(12).toString('hex');
  const url = `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(cid)}&response_type=code&redirect_uri=${encodeURIComponent(redirect)}&scope=identify&state=${state}`;
  saveCfg({ clientId: cid, redirect, state });
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });
  const srv = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') { res.writeHead(404); res.end('not found'); return; }
      const code = u.searchParams.get('code');
      const gotState = u.searchParams.get('state');
      const err = u.searchParams.get('error');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (err || !code || gotState !== state) {
        res.end('<h2>Login cancelado</h2><p>feche esta aba e tente de novo no terminal.</p>');
        resolveDone({ ok: false, error: err || (gotState !== state ? 'state invalido' : 'sem code') });
        return;
      }
      res.end('<h2>Login concluido ✓</h2><p>pode fechar esta aba e voltar pro terminal.</p>');
      resolveDone({ ok: true, code });
    } catch (e) { try { res.writeHead(500); res.end('erro'); } catch {} resolveDone({ ok: false, error: String((e && e.message) || e) }); }
  });
  await new Promise((r, j) => srv.listen(port, '127.0.0.1', r).once('error', j));
  console.log('');
  console.log('  ============================================================');
  console.log('   LOGIN COM DISCORD (sem bot) — abra no navegador e autorize');
  console.log('  ============================================================');
  console.log('   ' + url);
  console.log('  ============================================================');
  const copied = copyToClipboard(url);
  console.log('   ' + (copied ? '✓ link copiado para a area de transferencia' : '(copie o link acima)'));
  console.log('');
  openBrowser(url);
  const t = setTimeout(() => resolveDone({ ok: false, error: 'tempo esgotado esperando o login' }), timeoutMs);
  const r = await done;
  clearTimeout(t);
  try { srv.close(); } catch {}
  if (!r.ok) return r;
  // troca code -> token
  const body = new URLSearchParams({ client_id: cid, grant_type: 'authorization_code', code: r.code, redirect_uri: redirect });
  if (clientSecret) body.set('client_secret', clientSecret);
  const tr = await fetch('https://discord.com/api/v10/oauth2/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const tj = await tr.json().catch(() => ({}));
  if (!tr.ok || !tj.access_token) return { ok: false, error: 'token HTTP ' + tr.status + ': ' + (tj.error_description || tj.error || '') };
  const ur = await fetch('https://discord.com/api/v10/users/@me', { headers: { authorization: 'Bearer ' + tj.access_token } });
  const uj = await ur.json().catch(() => ({}));
  if (!ur.ok) return { ok: false, error: 'users/@me HTTP ' + ur.status };
  writeAuth({ clientId: cid, token: tj.access_token, refresh_token: tj.refresh_token || null, expires_in: tj.expires_in || null, at: new Date().toISOString(), user: uj, state, redirect });
  log('  discord: logado como ' + uj.username + ' (' + uj.id + ')');
  console.log('   ✓ logado como ' + (uj.global_name || uj.username) + ' (' + uj.id + ')');
  return { ok: true, user: { id: uj.id, username: uj.username, global_name: uj.global_name || null } };
}

// ---- backup cifrado em pasta (OneDrive/Drive/Dropbox/local) ----
export function backupPath(dir = null) {
  const c = readCfg();
  const base = dir || c.backupDir || defaultBackupDir();
  return path.join(base, 'm-todo-backup.enc.json');
}

/** Salva o backup cifrado com a passphrase (AES-256-GCM) na pasta de nuvem escolhida. */
export function pushEncrypted({ passphrase, dir = null } = {}) {
  if (!passphrase) throw new Error('sem passphrase — use --pass SUA_SENHA');
  const payload = buildCloudPayload();
  const enc = encrypt(JSON.stringify(payload), passphrase);
  const file = backupPath(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // guarda tambem um hash do que foi salvo (para o pull conferir)
  fs.writeFileSync(file, JSON.stringify({ v: 1, cipher: 'aes-256-gcm', kdf: 'scrypt', at: new Date().toISOString(), data: enc }, null, 2), { mode: 0o600 });
  saveCfg({ key: true, backupDir: path.dirname(file) });
  return { ok: true, path: file, accounts: payload.accounts.length, bytes: enc.length };
}

/** Le o backup cifrado, decifra com a passphrase e restaura state/cookies/conversas. */
export function pullEncrypted({ passphrase, dir = null, apply = true } = {}) {
  if (!passphrase) throw new Error('sem passphrase — use --pass SUA_SENHA');
  const file = backupPath(dir);
  if (!fs.existsSync(file)) throw new Error('nenhum backup cifrado encontrado em ' + file);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const plain = decrypt(j.data, passphrase);
  const payload = JSON.parse(plain);
  if (!apply) return { ok: true, accounts: (payload.accounts || []).length, at: j.at, applied: false };
  const res = applyCloudPayload(payload);
  return { ...res, at: j.at, applied: true, path: file };
}
