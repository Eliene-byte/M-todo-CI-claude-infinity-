// src/core/farm.js — FARM continuo em segundo plano: cria contas sem parar, sem perguntar quantidade.
// Nao existe "alvo": ele mantem uma onda sempre com contas novas, cria mais quando acaba, ativa/rotaciona
// em segundo plano (headless) e respeita o pace anti-ban (15/h por IP; com proxies = N*15/h).
// Comandos: farm start (destacado, escondido) | farm run (primeiro plano) | farm stop | farm status | farm log
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool } from './pool.js';
import { load, save } from './state.js';
import { createAccounts, makeGenLauncher } from './generator.js';
import { runPool } from '../workers/pool-worker.js';
import { launchPersistent } from './antidetect.js';
import * as progress from './progress.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export function farmPaths(root = process.cwd()) {
  const dir = path.join(root, '.m-todo');
  return {
    dir,
    pid: path.join(dir, 'farm.pid'),
    log: path.join(dir, 'farm.log'),
    stop: path.join(dir, 'farm.stop'),
    status: path.join(dir, 'farm.json'),
  };
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function killPid(pid) {
  if (!pid) return;
  try { process.kill(pid); } catch {}
  try { spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', timeout: 8000 }); } catch {}
}
export function farmStatus(root = process.cwd()) {
  const p = farmPaths(root);
  let st = {};
  try { st = JSON.parse(fs.readFileSync(p.status, 'utf8')); } catch {}
  const filePid = fs.existsSync(p.pid) ? parseInt(fs.readFileSync(p.pid, 'utf8'), 10) : null;
  const pid = st.pid || filePid || null;
  const running = !!(pid && alive(pid));
  return { running, pid: running ? pid : null, cycles: st.cycles || 0, criadas: st.criadas || 0, ativadas: st.ativadas || 0, totais: st.totais || null, startedAt: st.startedAt || null, lastCycleAt: st.lastCycleAt || null, lastError: st.lastError || null, log: p.log };
}

export function tailFarmLog(lines = 30, root = process.cwd()) {
  try { return fs.readFileSync(farmPaths(root).log, 'utf8').split(/\r?\n/).filter(Boolean).slice(-Math.max(1, lines)); } catch { return []; }
}

export function stopFarm(root = process.cwd()) {
  const p = farmPaths(root);
  try { fs.mkdirSync(p.dir, { recursive: true }); fs.writeFileSync(p.stop, new Date().toISOString()); } catch {}
  const st = farmStatus(root);
  let killed = false;
  if (st.pid) { killPid(st.pid); killed = true; }
  return { ok: true, stopped: killed, pid: killed ? st.pid : null };
}

/** Sobe o farm em segundo plano (processo destacado, sem janela de terminal). */
export function startFarm({ root = process.cwd(), batch = 20, headless = true } = {}) {
  const cur = farmStatus(root);
  if (cur.running) return { ok: true, already: true, ...cur };   // (o CLI para o antigo antes de chamar)
  const r = root && fs.existsSync(path.join(root, 'bin', 'm-todo.js')) ? root : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const script = path.join(r, 'bin', 'm-todo.js');
  const args = [script, 'farm', 'run', '--batch', String(Math.max(1, Math.min(100, parseInt(batch, 10) || 20)))];
  if (headless) args.push('--headless'); else args.push('--visible');
  // janela de TERMINAL visivel propria do node (detached cria console novo no Windows) — automacao conforme --visible/--headless
  const child = spawn(process.execPath, args, { cwd: r, detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  const p = farmPaths(r);
  try { fs.mkdirSync(p.dir, { recursive: true }); fs.writeFileSync(p.pid, String(child.pid)); fs.writeFileSync(p.status, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString(), cycles: 0, criadas: 0, ativadas: 0 }, null, 2)); } catch {}
  return { ok: true, started: true, pid: child.pid || null, root: r, log: p.log, batch: Math.max(1, Math.min(100, parseInt(batch, 10) || 5)), headless: !!headless };
}

/**
 * Loop do farm (roda ate stop/sinal). Nao pede quantidade: batch e' o tamanho de cada leva de contas novas.
 * Mantem a onda atual com contas; quando a onda esgota/esvazia, cria outra leva (newWave) automaticamente.
 */
export async function runFarm({ root = process.cwd(), batch = 5, headless = true, log = (m) => console.log(m) } = {}) {
  process.chdir(root);
  const p = farmPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  if (fs.existsSync(p.pid)) {
    const old = parseInt(fs.readFileSync(p.pid, 'utf8'), 10);
    if (old && old !== process.pid && alive(old)) throw new Error('farm ja esta rodando (pid ' + old + ')');
  }
  try { fs.rmSync(p.stop, { force: true }); } catch {}
  fs.writeFileSync(p.pid, String(process.pid));
  const say = (m) => { const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' + m; log(line); try { fs.appendFileSync(p.log, line + '\n'); } catch {} };
  let stopping = false;
  const mkStop = (sig) => () => { stopping = true; say('sinal ' + sig + ' — encerrando no fim do ciclo'); };
  process.on('SIGINT', mkStop('SIGINT')); process.on('SIGTERM', mkStop('SIGTERM'));

  const st = { pid: process.pid, startedAt: new Date().toISOString(), cycles: 0, criadas: 0, ativadas: 0, batch, headless };
  const writeSt = () => { try { fs.writeFileSync(p.status, JSON.stringify(st, null, 2)); } catch {} };
  writeSt();
  say('FARM iniciado (pid ' + process.pid + ') · sem quantidade/alvo · leva=' + batch + ' · ' + (headless ? 'segundo plano (headless)' : 'janela visivel') + ' · teto anti-ban do pace continua');

  // um unico navegador de automacao (headless) reaproveitado em todas as levas
  let app = null, appCtx = null, appPage = null, chatPage = null;
  const ensureApp = async () => {
    if (appCtx && appPage && !appPage.isClosed()) return;
    const prof = path.join(root, '.m-todo', 'profiles', 'app-auto');
    try { fs.rmSync(path.join(prof, 'parent.lock'), { force: true }); fs.rmSync(path.join(prof, 'lock'), { force: true }); } catch {}
    try {
      app = await launchPersistent(prof, { headless, log: () => {} });
    } catch (e) {
      // perfil travado de execucao anterior: remove locks e tenta de novo
      try { fs.rmSync(path.join(prof, 'parent.lock'), { force: true }); fs.rmSync(path.join(prof, 'lock'), { force: true }); } catch {}
      await sleep(1500);
      app = await launchPersistent(prof, { headless, log: () => {} });
    }
    appCtx = app.context;
    // aba do CHAT (primeira) fica intocada; automacao roda numa aba propria
    chatPage = appCtx.pages()[0] || await appCtx.newPage();
    appPage = await appCtx.newPage();
  };

  let n = 0;
  try {
    while (!stopping) {
      if (fs.existsSync(p.stop)) { say('arquivo de parada detectado'); break; }
      n++; st.cycles = n; st.lastCycleAt = new Date().toISOString(); writeSt();
      const pool = new Pool();
      const wave = pool.currentWave();
      const waveId = wave ? wave.id : null;
      const waveTotal = waveId ? pool.waveAccounts(waveId, 'claude').length : 0;
      const avail = waveId ? pool.available('claude', { waveId }).filter(a => a.email).length : 0;
      const waveExh = waveId ? pool.exhaustedAccounts('claude', { waveId }).length : 0;
      say('ciclo ' + n + ': onda=' + (waveId || 'nenhuma') + ' contas=' + waveTotal + ' disponiveis=' + avail + ' esgotadas=' + waveExh);
      say('  ' + progress.line(waveTotal, Math.max(batch, waveTotal), 'onda ' + (waveId || '-')));
      {
        const all = pool.byProvider('claude').filter(a => a.email);
        const ativas = all.filter(a => a.active).length;
        const esgot = all.filter(a => a.exhausted).length;
        const pct = all.length ? Math.round((ativas / all.length) * 100) : 0;
        say('  ' + progress.line(ativas, Math.max(1, all.length), 'TOTAL: ' + ativas + '/' + all.length + ' contas ativas (' + pct + '%) · esgotadas ' + esgot + ' · disponiveis ' + avail));
        st.totais = { total: all.length, ativas, esgotadas: esgot, disponiveis: avail, pct };
        writeSt();
      }

      // 1) sem onda ou onda toda esgotada/vazia -> cria leva NOVA de contas (sem perguntar nada)
      if (!waveId || (avail === 0 && (waveTotal === 0 || waveExh >= waveTotal))) {
        say('  criando leva nova de ' + batch + ' conta(s) NOVA(S) em segundo plano...');
        await ensureApp();
        const genLaunch = async () => ({ page: appPage, ctx: appCtx, bucket: 0 });
        try {
          await createAccounts(null, batch, { log: (m) => say(String(m)), pace: true, launchPage: genLaunch, newWave: true });
        } catch (e) { st.lastError = String((e && e.message) || e).slice(0, 160); say('  ! falha ao criar: ' + st.lastError); }
        const after = new Pool();
        st.criadas = (st.criadas || 0) + (after.currentWave() ? after.waveCount(after.currentWave().id, 'claude') : 0);
        writeSt();
        {
          const allNow = after.byProvider('claude').filter(a => a.email);
          say('  ' + progress.line(allNow.filter(a => a.active).length, Math.max(1, allNow.length), 'TOTAL agora: ' + allNow.length + ' contas no pool'));
        }
      }

      // 2) ativa/rotaciona as contas disponiveis da onda (headless, na aba de automacao)
      const pool2 = new Pool();
      const w2 = pool2.currentWave();
      const wid2 = w2 ? w2.id : null;
      const pend = wid2 ? pool2.available('claude', { waveId: wid2 }).filter(a => a.email).length : 0;
      if (pend > 0) {
        try {
          await ensureApp();
          const res = await runPool('claude', 1, { waveId: wid2, headless, caveman: true, keepOpenOnFail: false, sharedCtx: appCtx, sharedPage: appPage });
          const okN = (res || []).filter(r => r && r.ok).length;
          st.ativadas = (st.ativadas || 0) + okN;
          say('  ativacao: ' + okN + '/' + (res || []).length + ' ok');
        } catch (e) { st.lastError = String((e && e.message) || e).slice(0, 160); say('  ! falha na ativacao: ' + st.lastError); try { await appCtx?.close?.(); } catch {} appCtx = null; appPage = null; await sleep(15000); }
      }
      writeSt();
      if (stopping) break;
      // pausa curta entre ciclos (o pace controla o ritmo real)
      for (let i = 0; i < 10 && !stopping; i++) {
        if (fs.existsSync(p.stop)) { stopping = true; break; }
        await sleep(1000);
      }
    }
  } finally {
    try { await appCtx?.close?.(); } catch {}
    try { fs.rmSync(p.stop, { force: true }); } catch {}
    try { const cur = parseInt(fs.readFileSync(p.pid, 'utf8'), 10); if (cur === process.pid) fs.rmSync(p.pid, { force: true }); } catch {}
    st.stoppedAt = new Date().toISOString(); writeSt();
    say('FARM encerrado');
  }
  return farmStatus(root);
}
