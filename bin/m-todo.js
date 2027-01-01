#!/usr/bin/env node
// bin/m-todo.js — CLI do M-todo-ci (terminal app)
import { Pool } from '../src/core/pool.js';
import { load, save, log } from '../src/core/state.js';
import { providers } from '../src/core/router.js';
import { runPool, runAccount, waitForSharedClose, getSharedBrowser, setSharedBrowser } from '../src/workers/pool-worker.js';
import { start } from '../src/ui/server.js';
import { writeVault, readVault } from '../src/core/vault.js';
import { canSwitch, markSwitch, humanPause, checkRate } from '../src/core/stealth.js';
import { createAccounts, makeGenLauncher } from '../src/core/generator.js';
import { addProxies, clearProxies, proxyStatus, listProxies, detectAllProxyGeo, coolingBuckets, isRotating, setRotating } from '../src/core/proxies.js';
import { domainsStatus } from '../src/core/domains.js';
import { routerStep, startRouter } from '../src/core/router-pool.js';
import * as cloud from '../src/core/cloudstore.js';
import * as cloudAuth from '../src/core/cloudauth.js';
import * as lite from '../src/core/lite.js';
import * as autotune from '../src/core/autotune.js';
import * as rapid from '../src/core/rapid.js';
import * as packlock from '../src/core/packlock.js';
import * as farm from '../src/core/farm.js';
import * as apibridge from '../src/core/apibridge.js';
import * as antiban from '../src/core/antiban.js';
import { syncConversations, listConversations } from '../src/core/conversations.js';
import * as net from '../src/core/network.js';
import { fileURLToPath } from 'node:url';
import { launchPersistent, status as adStatus } from '../src/core/antidetect.js';
import { saveConfig as saveCaptchaConfig, clearConfig as clearCaptchaConfig, status as captchaStatus } from '../src/core/solver.js';
import { ensureCamoucat, status as camoucatFetchStatus } from '../src/core/camoucat-fetch.js';
import { setRate, paceStatus, paceConfig, maxRatePerMinute, gentleMode as paceGentle, setGentle } from '../src/core/pace.js';
import { listCookies, loadCookies, saveCookies, hasCookies } from '../src/core/cookies.js';
import { runDaemon, daemonStatus, installAutostart, uninstallAutostart, stopDaemon, tailLog as daemonTailLog } from '../src/core/daemon.js';
import fs from 'node:fs';
import path from 'node:path';
import { resilient, policy, circuitOpen } from '../src/core/resilience.js';

const argv = process.argv.slice(2); const cmd = argv[0];
const flag = (name) => { const i = argv.indexOf('--' + name); const v = i >= 0 ? argv[i + 1] : null; return (v && !String(v).startsWith('--')) ? v : null; };
const has = (name) => argv.includes('--' + name);

function usage() {
  console.log('m-todo <comando>');
  console.log('  wizard                                  assistente (contas, nome, cofre)');
  console.log('  init                                    cria estado');
  console.log('  add --provider claude --email X --magic URL');
  console.log('  add --provider codex --api-key KEY [--profile DIR]');
  console.log('  remove --id ID | status | providers');
  console.log('  rotate [--provider claude] [--parallel 1] [--force]');
  console.log('  login --id ID');
  console.log('  vault save --pass S | vault load --pass S   (salva pool + cookies das contas cifrados)');
  console.log('  cookies                                mostra quais contas tem cookie/sessao salva (entra sem e-mail)');
  console.log('  (no navegador do app a conta e trocada por cookie: aba nao fecha e conversas ficam salvas na conta)');
  console.log('  captcha [status|set --provider X --key Y|clear]  opcional/legado - o Claude nao exige mais captcha');
  console.log('  camoucat [status|fetch [--force] [--conns N]]  browser do Camoucat: pula se ja baixado, senao baixa rapido (paralelo+espelho)');
  console.log('  daemon [status|start [--target N] [--interval MIN] [--headless]|install [--autostart] [--task]|uninstall|stop|log|run]  modo continuo em segundo plano (so inicia agora; --autostart p/ iniciar com o Windows)');
  console.log('  doctor                                 diagnostico: rede, WARP, playwright, captcha, camoucat, pool');
  console.log('  serve [--port 4173]');
  console.log('  gen N [--rate H] [--headless]          gera N contas NOVAS (1-7000) numa onda nova — contas antigas NAO contam — janela VISIVEL em tempo real (--headless = segundo plano)');
  console.log('  auto [--parallel 1] [--gen N] [--rate H] [--headless] [--reuse]  cria N contas NOVAS (onda nova) e ativa so elas no navegador que troca de conta sem fechar abas [--exit p/ fechar ao terminar]');
  console.log('  rate [H]                               ritmo anti-ban: mostra ou define o teto de contas/hora (padrao 15, max 20 sem proxy)');
  console.log('  turbo [H]                              modo turbo multi-proxy (padrao 80/h): cada proxy/IP tem teto proprio (max 15/h por IP)');
  console.log('  api [start|run|stop|status|log] [--port 8787]  API local (OpenAI /v1/chat/completions + Anthropic /v1/messages) usando as contas do pool');
  console.log('  farm [start|run|stop|status|log|rate --batch N --window S]  FARM auto no terminal atual (sem PowerShell): 10 contas NOVAS a cada 30s, sem perguntar quantidade');
  console.log('  (farm usa so o terminal atual; --detach abre janela propria do node; criacao e ativacao rodam na aba de trabalho; chat intocado)');
  console.log('  loop [--parallel 1] [--target N] [--once] [--headless]  roteador por ONDA: esgotou a conta -> proxima; onda esgotou -> cria onda nova com N contas novas');
  console.log('  task "pergunta" [--provider claude]    manda a tarefa no claude.ai; se o limite acabar no meio, troca de conta e CONTINUA (contingencia)');
  console.log('  watch [--interval MS] [--max N]        MONITORA a aba em uso: se o limite acabar na tela, marca a conta, troca para a proxima e continua (sem fechar aba)');
  console.log('  lite [on|off|status]                   modo economia p/ notebook fraco (1 browser, sem humanize, menos CPU)');
  console.log('  autotune [--profile eco|lite|normal]   identifica o notebook (CPU/RAM/disco/GPU) e escolhe o perfil sozinho');
  console.log('  rapid [on|off]                         modo ULTRA RAPIDO: encurta esperas do fluxo (o teto anti-ban do pace continua)');
  console.log('  pack [seal|unseal|export|import] --pass S  cifra/restaura os segredos do app (contas+cookies+conversas) com sua senha');
  console.log('  conversas sync [--id ID] | conversas list   salva as conversas das contas localmente (.m-todo/conversations)');
  console.log('  cloud login [--client-id ID]           login com DISCORD (OAuth2 user, sem bot): abre o navegador e autoriza (scope identify)');
  console.log('  cloud login-status | cloud dir [--dir PASTA]   quem esta logado / pasta de nuvem do backup (OneDrive/Drive/Dropbox)');
  console.log('  cloud enc-push --pass SENHA | cloud enc-pull --pass SENHA   backup CIFRADO (AES-256-GCM) na pasta de nuvem (contas+cookies+conversas)');
  console.log('  cloud [setup|dm|invite|push|pull|status|sync]  modo bot: salva tudo num canal/DM do Discord');
  console.log('  conversas [sync|list] [--id ID]        salva as conversas das contas (inclusive antigas) em .m-todo/conversations');
  console.log('  max [N]                                poe o ritmo no maximo de contas por minuto (N/min, limitado ao teto por IP = N*15/h)');
  console.log('  domains [add|clear]                    dominios de e-mail: 4 do inboxzu (principal) + extras que voce adicionar');
  console.log('  proxies [status|add --file F|add linha...|geo|rotate on|off|clear]  pool de proxies por conta/IP — base do turbo 80/h');
  console.log('  (proxy rotativo "infinito": proxies add "http://user-session-{session}:pass@gateway:port" + proxies rotate on + max)');
  console.log('  (proxy queimado: IP que toma 403/recusa do Claude entra em geladeira 3h e sai da rotacao; 2x = 12h)');
  console.log('  --rate H                                atalho: aplica o teto de contas/hora neste comando (sem proxy nunca passa de 20/h; com N proxies vai ate N*15/h)');
  console.log('  --per-min N                             atalho: ritmo em contas/minuto (limitado ao teto por IP)');
  console.log('  --no-caveman                            nao instala o plugin Caveman nesta rodada (padrao: instala em toda conta)');
  console.log('  --json                                  saida em JSON');
}

function out(obj) { console.log(has('json') ? JSON.stringify(obj, null, 2) : obj); }

async function main() {
  // autotune silencioso na primeira execucao (identifica o notebook e escolhe o perfil)
  try {
    if (!fs.existsSync(path.join(process.cwd(), '.m-todo', 'autotune.json'))) {
      const r = autotune.autotune({ log: () => {} });
      console.log('  autotune: perfil ' + r.profile + ' (' + r.reason + ')');
    }
  } catch {}
  // --rate H aplica (e persiste) o teto anti-ban antes de qualquer comando
  if (flag('rate')) {
    const r = setRate(flag('rate'));
    console.log('ritmo anti-ban: ' + r.hourlyCap + '/hora' + (r.clamped ? ' (' + r.clamped + ')' : ''));
  }
  if (flag('per-min')) {
    const m = maxRatePerMinute(flag('per-min'));
    const r = setRate(m.hourlyCap, { requestedRaw: m.wanted });
    console.log('ritmo: ' + m.picked + '/min (' + (m.hourlyCap) + '/h, ' + m.perIpCap + '/h por IP)' + (m.clamped ? ' — ' + m.note : ''));
  }
  switch (cmd) {
    case 'rate': {
      const arg = argv[1] && !argv[1].startsWith('--') ? argv[1] : flag('rate');
      if (arg) out(setRate(arg)); else out({ ...paceStatus(), config: paceConfig(), gentle: paceGentle ? paceGentle() : null });
      break;
    }
    case 'antiban': {
      const sub = argv[1] || 'status';
      if (sub === 'on' || sub === 'off') { out({ ok: true, ...antiban.setAntiban({ enabled: sub === 'on' }), status: antiban.status() }); break; }
      if (sub === 'test') { out(antiban.dryRun()); break; }
      out(antiban.status());
      break;
    }
    case 'gentle': {
      // modo SEGURO anti-ban (padrao): liga/desliga o turbo (--fast)
      const sub = argv[1] || 'status';
      if (sub === 'on' || sub === 'off') out({ ok: true, ...setGentle(sub === 'on'), config: paceConfig() });
      else out({ gentle: paceGentle && paceGentle(), config: paceConfig(), dica: 'gentle on (padrao) = anti-ban maximo; off = turbo/rotativo' });
      break;
    }
    case 'fast': {
      out({ ok: true, ...setGentle(false), config: paceConfig() });
      break;
    }
    case 'max': {
      // ritmo maximo de contas por minuto respeitando o teto duro por IP (15/h por IP)
      const arg = argv[1] && !argv[1].startsWith('--') ? argv[1] : (flag('per-min') || null);
      const m = maxRatePerMinute(arg);
      const r = setRate(m.hourlyCap, { requestedRaw: m.wanted });
      out({ ...m, rate: r, dica: m.clamped ? 'pedido acima do teto: ' + m.note : 'rodando no maximo permitido (' + m.picked + '/min)' });
      break;
    }
    case 'cloud': {
      const sub = argv[1] || 'status';
      // ---- Login com Discord (OAuth2 user, sem bot) + backup cifrado em pasta de nuvem ----
      if (sub === 'login') {
        const r = await cloudAuth.loginDiscord({ clientId: flag('client-id') || flag('client'), port: parseInt(flag('port') || '53682', 10) || 53682, log: (m) => console.log(m) });
        out(r);
        break;
      }
      if (sub === 'login-status') { out(cloudAuth.authStatus()); break; }
      if (sub === 'dir') {
        if (flag('dir')) { out({ ok: true, backupDir: cloudAuth.setBackupDir(flag('dir')) }); break; }
        out({ backupDir: cloudAuth.defaultBackupDir() });
        break;
      }
      if (sub === 'enc-push') { out(cloudAuth.pushEncrypted({ passphrase: flag('pass'), dir: flag('dir') || null })); break; }
      if (sub === 'enc-pull') { out(cloudAuth.pullEncrypted({ passphrase: flag('pass'), dir: flag('dir') || null, apply: !has('no-apply') })); break; }
      if (sub === 'status') { out({ ...cloud.status(), auth: cloudAuth.authStatus() }); break; }
      if (sub === 'setup') {
        // configura o Discord e gera/copia o link de autorizacao JA no terminal (antes da automacao)
        const st = cloud.configure({ clientId: flag('client-id') || flag('client'), token: flag('token'), channelId: flag('channel') || flag('channel-id'), guildId: flag('guild'), userId: flag('user') || flag('user-id') });
        out({ ok: true, ...st });
        if (st.clientId) { try { const r = cloud.promptInviteLink(); out({ link: r.link, copied: r.copied }); } catch (e) { console.log('  (link nao gerado: ' + String(e.message || e) + ')'); } }
        console.log('  depois de autorizar o bot: m-todo cloud setup --token TOKEN_DO_BOT --channel ID_DO_CANAL OU --user SEU_ID (DM, sem servidor)');
        break;
      }
      if (sub === 'dm') {
        // guarda o backup no DM do usuario (bot -> voce), nao no servidor
        const r = await cloud.configureDm({ userId: flag('user') || flag('user-id') || undefined });
        const s = cloud.status();
        out({ ok: true, ...r, configured: s.configured, dm: s.dm });
        console.log('  backups vao para o DM do Discord (bot -> voce). use: m-todo cloud push / pull');
        break;
      }
      if (sub === 'invite') { try { const r = cloud.promptInviteLink({ clientId: flag('client-id') || undefined }); out({ link: r.link, copied: r.copied }); } catch (e) { throw new Error(String(e.message || e)); } break; }
      if (sub === 'push') { out(await cloud.pushCloud({ channelId: flag('channel') || undefined })); break; }
      if (sub === 'pull') { const r = await cloud.pullCloud({ channelId: flag('channel') || undefined, apply: !has('no-apply') }); const s = load(); s.target = s.target || 20; save(s); out(r); break; }
      if (sub === 'sync') { out(await cloud.syncCloud()); break; }
      console.log('cloud status|setup [--client-id X] [--token T] [--channel CH]|dm [--user SEU_ID]|invite|push|pull|sync');
      break;
    }
    case 'conversas': {
      const sub = argv[1] || 'list';
      const s = load();
      const accs = (s.accounts || []).filter(a => a.provider === 'claude' && a.email);
      if (sub === 'list') { out({ total: accs.length, contas: listConversations(accs) }); break; }
      if (sub === 'sync') {
        const id = flag('id');
        const targets = id ? accs.filter(a => a.id === id) : accs;
        const res = [];
        for (const a of targets) {
          // sincroniza pela sessao (cookie) da conta no navegador compartilhado
          try {
            const { runAccount } = await import('../src/workers/pool-worker.js');
            const r = await runAccount(a, { keepOpenOnFail: false, pace: false, caveman: false });
            res.push({ id: a.id, email: a.email, ok: !!(r && r.ok), conversations: r && r.conversations ? r.conversations : null });
          } catch (e) { res.push({ id: a.id, email: a.email, ok: false, error: String((e && e.message) || e).slice(0, 120) }); }
        }
        out(res);
        break;
      }
      console.log('conversas list | conversas sync [--id ID]');
      break;
    }
    case 'rapid': {
      const sub = argv[1] || 'status';
      if (sub === 'on' || sub === 'off') out({ ok: true, ...rapid.setRapid(sub === 'on'), ...rapid.rapidStatus() });
      else out(rapid.rapidStatus());
      break;
    }
    case 'pack': {
      const sub = argv[1] || 'export';
      const pass = flag('pass');
      if (!pass) throw new Error('use --pass SUA_SENHA');
      if (sub === 'export') out(packlock.packSecrets(pass, flag('out') || null));
      else if (sub === 'import') out(packlock.unpackSecrets(pass, flag('file') || null));
      else if (sub === 'seal') out(packlock.sealConfig(pass));
      else console.log('pack export|import|seal --pass S');
      break;
    }
    case 'autotune': {
      const force = flag('profile') || null;
      const r = autotune.autotune({ forceProfile: force, log: (m) => console.log(m) });
      out(r);
      break;
    }
    case 'lite': {
      const sub = argv[1] || 'status';
      if (sub === 'on' || sub === 'off') out({ ok: true, ...lite.setMode(sub), settings: lite.settings() });
      else out(lite.settings());
      break;
    }
    case 'watch': {
      const { watchInUse } = await import('../src/core/watcher.js');
      const r = await watchInUse({
        intervalMs: Math.max(800, parseInt(flag('interval') || '2500', 10) || 2500),
        maxSwitches: parseInt(flag('max') || '0', 10) || Infinity,
        log: (m) => console.log(m),
      });
      out(r);
      break;
    }
    case 'task': {
      // manda uma tarefa (pergunta) no claude.ai com contingencia: limite acabou? troca de conta e continua
      const prompt = argv.slice(1).filter(a => !a.startsWith('--')).join(' ').trim();
      if (!prompt) throw new Error('uso: m-todo task "sua pergunta"');
      const { runTaskWithFailover } = await import('../src/workers/pool-worker.js');
      const r = await runTaskWithFailover(async (page, acc, contPrompt) => {
        const { sendMessage, waitForResponse, CHAT_ERRORS } = await import('../src/core/chatflow.js');
        const toSend = contPrompt || prompt;
        const s = await sendMessage(page, toSend, { log: (m) => console.log('  ' + m) }).catch(e => {
          if (e && e.code === CHAT_ERRORS.LIMIT) return { limit: true };
          if (e && (e.code === CHAT_ERRORS.CLOUDFLARE || e.code === CHAT_ERRORS.NETWORK)) throw Object.assign(new Error(String(e.message || e)), { retryable: true });
          throw e;
        });
        if (s && s.limit) return { limit: true };
        const w = await waitForResponse(page, { timeoutMs: 240000, beforeTurnLen: s.beforeTurnLen, log: (m) => console.log('  ' + m) });
        if (w.limit) return { limit: true, reason: 'limite detectado na resposta' };
        if (w.cut) throw Object.assign(new Error('stream cortado (resposta interrompida)'), { retryable: true });
        if (w.empty) throw Object.assign(new Error('resposta vazia'), { retryable: true });
        return { ok: !!w.ok, done: !!w.done, continued: !!contPrompt, text: w.text, snippet: String(w.text || '').slice(-400) };
      }, { log: (m) => console.log('  ' + String(m).trim()), prompt }).catch(e => ({ ok: false, error: String((e && e.message) || e) }));
      out({ ok: r.ok, account: r.account ? { id: r.account.id, email: r.account.email } : null, continuation: !!r.continuation, result: r.result || null, error: r.error || null });
      break;
    }
    case 'api': {
      const sub = argv[1] || 'start';
      const port = parseInt(flag('port') || '8787', 10) || 8787;
      if (sub === 'run') { await apibridge.runApiBridge({ root: process.cwd(), port, log: (m) => console.log(m) }); break; }
      if (sub === 'stop') { out(apibridge.stopApiBridge()); break; }
      if (sub === 'status') { out(apibridge.apiStatus()); break; }
      if (sub === 'log') { try { console.log(fs.readFileSync(apibridge.apiPaths().log, 'utf8').split(/\r?\n/).filter(Boolean).slice(-(parseInt(flag('lines') || '30', 10) || 30)).join('\n')); } catch { console.log('sem log ainda'); } break; }
      const r = apibridge.startApiBridgeBg({ root: process.cwd(), port });
      out(r);
      console.log('API no ar: ' + r.url + '  (OpenAI /v1/chat/completions · Anthropic /v1/messages · /v1/models · /health)');
      console.log('  api_key: qualquer valor · model: claude-web · pare com: node bin\\m-todo.js api stop');
      break;
    }
    case 'farm': {
      const sub = argv[1] || 'start';
      // ritmo: 10 contas a cada 30s (configuravel com --batch N --window S)
      const rate = farm.farmRate(process.cwd());
      const batch = Math.max(1, Math.min(1000, parseInt(flag('batch') || String(rate.batch), 10) || rate.batch));
      const windowSec = Math.max(10, Math.min(3600, parseInt(flag('window') || String(rate.windowSec), 10) || rate.windowSec));
      // padrao: janela VISIVEL (criacao) + terminal visivel; --headless esconde o navegador
      const headless = has('headless');
      if (sub === 'run') { await farm.runFarm({ root: process.cwd(), batch, windowSec, headless, log: (m) => console.log(m) }); break; }
      if (sub === 'stop') { out(farm.stopFarm()); break; }
      if (sub === 'status') { out(farm.farmStatus()); break; }
      if (sub === 'log') { console.log(farm.tailFarmLog(parseInt(flag('lines') || '40', 10) || 40).join('\n')); break; }
      if (sub === 'rate') {
        if (flag('batch') || flag('window')) out({ ok: true, ...farm.setFarmRate({ batch: flag('batch') ? parseInt(flag('batch'), 10) : undefined, windowSec: flag('window') ? parseInt(flag('window'), 10) : undefined }) });
        else out(farm.farmRate(process.cwd()));
        break;
      }
      // start: roda NO TERMINAL ATUAL (logs ao vivo, nunca fecha, sem janela nova, sem PowerShell).
      // --detach abre uma janela de terminal propria do node (para atalho/instalador).
      const cur = farm.farmStatus();
      if (cur.running) { farm.stopFarm(); await new Promise(r => setTimeout(r, 1500)); }
      const r = await farm.startFarm({ root: process.cwd(), batch, windowSec, headless, detach: has('detach') });
      if (r && r.already) { out(r); break; }
      if (has('detach')) {
        out(r);
        console.log('farm iniciado em janela propria (node) · logs: ' + r.log);
        console.log('  pare com: node bin\\m-todo.js farm stop · status: node bin\\m-todo.js farm status');
      }
      break;
    }
    case 'loop': {
      // laco infinito: esgotou a conta -> proxima; esgotou todas -> cria mais -> repete
      const parallel = Number(flag('parallel') || 1);
      const target = flag('target') ? parseInt(flag('target'), 10) : null;
      const once = has('once');
      const interval = Number(flag('interval') || '0') * 1000;
      const log = (m) => console.log(m);
      if (once) {
        const r = await routerStep({ parallel, target, caveman: !has('no-caveman'), headless: has('headless'), log });
        out(r);
        break;
      }
      const r = startRouter({ parallel, target, caveman: !has('no-caveman'), headless: has('headless'), intervalMs: interval, log });
      console.log('loop de rotacao ativo: conta esgotada -> troca; todas esgotadas -> cria mais (Ctrl+C para parar)');
      process.on('SIGINT', () => { r.stop(); console.log('\nparando o loop…'); });
      await r.done;
      break;
    }
    case 'domains': {
      const st = domainsStatus();
      if (argv[1] === 'add') {
        const add = argv.slice(2).filter(a => a && !a.startsWith('--'));
        const f = path.join(process.cwd(), '.m-todo', 'extra-domains.txt');
        fs.mkdirSync(path.dirname(f), { recursive: true });
        const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        fs.writeFileSync(f, (old.trim() ? old.trimEnd() + '\n' : '') + add.join('\n') + (add.length ? '\n' : ''));
        out({ ok: true, ...domainsStatus() });
      } else if (argv[1] === 'clear') {
        try { fs.rmSync(path.join(process.cwd(), '.m-todo', 'extra-domains.txt'), { force: true }); } catch {}
        out({ ok: true, ...domainsStatus() });
      } else out({ ...st, dica: 'inboxzu e o principal; para diversificar adicione dominios seus: node bin/m-todo.js domains add meu-dominio.com' });
      break;
    }
    case 'turbo': {
      const arg = argv[1] && !argv[1].startsWith('--') ? argv[1] : '80';
      const r = setRate(arg);
      const need = r.perIpCap ? Math.ceil(r.hourlyCap / 15) : 0;
      out({ ...r, turbo: r.hourlyCap >= 60, proxies_necessarios_para_este_rate: need, dica: r.clamped ? 'adicione proxies: node bin/m-todo.js proxies add --file proxies.txt (1 por linha) e rode turbo de novo' : 'turbo ativo: geracao/login distribuem por IP (bucket) com jitter; cada IP respeita ' + r.perIpCap + '/h' });
      break;
    }
    case 'proxies': {
      const sub = argv[1] || 'status';
      if (sub === 'geo') { out({ ok: true, ...(await detectAllProxyGeo({ log: (m) => console.log(m) })), status: proxyStatus() }); break; }
      if (sub === 'status') {
        const st = proxyStatus();
        const div = st.diversity || {};
        const aviso = div.providers && div.providers < Math.min(st.total, 3)
          ? ' ⚠ poucos provedores distintos (' + div.providers + '/' + st.total + ') — o Cloudflare pode agrupar por ASN; use proxies de ASN/fornecedor diferentes'
          : '';
        out({ ...st, cooling: [...coolingBuckets()], turboMaxPerHour: listProxies().length * 15, aviso: aviso || null, pace: paceConfig() });
        break;
      }
      if (sub === 'rotate') {
        const arg = argv[2] || 'status';
        if (arg === 'on' || arg === 'off') {
          const r = setRotating(arg === 'on');
          out({ ok: true, ...r, maxAllowed: paceConfig().maxAllowed, dica: r.rotating ? 'gateway rotativo ligado: cada conexao = IP novo (use proxy com {session} no usuario p/ IP estavel por conta)' : 'modo rotativo desligado' });
          break;
        }
        out({ rotating: isRotating(), proxies: listProxies().length, pace: paceConfig() });
        break;
      }
      if (sub === 'clear') { out({ ok: true, ...clearProxies() }); break; }
      if (sub === 'add') {
        const file = flag('file');
        let lines = [];
        if (file) {
          const txt = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
          lines = txt.split(/\r?\n/);
        } else {
          lines = argv.slice(2).filter(a => !a.startsWith('--') && a !== file);
          if (flag('file')) lines = lines.filter(a => a !== flag('file'));
        }
        // remove args que sao valor de --file
        const fv = flag('file'); if (fv) lines = lines.filter(a => a !== fv);
        const r = addProxies(lines);
        out({ ok: true, ...r, turboMaxPerHour: r.total * 15, exemplo: 'agora: node bin/m-todo.js turbo 80' });
        break;
      }
      console.log('proxies status | proxies add --file proxies.txt | proxies add http://user:pass@host:port ... | proxies geo | proxies clear');
      break;
    }
    case 'wizard': {
      const { spawnSync } = await import('node:child_process');
      spawnSync(process.execPath, [fileURLToPath(new URL('./m-todo-wizard.js', import.meta.url))], { stdio: 'inherit' });
      break;
    }
    case 'init': { save(load()); out({ ok: true, path: process.cwd() + '/.m-todo/state.json' }); break; }
    case 'add': {
      const provider = flag('provider'); if (!provider) throw new Error('--provider obrigatorio');
      const acc = new Pool().add({ provider, email: flag('email'), magicLink: flag('magic'), apiKey: flag('api-key'), profile: flag('profile'), name: flag('name') });
      out(acc); break;
    }
    case 'remove': { new Pool().remove(flag('id')); out({ removed: true }); break; }
    case 'providers': { out(providers().join('\n')); break; }
    case 'status': {
      const s = load();
      const accs = s.accounts || [];
      const now = Date.now();
      const claudeAccs = accs.filter(a => a.provider === 'claude' && a.email);
      out({
        accounts: accs, cursor: s.cursor || 0, conversation: s.conversation || null,
        events: (s.events || []).slice(-10), owner: s.owner || null, target: s.target || null,
        wave: s.wave || null,
        onda: s.wave ? { id: s.wave.id, alvo: s.wave.target, criadas: accs.filter(a => a.provider === 'claude' && a.email && a.waveId === s.wave.id).length } : null,
        resumo: {
          total: claudeAccs.length,
          ativas: claudeAccs.filter(a => a.active).length,
          esgotadas: claudeAccs.filter(a => a.exhausted && (!a.exhaustedUntil || Date.parse(a.exhaustedUntil) > now)).length,
          em_geladeira: claudeAccs.filter(a => a.coolUntil && Date.parse(a.coolUntil) > now).length,
          disponiveis: claudeAccs.filter(a => (!a.exhausted || (a.exhaustedUntil && Date.parse(a.exhaustedUntil) <= now)) && !(a.coolUntil && Date.parse(a.coolUntil) > now)).length,
        },
        pace: paceStatus(),
      });
      break;
    }
    case 'login': {
      const pool = new Pool();
      const acc = pool.get(flag('id')); if (!acc) throw new Error('conta nao encontrada');
      const r = await runAccount(acc, { keepOpen: true, pace: !has('no-pace') });
      // atualiza o pool (org/ativo/nome) para a conta ficar registrada como ativada
      if (r && r.ok) { if (r.name) pool.setName(acc.id, r.name); pool.markOk(acc.id); pool.markActive(acc.id, r.org || null); }
      out(r);
      if (!has('exit')) {
        console.log('janela aberta: feche a janela ou Ctrl+C para sair');
        await waitForSharedClose();
      }
      break;
    }
    case 'rotate': {
      const force = has('force');
      if (!force) {
        const sw = canSwitch();
        if (!sw.ok) { out({ paused: true, waitMs: sw.waitMs, reason: 'min gap entre trocas (use --force para ignorar)' }); break; }
        const rate = checkRate();
        if (!rate.ok) { out({ paused: true, reason: 'teto de rotacoes por hora (use --force para ignorar)' }); break; }
        await humanPause();
      }
      // --force ignora o intervalo entre TROCAS, mas nunca o teto anti-ban de contas/hora (paceWait)
      const r = await runPool(flag('provider') || 'claude', Number(flag('parallel') || 1), { keepOpenOnFail: false, caveman: !has('no-caveman') });
      if (!force) markSwitch();
      const s = load(); log(s, 'rotate', r); save(s); out(r);
      if (!has('exit')) {
        console.log('navegador das contas aberto: troque de conta nele sem fechar abas (feche a janela ou Ctrl+C para sair)');
        await waitForSharedClose();
      }
      break;
    }
    case 'vault': {
      const sub = argv[1]; const pass = flag('pass');
      if (!pass) throw new Error('--pass obrigatorio');
      if (sub === 'save') {
        const s = load();
        // leva os cookies de cada conta junto no cofre cifrado
        const accounts = (s.accounts || []).map(a => { const jar = loadCookies(a.id); return jar ? { ...a, cookies: jar } : a; });
        const p = writeVault({ owner: s.owner, accounts }, pass);
        out({ ok: true, path: p, accounts: accounts.length, com_cookie: accounts.filter(a => a.cookies && a.cookies.cookies && a.cookies.cookies.length).length });
      }
      else if (sub === 'load') {
        const v = readVault(pass);
        if (v && Array.isArray(v.accounts)) {
          // restaura cookies do cofre que estiverem faltando no disco
          let restored = 0;
          for (const a of v.accounts) {
            if (a && a.id && a.cookies && Array.isArray(a.cookies.cookies) && a.cookies.cookies.length && !hasCookies(a.id)) {
              if (saveCookies(a.id, a.cookies.cookies, { email: a.email, org: a.org }).ok) restored++;
            }
          }
          if (restored) out({ cookies_restaurados: restored });
        }
        out({ ok: !!v, vault: v ? { owner: v.owner, accounts: (v.accounts || []).length, com_cookie: (v.accounts || []).filter(a => a && a.cookies && a.cookies.cookies && a.cookies.cookies.length).length } : null });
      }
      else console.log('vault save|load --pass S');
      break;
    }
    case 'cookies': {
      const s = load();
      const accs = (s.accounts || []).filter(a => a.provider === 'claude' && a.email);
      out({ total: accs.length, com_cookie: accs.filter(a => hasCookies(a.id)).length, contas: listCookies(accs) });
      break;
    }
    case 'warp': {
      const sub = argv[1] || 'status';
      if (sub === 'status') { out(net.summary()); break; }
      if (sub === 'install') { out(net.installMsi(flag('msi') || 'Cloudflare_WARP_2026.8.2115.0.msi')); break; }
      if (net.actions[sub]) { out(net.actions[sub]()); break; }
      console.log('warp status|install|connect|disconnect|modeWarp|modeProxy'); break;
    }
    case 'resilience': { out({ circuitOpen: circuitOpen(), policy }); break; }
    case 'gen': {
      const rawN = argv[1] && !argv[1].startsWith('--') ? argv[1] : (flag('count') || 1);
      const n = Math.max(1, Math.min(7000, parseInt(rawN, 10) || 1));
      // UM navegador visivel: reaproveita o do app se existir; a janela NAO fecha ao terminar (a nao ser --exit)
      let cur = getSharedBrowser();
      if (!cur || !cur.context || cur.context.pages().length === 0) {
        cur = await launchPersistent(path.join(process.cwd(), '.m-todo', 'profiles', 'app-auto'), { headless: has('headless'), log: (m) => console.log('  ' + m) });
        setSharedBrowser(cur);
      }
      const gctx = cur.context;
      const gpage = gctx.pages()[0] || await gctx.newPage();
      try {
        // 5 abas: cada aba cria 1 conta por vez. So abre 5 abas com gateway rotativo configurado;
        // sem gateway fica 1 aba (modo seguro anti-ban). --tabs N ajusta manualmente.
        const rotGateway = isRotating() && listProxies().length > 0;
        const tabsDefault = rotGateway ? 5 : 1;
        const tabs = Math.max(1, Math.min(5, parseInt(flag('tabs') || String(tabsDefault), 10) || tabsDefault));
        // onda nova: cria exatamente N contas NOVAS; contas antigas do pool nao entram na conta
        const res = await createAccounts(null, n, { log: (m) => console.log(m), pace: !has('no-pace'), launchPage: async () => ({ page: gpage, ctx: gctx, bucket: 0 }), newWave: true, tabs });
        // fecha as abas extras abertas pela automacao (mantem a aba principal do chat)
        try { for (const p of gctx.pages().slice(1)) await p.close().catch(() => {}); } catch {}
        out(res);
      } catch (e) {
        console.error('gen falhou: ' + String(e.message || e));
      }
      if (!has('exit')) {
        console.log('janela aberta: feche a janela ou Ctrl+C para sair (use --exit p/ fechar sozinha)');
        await new Promise((res) => { try { gctx.once('close', res); } catch { res(); } setTimeout(res, 24 * 3600 * 1000).unref?.(); });
      } else {
        try { await gctx.close(); } catch {}
        setSharedBrowser(null);
      }
      break;
    }
    case 'auto': {
      const { spawnSync } = await import('node:child_process');
      let s = load();
      if (!s.accounts || !s.accounts.length) {
        out({ step: 'wizard', reason: 'sem cofre/pool' });
        const wz = spawnSync(process.execPath, [fileURLToPath(new URL('./m-todo-wizard.js', import.meta.url))], { stdio: 'inherit' });
        if (wz.error) { console.error('wizard: ' + String(wz.error.message || wz.error)); console.error('  rode: node bin\\m-todo.js wizard'); return; }
        if (wz.status !== 0) { console.error('wizard nao concluiu (codigo ' + wz.status + ') — nada foi gerado'); console.error('  rode de novo: node bin\\m-todo.js auto'); return; }
        s = load();
      }
      // ONDA NOVA: cria exatamente N contas NOVAS (contas antigas nao contam) e ativa so essa onda.
      // --reuse: comportamento antigo (conta as antigas e so gera o que falta).
      const genArg = flag('gen');
      const want = Math.max(1, Math.min(7000, parseInt(genArg || s.target || s.total || '20', 10) || 20));
      const reuse = has('reuse');
      const have = (s.accounts || []).filter(a => a.provider === 'claude' && a.email).length;
      let waveId = null;
      // UM navegador so para TUDO (geracao + ativacao): nunca abre/fecha janela do nada
      let app = getSharedBrowser();
      if (!app || !app.context || app.context.pages().length === 0) {
        app = await launchPersistent(path.join(process.cwd(), '.m-todo', 'profiles', 'app-auto'), { headless: has('headless'), log: (m) => console.log('  ' + m) });
        setSharedBrowser(app);
      }
      const appCtx = app.context;
      // ABA DE TRABALHO separada: a aba que o usuario esta vendo (pages()[0]) NAO e' navegada nem fechada
      const userPage = appCtx.pages()[0];
      const appPage = await appCtx.newPage();
      const appLaunch = async () => ({ page: appPage, ctx: appCtx, bucket: 0 });
      if (reuse) {
        if (have < want) {
          out({ step: 'gen', target: want, have, faltam: want - have, reason: '(--reuse) enchendo o pool ate o alvo escolhido' });
          s.target = want; save(s);
          try {
            await createAccounts(null, want, { log: (m) => console.log(m), pace: !has('no-pace'), launchPage: appLaunch });
          } catch (e) {
            console.error('auto: geracao falhou: ' + String((e && e.message) || e));
          }
          s = load(); s.target = want; save(s);
        } else {
          out({ step: 'gen', target: want, have, reason: '(--reuse) pool ja esta no alvo — pulando geracao' });
        }
      } else {
        out({ step: 'gen', target: want, reason: 'criando ' + want + ' conta(s) NOVA(S) numa onda nova — contas antigas nao contam' });
        s.target = want; save(s);
        try {
          // geracao na MESMA janela do app (visivel em tempo real; --headless = sem janela)
          await createAccounts(null, want, { log: (m) => console.log(m), pace: !has('no-pace'), launchPage: appLaunch, newWave: true });
        } catch (e) {
          console.error('auto: geracao falhou: ' + String((e && e.message) || e));
        }
        s = load(); s.target = want; save(s);
        waveId = (s.wave && s.wave.id) || null;
      }
      let r = [];
      try {
        // mesma janela unica: troca de conta por cookie dentro dela, sem fechar aba
        // modo lite: paralelo forcado para 1 (menos CPU/RAM) e pacing intacto
        const par = lite.isLite() ? 1 : Number(flag('parallel') || 1);
        r = await runPool('claude', par, { keepOpenOnFail: true, caveman: !has('no-caveman'), ...(waveId ? { waveId } : {}), sharedCtx: appCtx, sharedPage: appPage });
      } catch (e) {
        console.error('auto: rotacao falhou: ' + String((e && e.message) || e));
      }
      // recarrega o estado do disco (runPool gravou org/cookies/nome) antes de registrar o evento
      s = load(); log(s, 'rotate', r); save(s); out(r);
      if (!has('exit')) {
        console.log('navegador das contas aberto: a troca de conta acontece nele sem fechar abas (feche a janela ou Ctrl+C para sair)');
        await waitForSharedClose();
      } else {
        try { await appCtx.close(); } catch {}
        setSharedBrowser(null);
      }
      break;
    }
    case 'doctor': {
      const checks = { at: new Date().toISOString() };
      // 1) rede/HTTP direto (sem browser)
      try {
        const r = await fetch('https://claude.ai/login', { redirect: 'manual' });
        const txt = await r.text();
        checks.claude_http = { status: r.status, challenge: r.headers.get('cf-mitigated') === 'challenge', cloudflare: /Just a moment|challenge|cf-chl/i.test(txt), bytes: txt.length };
      } catch (e) { checks.claude_http = { ok: false, error: String(e.message || e).slice(0, 140) }; }
      // 2) WARP
      checks.warp = net.summary();
      // 3) playwright + navegador
      try { await import('playwright'); checks.playwright = 'ok'; } catch { checks.playwright = 'ausente (npm i playwright + npx playwright install chromium)'; }
      checks.antidetect = await adStatus().catch(() => 'erro');
      checks.captcha = captchaStatus();
      // 4) perfis
      const prof = path.resolve(process.cwd(), '.m-todo', 'profiles');
      checks.profiles = fs.existsSync(prof) ? fs.readdirSync(prof).slice(0, 10) : 'nenhum (sera criado no primeiro uso)';
      // 5) estado
      const s = load();
      checks.pool = { total: (s.accounts || []).length, com_email: (s.accounts || []).filter(a => a.email).length };
      checks.pace = paceStatus();
      checks.proxies = proxyStatus();
      // 6) veredito
      const http = checks.claude_http || {};
      if (http.challenge) checks.veredito = 'Cloudflare challenge ativo (normal em fetch HTTP; NAO e bloqueio de IP) — rode com o browser (Camoucat). Se o browser mostrar ERR_BLOCKED_BY_RESPONSE, e deteccao de automacao: use Camoucat (ANTIDETECT=camoucat) e apague .m-todo/profiles';
      else if (http.status >= 400) checks.veredito = 'HTTP ' + http.status + ' em claude.ai — verifique rede/proxy';
      else if (!http.status) checks.veredito = 'sem conexao com claude.ai — verifique internet/DNS/WARP';
      else checks.veredito = 'claude.ai acessivel (HTTP ' + http.status + ') — se o browser mostrar ERR_BLOCKED_BY_RESPONSE, apague .m-todo/profiles e tente de novo';
      out(checks);
      break;
    }
    case 'daemon': {
      const sub = argv[1] || 'status';
      const target = flag('target') ? parseInt(flag('target'), 10) : undefined;
      const intervalMin = Number(flag('interval') || 0) || undefined;
      const headless = has('headless');
      if (sub === 'run') {
        // foreground (mostra logs no terminal)
        await runDaemon({ target, intervalMin, headless, once: has('once'), cycles: flag('cycles') });
        break;
      }
      if (sub === 'stop') { out(stopDaemon()); break; }
      if (sub === 'status') { out(daemonStatus()); break; }
      if (sub === 'install' || sub === 'start') {
        // start/install: sobe o daemon em segundo plano (destacado) e devolve na hora
        out(installAutostart({ target, intervalMin, headless, task: has('task'), autostart: has('autostart'), startNow: !has('no-start') }));
        break;
      }
      if (sub === 'uninstall') { out({ ...uninstallAutostart(), note: 'autostart removido (o daemon em execucao continua ate daemon stop)' }); break; }
      if (sub === 'log') { console.log(daemonTailLog(parseInt(flag('lines') || '30', 10) || 30).join('\n')); break; }
      console.log('daemon status|start [--target N] [--interval MIN] [--headless]|install [--autostart] [--task]|uninstall|stop|log|run [--once]');
      break;
    }
    case 'camoucat': {
      const sub = argv[1] || 'status';
      if (sub === 'status') { out(camoucatFetchStatus()); break; }
      if (sub === 'fetch') {
        const conns = Math.max(1, Math.min(32, parseInt(flag('conns') || '16', 10) || 16));
        const r = await ensureCamoucat({ force: has('force'), conns, log: (m) => console.log(m), classic: true });
        out(r);
        break;
      }
      console.log('camoucat status | camoucat fetch [--force] [--conns 16]');
      break;
    }
    case 'captcha': {
      const sub = argv[1] || 'status';
      if (sub === 'status') { out(captchaStatus()); break; }
      if (sub === 'set') {
        const provider = (flag('provider') || '').toLowerCase();
        const apiKey = flag('key') || '';
        if (!provider || !apiKey) throw new Error('use: m-todo captcha set --provider capsolver --key SUA_CHAVE');
        out({ ok: true, path: saveCaptchaConfig({ provider, apiKey }), provider, automatico: true });
        break;
      }
      if (sub === 'clear') { out({ ok: true, cleared: clearCaptchaConfig() }); break; }
      console.log('captcha status|set --provider capsolver|2captcha|anticaptcha --key SUA_CHAVE|clear');
      break;
    }
    case 'serve': { start(Number(flag('port') || 4173)); break; }
    default: usage();
  }
}
process.on('uncaughtException', (e) => {
  console.error('');
  console.error('ERRO inesperado: ' + String((e && e.stack) || e));
  console.error('nada foi perdido — o estado fica em .m-todo/state.json');
  process.exitCode = 1;
});
process.on('unhandledRejection', (e) => {
  console.error('');
  console.error('ERRO inesperado: ' + String((e && e.stack) || e));
  process.exitCode = 1;
});
main().catch(e => {
  console.error('');
  console.error('ERRO: ' + String((e && e.message) || e));
  if (e && e.stack && has('debug')) console.error(e.stack);
  process.exitCode = 1;
});
