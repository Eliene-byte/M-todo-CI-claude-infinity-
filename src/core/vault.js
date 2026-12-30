// src/core/vault.js — cofre criptografado (AES-256-GCM + scrypt)
// Guarda o pool em .m-todo/vault.json cifrado pela passphrase.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KDF = { N: 16384, r: 8, p: 1, keylen: 32 };
const MAGIC = 'MTODO1';

export function encrypt(plain, passphrase) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passphrase, salt, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const out = Buffer.concat([Buffer.from(MAGIC, 'ascii'), salt, iv, tag, ct]);
  return out.toString('base64');
}

export function decrypt(b64, passphrase) {
  const raw = Buffer.from(b64, 'base64');
  if (raw.subarray(0, 6).toString('ascii') !== MAGIC) throw new Error('vault invalido');
  const salt = raw.subarray(6, 22);
  const iv = raw.subarray(22, 34);
  const tag = raw.subarray(34, 50);
  const ct = raw.subarray(50);
  const key = crypto.scryptSync(passphrase, salt, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p });
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

export function vaultPath(dir = path.resolve(process.cwd(), '.m-todo')) { return path.join(dir, 'vault.json'); }

export function writeVault(obj, passphrase, dir) {
  fs.mkdirSync(dir || path.dirname(vaultPath()), { recursive: true });
  const enc = encrypt(JSON.stringify(obj), passphrase);
  fs.writeFileSync(vaultPath(dir), JSON.stringify({ v: 1, cipher: 'aes-256-gcm', kdf: 'scrypt', data: enc }, null, 2), { mode: 0o600 });
  return vaultPath(dir);
}

export function readVault(passphrase, dir) {
  const p = vaultPath(dir);
  if (!fs.existsSync(p)) return null;
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  return JSON.parse(decrypt(j.data, passphrase));
}

export function hasVault(dir) { return fs.existsSync(vaultPath(dir)); }
