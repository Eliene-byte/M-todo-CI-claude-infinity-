// src/core/network.js — camada Cloudflare WARP (o client Cloudflare One)
// Detecta/instala o MSI do Craude-ultra e controla o warp-cli.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const RELATIVE = [
  'Cloudflare\\Cloudflare WARP\\warp-svc.exe',
  'Cloudflare\\Cloudflare WARP\\Cloudflare WARP.exe',
  'Cloudflare\\Cloudflare WARP\\warp-cli.exe',
];

function windowsRoots() {
  const roots = new Set();
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'LOCALAPPDATA']) {
    const v = process.env[key]; if (v) roots.add(v);
  }
  roots.add('C:\\Program Files');
  roots.add('C:\\Program Files (x86)');
  roots.add('C:\\ProgramData');
  return [...roots];
}

export function detect() {
  const platform = process.platform;
  if (platform !== 'win32') return { installed: false, platform, path: null, reason: 'WARP check so no Windows' };
  for (const root of windowsRoots()) {
    for (const rel of RELATIVE) {
      const candidate = path.join(root, rel);
      if (fs.existsSync(candidate)) return { installed: true, platform, path: candidate };
    }
  }
  return { installed: false, platform, path: null };
}

function cli() {
  const d = detect();
  if (!d.installed) return null;
  return path.join(path.dirname(d.path), 'warp-cli.exe');
}

function run(args, opts = {}) {
  try { return { ok: true, out: execFileSync(cli(), args, { encoding: 'utf8', timeout: 15000, windowsHide: true, ...opts }).trim() }; }
  catch (e) { return { ok: false, error: String(e.message || e).slice(0, 180) }; }
}

// instala o MSI (silencioso, precisa de admin)
export function installMsi(msiPath) {
  if (process.platform !== 'win32') return { ok: false, error: 'so no Windows' };
  if (!fs.existsSync(msiPath)) return { ok: false, error: 'msi ausente: ' + msiPath };
  try {
    execFileSync('msiexec', ['/i', msiPath, '/qn', '/norestart'], { timeout: 180000, stdio: 'ignore', windowsHide: true });
    return { ok: true, installed: detect().installed };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 200) }; }
}

export const actions = {
  status: () => { const c = cli(); if (!c) return { ok: false, error: 'WARP nao instalado' }; return run(['status']); },
  connect: () => run(['connect']),
  disconnect: () => run(['disconnect']),
  account: () => run(['account']),
  modeWarp: () => run(['mode', 'warp']),
  modeProxy: () => run(['mode', 'proxy']),
  setting: (k, v) => run(['set', k, String(v)]),
};

export function summary() {
  const d = detect();
  if (!d.installed) return { installed: false, path: null, connected: false };
  const st = actions.status();
  return { installed: true, path: d.path, connected: /Connected|Conectado/i.test(st.out || '') };
}
