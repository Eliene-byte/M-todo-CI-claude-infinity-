// src/core/lite.js — modo ECONOMIA DE RECURSOS para notebooks fracos (2 nucleos / 8GB ou menos).
// Perfis: 'auto' (detecta hardware), 'lite' (forca), 'normal' (padrao cheio).
// O que o modo lite muda:
//  - 1 browser (o do app) em vez de um por IP; geracao e ativacao no MESMO browser/aba
//  - Camoucat sem humanize (menos CPU por clique/tecla), viewport menor
//  - watcher/loops com intervalos maiores (menos CPU acordado)
//  - flags do Chromium que reduzem memoria quando o fallback e usado
//  - pacing/anti-ban NAO muda (mesmos tetos e jitter)
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

export function hardware() {
  const cpus = os.cpus() || [];
  const cores = cpus.length || 1;
  const ramGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const weak = cores <= 4 || ramGB <= 8;
  return { cores, model: cpus[0] && cpus[0].model ? cpus[0].model.replace(/\s+/g, ' ').trim() : '', ramGB, weak };
}

const LITE_FILE = () => path.join(process.cwd(), '.m-todo', 'lite.json');

export function profile() {
  const env = (process.env.MTODO_LITE || '').trim().toLowerCase();
  if (env === '1' || env === 'true' || env === 'lite') return 'lite';
  if (env === '0' || env === 'false' || env === 'normal') return 'normal';
  try {
    const j = JSON.parse(fs.readFileSync(LITE_FILE(), 'utf8'));
    if (j && j.profile) return j.profile;
    if (j && j.mode) return j.mode;
  } catch {}
  return hardware().weak ? 'lite' : 'normal';
}
export function mode() { const p = profile(); return p === 'eco' ? 'lite' : p; }
export function isLite() { return profile() !== 'normal'; }   // 'eco' e 'lite' contam como economia

export function setMode(m) {
  const v = String(m || '').toLowerCase();
  const val = (v === 'on' || v === 'lite' || v === '1' || v === 'true') ? 'lite' : (v === 'off' || v === 'normal' || v === '0') ? 'normal' : null;
  fs.mkdirSync(path.dirname(LITE_FILE()), { recursive: true });
  if (val) fs.writeFileSync(LITE_FILE(), JSON.stringify({ mode: val, at: new Date().toISOString() }));
  else { try { fs.rmSync(LITE_FILE(), { force: true }); } catch {} }
  return { mode: val || mode(), hardware: hardware() };
}

export function settings() {
  const p = profile();
  const lite = p !== 'normal';
  const eco = p === 'eco';
  const hw = hardware();
  return {
    mode: lite ? 'lite' : 'normal',
    profile: p,
    hardware: { ...hw, weak: hw.weak || p !== 'normal' },
    browser: {
      single: lite,
      viewport: lite ? (eco ? { width: 960, height: 600 } : { width: 1024, height: 640 }) : { width: 1280, height: 800 },
      humanize: !lite,
      extraArgs: lite ? (eco ? ['--disable-dev-shm-usage', '--js-flags=--max-old-space-size=192', '--disable-gpu', '--renderer-process-limit=1'] : ['--disable-dev-shm-usage', '--js-flags=--max-old-space-size=256', '--disable-gpu', '--renderer-process-limit=2']) : [],
    },
    watchIntervalMs: eco ? 5000 : lite ? 4000 : 2500,
  };
}
