// src/core/daemon.js — modo continuo: mantem o pool no alvo sozinho, em segundo plano.
// Nao precisa abrir o app: um ciclo gera contas que faltam, ativa as pendentes e dorme.
// Log em .m-todo/daemon.log · status em .m-todo/daemon.json · pid em .m-todo/daemon.pid
// Inicio: `daemon start/install` sobe o processo agora, sem autostart.
// Autostart no logon (Windows: VBS na pasta Inicializar; ou Tarefa Agendada) SO com --autostart / --task.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { load, save, log as stateLog } from './state.js';
import { Pool } from './pool.js';
import { createAccounts, makeGenLauncher } from './generator.js';
import { runAccount } from '../workers/pool-worker.js';
import { routerStep } from './router-pool.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clampTarget = (n) => Math.max(1, Math.min(7000, parseInt(n, 10) || 20));
const clampInterval = (n) => Math.max(5, Math.min(720, parseInt(n, 10) || 45));

export function daemonPaths(root = process.cwd()) {
  const dir = path.join(root, '.m-todo');
  return {
    dir,
    pid: path.join(dir, 'daemon.pid'),
    status: path.join(dir, 'daemon.json'),
    log: path.join(dir, 'daemon.log'),
    stop: path.join(dir, 'daemon.stop'),
  };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

export function daemonStatus(root = process.cwd()) {
  const p = daemonPaths(root);
  const st = readJson(p.status) || {};
  const filePid = fs.existsSync(p.pid) ? parseInt(fs.readFileSync(p.pid, 'utf8'), 10) : null;
  const pid = st.pid || filePid || null;
  const running = !!(pid && alive(pid));
  return {
    running,
    pid: running ? pid : null,
    target: st.target || null,
    intervalMin: st.intervalMin || null,
    cycles: st.cycles || 0,
    startedAt: st.startedAt || null,
    lastCycleAt: st.lastCycleAt || null,
    nextCycleAt: st.nextCycleAt || null,
    log: p.log,
    autostart: autostartInfo(root),
  };
}

// ---------------- autostart ----------------
function startupDir() {
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'LaunchAgents');
  return path.join(os.homedir(), '.config', 'autostart');
}

function vbsPath() { return path.join(startupDir(), 'M-todo-daemon.vbs'); }
function desktopFile() { return path.join(startupDir(), 'M-todo-daemon.desktop'); }
const TASK_NAME = 'M-todo Daemon';

function rootOf(root) {
  // pasta do app (onde vive bin/m-todo.js)
  const here = path.dirname(fileURLToPath(import.meta.url));
  const guess = path.resolve(here, '..', '..');
  if (root && fs.existsSync(path.join(root, 'bin', 'm-todo.js'))) return root;
  return guess;
}

export function autostartInfo(root = process.cwd()) {
  const r = rootOf(root);
  if (process.platform === 'win32') {
    const vbs = vbsPath();
    if (fs.existsSync(vbs)) return { installed: true, kind: 'startup-vbs', path: vbs };
    const q = spawnSync('schtasks', ['/Query', '/TN', TASK_NAME], { stdio: 'ignore' });
    if (q.status === 0) return { installed: true, kind: 'task-scheduler', path: TASK_NAME };
    return { installed: false };
  }
  if (process.platform === 'darwin') {
    const f = path.join(startupDir(), 'com.mtodo.daemon.plist');
    return fs.existsSync(f) ? { installed: true, kind: 'launchd', path: f } : { installed: false };
  }
  const f = desktopFile();
  return fs.existsSync(f) ? { installed: true, kind: 'xdg-autostart', path: f } : { installed: false };
}

function daemonArgs({ target, intervalMin, headless }) {
  const parts = ['daemon', 'run'];
  if (target) parts.push('--target', String(clampTarget(target)));
  parts.push('--interval', String(clampInterval(intervalMin)));
  if (headless) parts.push('--headless');
  return parts;
}

export function installAutostart({ root = process.cwd(), target, intervalMin = 45, headless = false, task = false, autostart = false, startNow = true } = {}) {
  const r = rootOf(root);
  const args = daemonArgs({ target, intervalMin, headless });
  const nodeExe = process.execPath;
  const script = path.join(r, 'bin', 'm-todo.js');
  const installed = [];
  const wantBoot = !!(autostart || task);

  if (process.platform === 'win32') {
    if (wantBoot) {
      // 1) Pasta Inicializar (sem admin) — VBS roda escondido no logon (SO com --autostart)
      fs.mkdirSync(startupDir(), { recursive: true });
      const cmd = `"${nodeExe}" "${script}" ${args.join(' ')}`;
      const vbs = [
        'Set sh = CreateObject("WScript.Shell")',
        `sh.CurrentDirectory = "${r}"`,
        `sh.Run "${cmd.replace(/"/g, '""')}", 0, False`,
      ].join('\r\n') + '\r\n';
      fs.writeFileSync(vbsPath(), vbs, 'ascii');
      installed.push({ kind: 'startup-vbs', path: vbsPath() });
    }
    // 2) Tarefa Agendada (opcional, --task)
    if (task) {
      const tr = `"${nodeExe}" "${script}" ${args.join(' ')}`;
      const c = spawnSync('schtasks', ['/Create', '/TN', TASK_NAME, '/TR', tr, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F'], { encoding: 'utf8' });
      if (c.status === 0) installed.push({ kind: 'task-scheduler', path: TASK_NAME });
      else installed.push({ kind: 'task-scheduler', error: String(c.stderr || c.stdout || '').trim().slice(0, 120) });
    }
    if (startNow) {
      // dispara o daemon agora, escondido, direto pelo node (nao depende de VBS/autostart)
      const child = spawn(nodeExe, [script, ...args], { cwd: r, detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      return { ok: true, started: true, pid: child.pid || null, autostart: wantBoot, installed, root: r, args };
    }
  } else if (process.platform === 'darwin') {
    if (wantBoot) {
      fs.mkdirSync(startupDir(), { recursive: true });
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.mtodo.daemon</string>
<key>ProgramArguments</key><array>${[nodeExe, script, ...args].map((a) => `<string>${a}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${r}</string>
<key>RunAtLoad</key><true/>
</dict></plist>
`;
      const f = path.join(startupDir(), 'com.mtodo.daemon.plist');
      fs.writeFileSync(f, plist, 'utf8');
      installed.push({ kind: 'launchd', path: f });
    }
    if (startNow) spawn(nodeExe, [script, ...args], { cwd: r, detached: true, stdio: 'ignore' }).unref();
  } else {
    if (wantBoot) {
      fs.mkdirSync(startupDir(), { recursive: true });
      const f = desktopFile();
      const lex = [nodeExe, script, ...args].map((a) => `"${a}"`).join(' ');
      fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=M-todo Daemon\nExec=${lex}\nPath=${r}\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`, 'utf8');
      installed.push({ kind: 'xdg-autostart', path: f });
    }
    if (startNow) spawn(nodeExe, [script, ...args], { cwd: r, detached: true, stdio: 'ignore' }).unref();
  }
  return { ok: true, installed, root: r, args, autostart: wantBoot, started: !!startNow };
}

export function uninstallAutostart() {
  const removed = [];
  if (process.platform === 'win32') {
    for (const f of [vbsPath()]) { if (fs.existsSync(f)) { fs.rmSync(f, { force: true }); removed.push(f); } }
    const q = spawnSync('schtasks', ['/Query', '/TN', TASK_NAME], { stdio: 'ignore' });
    if (q.status === 0) { spawnSync('schtasks', ['/Delete', '/TN', TASK_NAME, '/F'], { stdio: 'ignore' }); removed.push(TASK_NAME); }
  } else if (process.platform === 'darwin') {
    const f = path.join(startupDir(), 'com.mtodo.daemon.plist');
    if (fs.existsSync(f)) { fs.rmSync(f, { force: true }); removed.push(f); }
  } else {
    if (fs.existsSync(desktopFile())) { fs.rmSync(desktopFile(), { force: true }); removed.push(desktopFile()); }
  }
  return { ok: true, removed };
}

export function stopDaemon(root = process.cwd()) {
  const p = daemonPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.stop, new Date().toISOString());
  const st = readJson(p.status);
  const filePid = fs.existsSync(p.pid) ? parseInt(fs.readFileSync(p.pid, 'utf8'), 10) : null;
  const pid = st?.pid || filePid;
  let killed = false;
  if (pid && alive(pid)) {
    try { process.kill(pid); killed = true; } catch {}
  }
  return { ok: true, stopped: killed, pid: killed ? pid : null };
}

// ---------------- loop ----------------
export async function runDaemon(opts = {}) {
  const root = rootOf(opts.root || process.cwd());
  process.chdir(root);
  const p = daemonPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });

  // instancia unica
  if (fs.existsSync(p.pid)) {
    const old = parseInt(fs.readFileSync(p.pid, 'utf8'), 10);
    if (old && old !== process.pid && alive(old)) throw new Error('daemon ja esta rodando (pid ' + old + ')');
  }
  try { fs.rmSync(p.stop, { force: true }); } catch {}
  fs.writeFileSync(p.pid, String(process.pid));

  const say = (m) => {
    const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 19) + '] ' + m;
    console.log(line);
    try { fs.appendFileSync(p.log, line + '\n'); } catch {}
  };
  let stopping = false;
  const mkStop = (sig) => () => { stopping = true; say('sinal ' + sig + ' — encerrando com o ciclo atual'); };
  process.on('SIGINT', mkStop('SIGINT'));
  process.on('SIGTERM', mkStop('SIGTERM'));

  const initial = load();
  const target = clampTarget(opts.target || initial.target || initial.total || 20);
  const intervalMin = clampInterval(opts.intervalMin || initial.daemonInterval || 45);
  // padrao: janela visivel (tempo real). --headless = segundo plano, sem janela.
  const headless = opts.headless === true;
  const maxCycles = Number(opts.cycles || 0) || Infinity;
  const once = !!opts.once;

  let st = {
    pid: process.pid, target, intervalMin, headless,
    cycles: 0, startedAt: new Date().toISOString(), lastCycleAt: null, nextCycleAt: null,
  };
  const writeSt = () => { try { fs.writeFileSync(p.status, JSON.stringify(st, null, 2)); } catch {} };
  writeSt();
  say('daemon iniciado (pid ' + process.pid + ') · alvo=' + target + ' · intervalo=' + intervalMin + 'min · ' + (headless ? 'headless' : 'janela visivel') + ' · raiz=' + root);

  const cycle = async (n) => {
    let s = load();
    if (!Array.isArray(s.accounts)) s.accounts = [];
    const tgt = clampTarget(opts.target || s.target || s.total || target);
    const have = s.accounts.filter((a) => a.provider === 'claude' && a.email).length;
    say('ciclo ' + n + ': pool ' + have + '/' + tgt);
    // --- roteador: esgotou uma conta? vai pra proxima; esgotou todas? cria mais e reativa ---
    try {
      const pool = new Pool();
      const avail = pool.available('claude').filter(a => a.email).length;
      const exh = pool.exhaustedAccounts('claude').length;
      say('  contas disponiveis=' + avail + ' esgotadas(em geladeira)=' + exh);
      if (avail === 0) {
        say('  todas esgotaram — roteador vai criar contas novas');
      }
      const r = await routerStep({ parallel: 1, target: tgt, caveman: true, headless, log: (m) => say('  ' + String(m).trim()) });
      say('  rodada: rotacionadas=' + r.rotated.length + ' esgotadas=' + r.exhausted + ' criadas=' + r.generated + ' disponiveis=' + r.available);
      if (r.available === 0) return;
      // ainda ha contas disponiveis: o roteador ja rotacionou/ativou — segue o ciclo normal (geracao se faltar)
    } catch (e) {
      say('  roteador falhou: ' + String((e && e.message) || e).slice(0, 140) + ' — seguindo o ciclo normal');
    }
    if (have < tgt) {
      const gen = makeGenLauncher({ root, headless, log: (m) => say('  ' + m) });
      try {
        // gera em segundo plano; com proxies cada bucket/IP usa o proprio browser headless
        await createAccounts(null, tgt, { log: (m) => say(String(m)), launchPage: gen.launch });
      } catch (e) {
        say('geracao falhou: ' + String((e && e.message) || e).slice(0, 160));
      } finally {
        await gen.closeAll().catch(() => {});
      }
      s = load();
      s.target = tgt;
      stateLog(s, 'daemon-gen', { target: tgt });
      save(s);
    } else {
      say('pool no alvo — nada a gerar');
    }
    // ativa contas com e-mail que ainda nao tem org (pula falhas recentes < 6h)
    const pool = new Pool();
    const now = Date.now();
    const pending = pool.byProvider('claude').filter((a) => {
      if (!a.email || a.org || a.active) return false;
      if (a.failedAt && now - Date.parse(a.failedAt) < 6 * 3600 * 1000) return false;
      return true;
    });
    if (!pending.length) {
      say('nenhuma conta pendente de ativacao');
    } else {
      say('ativando ' + pending.length + ' conta(s) pendente(s)...');
      for (const acc of pending) {
        if (stopping) break;
        try {
          const r = await runAccount(acc, { headless, keepOpenOnFail: false, captchaTimeoutMs: 120000 });
          if (r && r.ok) {
            if (r.name) pool.setName(acc.id, r.name);
            pool.markOk(acc.id);
            pool.markActive(acc.id, r.org || null);
            say('  ativa: ' + acc.email + (r.name ? ' · ' + r.name : '') + ' (org ' + String(r.org || '').slice(0, 8) + ')' + (r.caveman ? ' · caveman ' + (r.caveman.ok ? 'on' : 'off') : ''));
          }
          else { pool.markFailed(acc.id, { soft: true, reason: r && (r.error || r.reason) }); say('  falhou (transitorio): ' + acc.email + ' — ' + String(r && r.error || 'sem org').slice(0, 120)); }
        } catch (e) {
          pool.markFailed(acc.id, { soft: true, reason: String((e && e.message) || e) });
          say('  erro em ' + acc.email + ': ' + String((e && e.message) || e).slice(0, 120));
        }
      }
    }
  };

  let n = 0;
  try {
    while (!stopping && n < maxCycles) {
      n++;
      st.cycles = n;
      st.lastCycleAt = new Date().toISOString();
      st.target = target;
      st.nextCycleAt = null;
      writeSt();
      const t0 = Date.now();
      await cycle(n);
      const dur = ((Date.now() - t0) / 1000).toFixed(0);
      say('ciclo ' + n + ' terminou em ' + dur + 's');
      if (once || n >= maxCycles) break;
      const next = new Date(Date.now() + intervalMin * 60000);
      st.nextCycleAt = next.toISOString();
      writeSt();
      say('proximo ciclo as ' + next.toISOString().replace('T', ' ').slice(0, 19) + ' (' + intervalMin + ' min)');
      // dorme em fatias de 5s para responder a stop/sinal
      const until = Date.now() + intervalMin * 60000;
      while (!stopping && Date.now() < until) {
        if (fs.existsSync(p.stop)) { say('arquivo de parada detectado'); stopping = true; break; }
        await sleep(Math.min(5000, Math.max(0, until - Date.now())));
      }
    }
  } finally {
    try { fs.rmSync(p.stop, { force: true }); } catch {}
    try { const cur = parseInt(fs.readFileSync(p.pid, 'utf8'), 10); if (cur === process.pid) fs.rmSync(p.pid, { force: true }); } catch {}
    st.nextCycleAt = null; st.stoppedAt = new Date().toISOString();
    writeSt();
    say('daemon encerrado');
  }
  return daemonStatus(root);
}

export function tailLog(lines = 20, root = process.cwd()) {
  const p = daemonPaths(root);
  try {
    const arr = fs.readFileSync(p.log, 'utf8').split(/\r?\n/).filter(Boolean);
    return arr.slice(-Math.max(1, lines));
  } catch { return []; }
}
