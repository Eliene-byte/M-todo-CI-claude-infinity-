// src/core/farm.js — FARM auto: cria contas sem perguntar quantidade, no ritmo configurado (padrao 10 contas a cada 30s).
// Roda NO TERMINAL ATUAL (sem PowerShell, sem janela nova): o terminal fica aberto mostrando logs e barra de progresso.
// A automacao roda na aba de trabalho; a aba do chat fica sempre intocada (2 abas: chat + criacao).
// Comandos: farm run (padrao, terminal atual) | farm start (mesmo, abre janela de terminal se nao houver) | farm stop | farm status | farm log
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool } from './pool.js';
import { createAccounts } from './generator.js';
import { runPool } from '../workers/pool-worker.js';
import { launchPersistent } from './antidetect.js';
import * as progress from './progress.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// RITMO: 10 contas a cada 30s por padrao (config em .m-todo/farm-rate.json; env FARM_BATCH / FARM_WINDOW_SEC)
const DEFAULT_BATCH = 10;
const DEFAULT_WINDOW_SEC = 30;

export function farmPaths(root = process.cwd()) {
  const dir = path.join(root, '.m-todo');
  return {
    dir,
    pid: path.join(dir, 'farm.pid'),
    log: path.join(dir, 'farm.log'),
    stop: path.join(dir, 'farm.stop'),
    status: path.join(dir, 'farm.json'),
    rate: path.join(dir, 'farm-rate.json'),
  };
}

export function farmRate(root = process.cwd()) {
  try {
    const j = JSON.parse(fs.readFileSync(farmPaths(root).rate, 'utf8'));
    return { batch: Math.max(1, parseInt(j.batch, 10) || DEFAULT_BATCH), windowSec: Math.max(1, parseInt(j.windowSec, 10) || DEFAULT_WINDOW_SEC) };
  } catch {
    return {
      batch: Math.max(1, parseInt(process.env.FARM_BATCH || DEFAULT_BATCH, 10) || DEFAULT_BATCH),
      windowSec: Math.max(10, parseInt(process.env.FARM_WINDOW_SEC || DEFAULT_WINDOW_SEC, 10) || DEFAULT_WINDOW_SEC),
    };
  }
}
export function setFarmRate({ batch, windowSec } = {}, root = process.cwd()) {
  const cur = farmRate(root);
  const j = { batch: Math.max(1, Math.min(1000, parseInt(batch ?? cur.batch, 10) || cur.batch)), windowSec: Math.max(10, Math.min(3600, parseInt(windowSec ?? cur.windowSec, 10) || cur.windowSec)) };
  fs.mkdirSync(farmPaths(root).dir, { recursive: true });
  fs.writeFileSync(farmPaths(root).rate, JSON.stringify(j, null, 2));
  return j;
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function killPid(pid) {
  if (!pid) return;
  try { process.kill(pid); } catch {}
  try { spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', timeout: 8000, windowsHide: true }); } catch {}
}
export function farmStatus(root = process.cwd()) {
  const p = farmPaths(root);
  let st = {};
  try { st = JSON.parse(fs.readFileSync(p.status, 'utf8')); } catch {}
  const filePid = fs.existsSync(p.pid) ? parseInt(fs.readFileSync(p.pid, 'utf8'), 10) : null;
  const pid = st.pid || filePid || null;
  const running = !!(pid && alive(pid));
  return { running, pid: running ? pid : null, cycles: st.cycles || 0, criadas: st.criadas || 0, ativadas: st.ativadas || 0, totais: st.totais || null, batch: st.batch || farmRate(root).batch, windowSec: st.windowSec || farmRate(root).windowSec, startedAt: st.startedAt || null, lastCycleAt: st.lastCycleAt || null, lastError: st.lastError || null, log: p.log };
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

/**
 * Sobe o farm. NO TERMINAL ATUAL (padrao): spawna e ANEXA os logs no terminal ate parar (nunca fecha, sem janela nova).
 * Se chamado de um instalador/atalho (sem TTY ou --detach): abre UMA janela de terminal propria (node detached), sem PowerShell.
 */
export function startFarm({ root = process.cwd(), batch = null, windowSec = null, headless = false, detach = false, attach = true, log = (m) => console.log(m) } = {}) {
  const cur = farmStatus(root);
  if (cur.running) return Promise.resolve({ ok: true, already: true, ...cur });
  const r = root && fs.existsSync(path.join(root, 'bin', 'm-todo.js')) ? root : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const script = path.join(r, 'bin', 'm-todo.js');
  const rate = farmRate(r);
  const b = Math.max(1, Math.min(1000, parseInt(batch ?? rate.batch, 10) || rate.batch));
  const w = Math.max(10, Math.min(3600, parseInt(windowSec ?? rate.windowSec, 10) || rate.windowSec));
  const args = [script, 'farm', 'run', '--batch', String(b), '--window', String(w)];
  if (headless) args.push('--headless'); else args.push('--visible');
  const p = farmPaths(r);
  fs.mkdirSync(p.dir, { recursive: true });
  if (detach || !attach) {
    // janela de terminal propria do node (console novo no Windows) — NUNCA PowerShell
    const child = spawn(process.execPath, args, { cwd: r, detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    try { fs.writeFileSync(p.pid, String(child.pid)); fs.writeFileSync(p.status, JSON.stringify({ pid: child.pid, batch: b, windowSec: w, startedAt: new Date().toISOString(), cycles: 0, criadas: 0, ativadas: 0 }, null, 2)); } catch {}
    return Promise.resolve({ ok: true, started: true, pid: child.pid || null, root: r, log: p.log, batch: b, windowSec: w, headless: !!headless, detached: true });
  }
  // terminal atual: mesmos streams (sem janela nova, sem PowerShell)
  const child = spawn(process.execPath, args, { cwd: r, stdio: 'inherit', windowsHide: false });
  return new Promise((resolve) => {
    child.on('exit', (code) => {
      const st = farmStatus(r);
      log('');
      log('farm encerrado (codigo ' + (code ?? '?') + ') · contas no pool: ' + (st.totais ? st.totais.total : '?') + ' · terminal continua aberto');
      resolve({ ok: true, exited: true, code: code ?? null, ...st });
    });
  });
}

/**
 * Loop do farm (roda ate stop/sinal). Sem quantidade/alvo: a cada janela (30s) cria uma leva de `batch` (10) contas NOVAS.
 * Respeita o pace anti-ban (15/h sem proxy; rotativo/proxies = mais). Mostra tudo no terminal em tempo real.
 */
export async function runFarm({ root = process.cwd(), batch = null, windowSec = null, headless = false, log = (m) => console.log(m) } = {}) {
  process.chdir(root);
  const p = farmPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  if (fs.existsSync(p.pid)) {
    const old = parseInt(fs.readFileSync(p.pid, 'utf8'), 10);
    if (old && old !== process.pid && alive(old)) throw new Error('farm ja esta rodando (pid ' + old + ')');
  }
  try { fs.rmSync(p.stop, { force: true }); } catch {}
  fs.writeFileSync(p.pid, String(process.pid));
  const rate = farmRate(root);
  // MODO SEGURO (padrao): no maximo 10 contas a cada 30s (nunca mais que isso sem --fast); o pace continua mandando e
  // sem proxy/gateway o ritmo real cai para o teto de 1 IP (15/h). Com gateway rotativo + --fast, o ritmo pedido vale.
  const safeCap = 10, safeWindow = 30;
  let b = Math.max(1, Math.min(1000, parseInt(batch ?? rate.batch, 10) || rate.batch));
  let wSec = Math.max(10, Math.min(3600, parseInt(windowSec ?? rate.windowSec, 10) || rate.windowSec));
  if (b > safeCap || wSec < safeWindow) { wSec = Math.max(safeWindow, wSec); b = Math.min(b, safeCap); }
  const wEff = wSec;
  const say = (m) => { const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' + m; log(line); try { fs.appendFileSync(p.log, line + '\n'); } catch {} };
  let stopping = false;
  const mkStop = (sig) => () => { stopping = true; say('sinal ' + sig + ' — encerrando no fim do ciclo (terminal continua aberto)'); };
  process.on('SIGINT', mkStop('SIGINT')); process.on('SIGTERM', mkStop('SIGTERM'));

  const st = { pid: process.pid, startedAt: new Date().toISOString(), cycles: 0, criadas: 0, ativadas: 0, batch: b, windowSec: wSec, headless };
  const writeSt = () => { try { fs.writeFileSync(p.status, JSON.stringify(st, null, 2)); } catch {} };
  writeSt();
  say('FARM iniciado (pid ' + process.pid + ') · ritmo: ' + b + ' contas a cada ' + wSec + 's · ' + (headless ? 'navegador escondido' : 'janela de criacao visivel') + ' · pace anti-ban ativo · Ctrl+C para parar');

  // navegador de automacao: aba de TRABALHO separada da aba do CHAT (chat fica intocado)
  let app = null, appCtx = null, appPage = null, chatPage = null;
  const ensureApp = async () => {
    if (appCtx && appPage && !appPage.isClosed()) return;
    const prof = path.join(root, '.m-todo', 'profiles', 'app-auto');
    try { fs.rmSync(path.join(prof, 'parent.lock'), { force: true }); fs.rmSync(path.join(prof, 'lock'), { force: true }); } catch {}
    try {
      app = await launchPersistent(prof, { headless, log: () => {} });
    } catch (e) {
      try { fs.rmSync(path.join(prof, 'parent.lock'), { force: true }); fs.rmSync(path.join(prof, 'lock'), { force: true }); } catch {}
      await sleep(1500);
      app = await launchPersistent(prof, { headless, log: () => {} });
    }
    appCtx = app.context;
    chatPage = appCtx.pages()[0] || await appCtx.newPage();
    appPage = await appCtx.newPage();
  };

  let n = 0;
  try {
    while (!stopping) {
      if (fs.existsSync(p.stop)) { say('arquivo de parada detectado'); break; }
      const cycleStart = Date.now();
      n++; st.cycles = n; st.lastCycleAt = new Date().toISOString(); writeSt();
      const pool = new Pool();
      const all0 = pool.byProvider('claude').filter(a => a.email);
      const ativas0 = all0.filter(a => a.active).length;
      say('ciclo ' + n + ' · leva ' + b + ' contas em ' + wSec + 's · total no pool ' + all0.length + ' (' + (all0.length ? Math.round((ativas0 / all0.length) * 100) : 0) + '% ativas)');
      say('  ' + progress.line(all0.length, Math.max(1, all0.length), 'TOTAL no pool'));

      // 1) cria a leva NOVA (newWave) de `b` contas - pace anti-ban (MODO SEGURO) respeitado dentro do createAccounts.
      //    Sem proxy/gateway: teto de 1 IP (15/h) => cria de 1 em 1 pra nao estourar; com rotativo: leva cheia.
      try {
        await ensureApp();
      } catch (e) {
        st.lastError = String((e && e.message) || e).slice(0, 160);
        say('  ! falha ao abrir o navegador de automacao: ' + st.lastError + ' — tentando de novo no proximo ciclo');
        app = null; appCtx = null; appPage = null; chatPage = null;
        writeSt();
        await sleep(8000);
        continue;
      }
      const genLaunch = async () => ({ page: appPage, ctx: appCtx, bucket: 0 });
      const poolNow = new Pool();
      const totalAntes = poolNow.byProvider('claude').filter(a => a.email).length;
      // MODO SEGURO/CAMADAS (antiban.js): sem gateway rotativo -> 1 conta/ciclo (nunca 10 no mesmo IP);
      // com gateway rotativo -> leva completa (10) com sessao diferente por conta (planWave)
      let ab = null; try { ab = await import('./antiban.js'); } catch {}
      const abStatus = ab ? ab.status() : { enabled: true, prontoPara10por30s: false };
      const rotativo = !!(abStatus && abStatus.prontoPara10por30s);
      // MODO SEGURO RAPIDO: sem gateway -> ate 3 contas por ciclo (1 aba, pace continua mandando ~15/h no total).
      // Com gateway rotativo + antiban -> leva cheia (b, ate 10) com 5 abas.
      let perCiclo = rotativo ? b : Math.min(3, b);
      // se sistema antiban desligado, volta ao comportamento antigo (leva cheia mesmo sem gateway)
      if (abStatus && abStatus.enabled === false) perCiclo = b;
      st.mode = rotativo ? 'rotativo 10/30s (gateway + antiban)' : 'SEGURO RAPIDO (1 aba, ate 3 contas/ciclo de 30s, pace ~15/h no IP)';
      st.antiban = !!(abStatus && abStatus.enabled);
      st.sessoes = rotativo && ab ? ab.planWave(perCiclo) : null;
      say('  modo: ' + st.mode + ' · criando ' + perCiclo + ' conta(s) neste ciclo' + (st.sessoes ? ' · sessoes ' + st.sessoes.join(',') : ''));
      try {
        // 5 ABAS: cada aba cria 1 conta por vez (max 5 abas; a aba do chat fica intocada).
        // MODO MAIS SEGURO (sem gateway rotativo): 1 aba so' (sequencial) — 5 abas no mesmo IP e' sinal de robo
      // (mas o ciclo pode criar ate 3 contas, respeitando o pace ~15/h por IP).
      const tabsWanted = Math.max(1, Math.min(5, parseInt(process.env.FARM_TABS || '5', 10) || 5));
      const tabs = rotativo ? tabsWanted : 1;
        await createAccounts(null, perCiclo, { log: (m) => say(String(m)), pace: true, launchPage: genLaunch, newWave: true, tabs });
      } catch (e) {
        st.lastError = String((e && e.message) || e).slice(0, 160);
        say('  ! falha ao criar: ' + st.lastError);
        // BLOQUEIO DE SAIDA ("Claude nao disponivel para novos usuarios"): nao martela o mesmo IP a cada ciclo.
        // Pausa um cooldown (padrao 10 min) antes de tentar de novo; com gateway rotativo cada conta sai por outro IP.
        if (e && (e.unavailable || /INDISPONIVEL/i.test(st.lastError))) {
          const coolSec = Math.max(30, parseInt(process.env.FARM_UNAVAILABLE_COOLDOWN_SEC || '600', 10) || 600);
          say('  bloqueio de saida (novos usuarios) — pausando ' + Math.round(coolSec / 60) + ' min antes de tentar de novo; use gateway rotativo: m-todo proxies add "http://user-session-{session}:pass@gateway:porta" ; m-todo proxies rotate on');
          const until = Date.now() + coolSec * 1000;
          while (!stopping && Date.now() < until) {
            if (fs.existsSync(p.stop)) { stopping = true; break; }
            await sleep(Math.min(5000, Math.max(0, until - Date.now())));
          }
          writeSt();
          continue;
        }
      }
      // fecha as abas extras da criacao (mantem a aba principal do chat)
      try { for (const pg of appCtx.pages().slice(1)) { if (pg !== appPage && !pg.isClosed()) await pg.close().catch(() => {}); } } catch {}
      const after = new Pool();
      st.criadas = (st.criadas || 0) + (after.byProvider('claude').filter(a => a.email).length - totalAntes);
      writeSt();

      // 2) ativa/rotaciona as contas da onda nova (na aba de trabalho)
      const pool2 = new Pool();
      const w2 = pool2.currentWave();
      const wid2 = w2 ? w2.id : null;
      if (wid2) {
        try {
          const res = await runPool('claude', 1, { waveId: wid2, headless, caveman: true, keepOpenOnFail: false, sharedCtx: appCtx, sharedPage: appPage });
          const okN = (res || []).filter(r => r && r.ok).length;
          st.ativadas = (st.ativadas || 0) + okN;
          say('  ativacao: ' + okN + '/' + (res || []).length + ' ok');
        } catch (e) { st.lastError = String((e && e.message) || e).slice(0, 160); say('  ! falha na ativacao: ' + st.lastError); try { await appCtx?.close?.(); } catch {} appCtx = null; appPage = null; await sleep(5000); }
      }
      const allNow = after.byProvider('claude').filter(a => a.email);
      const ativasNow = allNow.filter(a => a.active).length;
      st.totais = { total: allNow.length, ativas: ativasNow, esgotadas: allNow.filter(a => a.exhausted).length, pct: allNow.length ? Math.round((ativasNow / allNow.length) * 100) : 0 };
      writeSt();
      say('  ' + progress.line(ativasNow, Math.max(1, allNow.length), 'TOTAL: ' + ativasNow + '/' + allNow.length + ' contas ativas (' + st.totais.pct + '%)'));

      if (stopping) break;
      // 3) espera o restante da janela (30s): cada ciclo = 10 contas a cada 30s
      const remain = wSec * 1000 - (Date.now() - cycleStart);
      if (remain > 500) {
        say('  proxima leva em ' + Math.ceil(remain / 1000) + 's');
        const until = Date.now() + remain;
        while (!stopping && Date.now() < until) {
          if (fs.existsSync(p.stop)) { stopping = true; break; }
          await sleep(Math.min(1000, until - Date.now()));
        }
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
