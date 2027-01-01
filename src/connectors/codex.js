// Codex CLI: auth.json / API key
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { execFileSync } from 'node:child_process';
export const id = 'codex';
function codexHome(profile) { return profile || process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }
function authPath(profile) { return path.join(codexHome(profile), 'auth.json'); }
function runCodex(args, input) { try { return { ok: true, out: execFileSync('codex', args, { encoding: 'utf8', timeout: 20000, input, windowsHide: true }).trim() }; } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; } }
export async function valid(account) { if (account.apiKey) return true; try { const j = JSON.parse(fs.readFileSync(authPath(account.profile), 'utf8')); return !!(j.access_token || j.id_token); } catch { return false; } }
export async function status(account) { const r = runCodex(['login', 'status']); return r.ok ? { ok: true, status: r.out } : { ok: false, error: r.error }; }
export async function loginWithApiKey(apiKey) { return runCodex(['login', '--with-api-key'], apiKey); }
export async function loginInteractive() { return runCodex(['login', '--device-auth']); }
export async function switchAuth(account) { if (account.apiKey) return loginWithApiKey(account.apiKey); if (!account.authJson) throw new Error('authJson ausente'); const p = authPath(account.profile); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(account.authJson, null, 2), { mode: 0o600 }); return status(account); }
export async function exportCredential(account) { try { return { provider: 'codex', auth: JSON.parse(fs.readFileSync(authPath(account.profile), 'utf8')) }; } catch { return null; } }
export async function limits(account) { const s = await status(account); return { limited: false, status: s }; }