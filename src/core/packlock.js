// src/core/packlock.js — cofre de segredos do proprio app (config de proxies, cookies, contas, tokens).
// A ideia: o app guarda .m-todo/* criptografado com UMA passphrase (a mesma do vault). Sem a passphrase,
// ninguem le nada (nem o Discord, nem um ZIP, nem o toKEN que fica em variavel de ambiente).
// O .bat instalador usa PACK_PASSWORD (env) so para instalar; depois o app pede a senha na hora de usar.
// Nao existe "100% impossivel": quem tem o binario + senha sempre consegue; o que isso faz e' impedir
// leitura em texto puro (engenharia reversa do JSON, do .bat ou do backup).
import fs from 'node:fs';
import path from 'node:path';
import { encrypt, decrypt } from './vault.js';

const DIR = () => path.join(process.cwd(), '.m-todo');
export const SECRET_FILES = ['cloud.json', 'cloud-auth.json', 'proxies.txt', 'extra-domains.txt', 'cookies', 'conversations', 'state.json', 'vault.json'];
export function sealDir() { return process.cwd(); }
export const __packlockVersion = 'bf32-v1';

/** Empacota os segredos (state+cookies+conversas) num arquivo unico cifrado. */
export function packSecrets(passphrase, outFile = null) {
  if (!passphrase) throw new Error('sem passphrase');
  const dir = DIR();
  const bundle = { v: 1, at: new Date().toISOString(), files: {} };
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  bundle.state = s;
  const walk = (rel) => {
    const p = path.join(dir, rel);
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (st.isDirectory()) { for (const f of fs.readdirSync(p)) walk(path.join(rel, f)); }
    else { bundle.files[rel.replace(/\\/g, '/')] = fs.readFileSync(p, 'utf8'); }
  };
  for (const rel of ['cookies', 'conversations']) walk(rel);
  const enc = encrypt(JSON.stringify(bundle), passphrase);
  const dest = outFile || path.join(dir, 'secrets.pack.enc.json');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify({ v: 1, alg: 'aes-256-gcm+scrypt', at: bundle.at, data: enc }, null, 1), { mode: 0o600 });
  return { ok: true, path: dest, bytes: enc.length, files: Object.keys(bundle.files).length + 1 };
}

/** Desempacota (restaura state/cookies/conversas) a partir do arquivo cifrado + passphrase. */
export function unpackSecrets(passphrase, file = null) {
  if (!passphrase) throw new Error('sem passphrase');
  const src = file || path.join(DIR(), 'secrets.pack.enc.json');
  const j = JSON.parse(fs.readFileSync(src, 'utf8'));
  const bundle = JSON.parse(decrypt(j.data, passphrase));
  const dir = DIR();
  fs.mkdirSync(dir, { recursive: true });
  if (bundle.state) fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(bundle.state, null, 2));
  for (const [rel, content] of Object.entries(bundle.files || {})) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return { ok: true, accounts: (bundle.state && bundle.state.accounts || []).length, files: Object.keys(bundle.files || {}).length };
}

/** Cifra os arquivos sensiveis "em repouso": cada um vira .enc (e o original some). Com a senha o app le. */
export function sealConfig(passphrase, base = null) {
  if (!passphrase) throw new Error('sem passphrase');
  const dir = base || DIR();
  const done = [];
  for (const f of ['cloud.json', 'cloud-auth.json']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) {
      const enc = encrypt(fs.readFileSync(p, 'utf8'), passphrase);
      fs.writeFileSync(p + '.enc', enc, { mode: 0o600 });
      fs.rmSync(p, { force: true });
      done.push(f + ' -> .enc');
    }
  }
  return { ok: true, sealed: done };
}

/** Le config cifrada (cloud.json.enc) com a senha. */
export function readSealedConfig(file, passphrase) {
  // aceita 'cloud' ou 'cloud.json'
  const name = /\.json$/.test(file) ? file : file + '.json';
  const p = path.join(DIR(), name + '.enc');
  if (!fs.existsSync(p)) return null;
  try {
    const raw = fs.readFileSync(p, 'utf8').trim();
    let enc = raw;
    try { const j = JSON.parse(raw); if (j && typeof j.data === 'string') enc = j.data; } catch {}
    const out = decrypt(enc, passphrase);
    return JSON.parse(out);
  } catch (e) { return null; }
}
