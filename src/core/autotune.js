// src/core/autotune.js — identifica o hardware do notebook e escolhe o melhor perfil automaticamente.
// Combina: nucleos, RAM, disco (SSD/HDD), GPU, e o uso atual (carga da CPU).
// Perfis: 'eco' (notebook muito fraco: 2 threads / <=4GB), 'lite' (4 threads / <=8GB), 'normal' (8+ threads / 12GB+).
// Escreve .m-todo/lite.json e .m-todo/autotune.json com o resultado (e o motivo).
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DIR = () => path.join(process.cwd(), '.m-todo');
const LITE = () => path.join(DIR(), 'lite.json');
const TUNE = () => path.join(DIR(), 'autotune.json');

export function detectHardware() {
  const cpus = os.cpus() || [];
  const cores = cpus.length || 1;
  const ramGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const model = cpus[0] && cpus[0].model ? cpus[0].model.replace(/\s+/g, ' ').trim() : '';
  const platform = process.platform;
  const arch = process.arch;
  let diskType = null, gpu = null, load = null;
  if (platform === 'win32') {
    try {
      // tipo de disco do sistema (0=HDD, 3=SSD)
      const out = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-PhysicalDisk | Where-Object {$_.DeviceID -eq 0} | Select-Object -First 1).MediaType"], { encoding: 'utf8', timeout: 6000 }).trim();
      if (/ssd/i.test(out)) diskType = 'ssd'; else if (/hdd/i.test(out)) diskType = 'hdd';
    } catch {}
    try {
      const w = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name"], { encoding: 'utf8', timeout: 6000 }).trim();
      if (w) gpu = w.split(/\r?\n/)[0].trim();
    } catch {}
    try {
      const l = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-CimInstance Win32_Processor | Select-Object -First 1).LoadPercentage"], { encoding: 'utf8', timeout: 6000 }).trim();
      load = parseInt(l, 10); if (!Number.isFinite(load)) load = null;
    } catch {}
  }
  return { platform, arch, cores, ramGB, model, diskType, gpu, load };
}

export function pickProfile(hw) {
  const { cores, ramGB, diskType } = hw;
  let profile, reason;
  if (cores <= 2 || ramGB <= 4) { profile = 'eco'; reason = 'muito fraco: ' + cores + ' threads / ' + ramGB + 'GB RAM'; }
  else if (cores <= 4 || ramGB <= 8 || diskType === 'hdd') { profile = 'lite'; reason = 'moderado: ' + cores + ' threads / ' + ramGB + 'GB RAM' + (diskType === 'hdd' ? ' + HDD (lento)' : ''); }
  else { profile = 'normal'; reason = 'robusto: ' + cores + ' threads / ' + ramGB + 'GB RAM' + (diskType ? ' + ' + String(diskType).toUpperCase() : ''); }
  return { profile, reason };
}

const PROFILES = {
  eco:    { browser: { single: true, humanize: false, viewport: { width: 960, height: 600 }, extraArgs: ['--disable-gpu', '--disable-dev-shm-usage', '--renderer-process-limit=1', '--js-flags=--max-old-space-size=192'] }, watchIntervalMs: 5000, parallel: 1, genParallel: 1, burst: false },
  lite:   { browser: { single: true, humanize: false, viewport: { width: 1024, height: 640 }, extraArgs: ['--disable-gpu', '--disable-dev-shm-usage', '--renderer-process-limit=2', '--js-flags=--max-old-space-size=256'] }, watchIntervalMs: 4000, parallel: 1, genParallel: 1, burst: false },
  normal: { browser: { single: false, humanize: true, viewport: { width: 1280, height: 800 }, extraArgs: [] }, watchIntervalMs: 2500, parallel: 2, genParallel: 2, burst: true },
};

export function tuneSettings(profile) {
  const p = PROFILES[profile] || PROFILES.normal;
  return { profile, ...p };
}

/** Detecta o hardware, escolhe o perfil e grava lite.json + autotune.json. */
export function autotune({ forceProfile = null, log = () => {} } = {}) {
  const hw = detectHardware();
  const pick = forceProfile ? { profile: forceProfile, reason: 'forcado' } : pickProfile(hw);
  fs.mkdirSync(DIR(), { recursive: true });
  fs.writeFileSync(LITE(), JSON.stringify({ mode: pick.profile === 'normal' ? 'normal' : 'lite', profile: pick.profile, at: new Date().toISOString(), auto: true }), null, 2);
  fs.writeFileSync(TUNE(), JSON.stringify({ at: new Date().toISOString(), hardware: hw, profile: pick.profile, reason: pick.reason, settings: tuneSettings(pick.profile) }, null, 2));
  log('  autotune: ' + hw.model + ' · ' + hw.cores + ' threads · ' + hw.ramGB + 'GB' + (hw.diskType ? ' · ' + hw.diskType : '') + (hw.gpu ? ' · ' + hw.gpu : '') + ' => perfil ' + pick.profile + ' (' + pick.reason + ')');
  return { profile: pick.profile, reason: pick.reason, hardware: hw, settings: tuneSettings(pick.profile) };
}

export function autotuneStatus() {
  try { return JSON.parse(fs.readFileSync(TUNE(), 'utf8')); } catch { return null; }
}
