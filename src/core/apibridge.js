// src/core/apibridge.js — API local (OpenAI/Anthropic) usando as contas do pool M-todo no claude.ai web.
// - Le as contas do pool (state.json) + cookies (.m-todo/cookies) e abre UM Camoucat headless (perfil app-api)
// - Rotaciona contas sozinho: limite/429 -> marca esgotada (geladeira) e tenta a proxima; cookie invalido -> marca bad
// - Endpoints: POST /v1/chat/completions (OpenAI), POST /v1/messages (Anthropic), GET /v1/models, GET /health, GET /ask?q=
// - CLI: m-todo api [start|run|stop|status|log] [--port 8787]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool } from './pool.js';
import { loadCookies, saveCookiesFromContext } from './cookies.js';
import { launchPersistent } from './antidetect.js';
import { newestMessage } from './inbox.js';
import * as claudeConn from '../connectors/claude.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const MODELS = ['claude-web', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-sonnet-4-5', 'claude-sonnet-4', 'claude-3-5-sonnet'];
// Modelos do claude.ai web:
//  - Sonnet 5.6 e o padrao do plano FREE (id claude-sonnet-5-6)
//  - Opus 5.6 so funciona em conta Pro/Max/Ultra (o servidor devolve 403 model_not_available em conta free)
// Este bridge TENTA o modelo pedido; se o servidor recusar por plano (model_not_available), cai pro padrao (Sonnet 5.6).
const ALLOWED_WEB_MODELS = { 'claude-sonnet-5-6': 'claude-sonnet-5-6', 'sonnet 5': 'claude-sonnet-5-6', 'claude-opus-5-6': 'claude-opus-5-6', 'opus 5': 'claude-opus-5-6', 'claude-web': null };
function pickWebModel(requested) {
  const m = String(requested || '').toLowerCase();
  if (m.includes('fable')) return { model: null, fallback: 'claude-sonnet-5-6', note: 'Fable e plano Max/Ultra — usando Sonnet 5.6' };
  for (const k of Object.keys(ALLOWED_WEB_MODELS)) if (m.includes(k)) return { model: ALLOWED_WEB_MODELS[k], fallback: null };
  return { model: null, fallback: null };
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization, x-api-key, anthropic-version', 'access-control-allow-methods': 'GET, POST, OPTIONS' };

export function apiPaths(root = process.cwd()) {
  const dir = path.join(root, '.m-todo');
  return { dir, pid: path.join(dir, 'api.pid'), log: path.join(dir, 'api.log'), status: path.join(dir, 'api.json') };
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
export function apiStatus(root = process.cwd()) {
  const p = apiPaths(root);
  let st = {}; try { st = JSON.parse(fs.readFileSync(p.status, 'utf8')); } catch {}
  const fpid = fs.existsSync(p.pid) ? parseInt(fs.readFileSync(p.pid, 'utf8'), 10) : null;
  const pid = st.pid || fpid || null;
  return { running: !!(pid && alive(pid)), pid: pid && alive(pid) ? pid : null, port: st.port || 8787, url: 'http://127.0.0.1:' + (st.port || 8787), startedAt: st.startedAt || null, requests: st.requests || 0, log: p.log };
}
export function stopApiBridge(root = process.cwd()) {
  const p = apiPaths(root); const st = apiStatus(root);
  let killed = false;
  if (st.pid) { try { process.kill(st.pid); killed = true; } catch {} }
  return { ok: true, stopped: killed, pid: killed ? st.pid : null };
}
export function startApiBridgeBg({ root = process.cwd(), port = 8787 } = {}) {
  const cur = apiStatus(root);
  if (cur.running) return { ok: true, already: true, ...cur };
  const r = root && fs.existsSync(path.join(root, 'bin', 'm-todo.js')) ? root : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const script = path.join(r, 'bin', 'm-todo.js');
  const p = apiPaths(r);
  fs.mkdirSync(p.dir, { recursive: true });
  const out = fs.openSync(p.log, 'a');
  const child = spawn(process.execPath, [script, 'api', 'run', '--port', String(port)], { cwd: r, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
  try { fs.writeFileSync(p.pid, String(child.pid)); fs.writeFileSync(p.status, JSON.stringify({ pid: child.pid, port, startedAt: new Date().toISOString(), requests: 0 }, null, 2)); } catch {}
  return { ok: true, started: true, pid: child.pid || null, port, url: 'http://127.0.0.1:' + port, log: p.log };
}

const toPwCookies = (list) => (list || []).filter(c => c && c.name && c.domain).map(c => ({ name: c.name, value: c.value, domain: c.domain, path: c.path || '/', expires: typeof c.expires === 'number' ? c.expires : -1, httpOnly: !!c.httpOnly, secure: c.secure !== false, ...(c.sameSite ? { sameSite: c.sameSite } : {}) }));

/**
 * Sobe o servidor da API (foreground). Retorna { server, port, close }.
 */
export async function runApiBridge({ root = process.cwd(), port = 8787, host = '127.0.0.1', log = (m) => console.log(m) } = {}) {
  process.chdir(root);
  const p = apiPaths(root);
  fs.mkdirSync(p.dir, { recursive: true });
  const say = (m) => { const line = '[' + new Date().toISOString().slice(11, 19) + '] ' + m; log(line); try { fs.appendFileSync(p.log, line + '\n'); } catch {} };
  if (fs.existsSync(p.pid)) { const old = parseInt(fs.readFileSync(p.pid, 'utf8'), 10); if (old && old !== process.pid && alive(old)) throw new Error('api ja esta rodando (pid ' + old + ')'); }
  fs.writeFileSync(p.pid, String(process.pid));
  const st = { pid: process.pid, port, startedAt: new Date().toISOString(), requests: 0 };
  const writeSt = () => { try { fs.writeFileSync(p.status, JSON.stringify(st, null, 2)); } catch {} };
  writeSt();

  // carrega contas do pool com cookies
  const accounts = [];
  const pool = new Pool();
  for (const a of pool.byProvider('claude')) {
    if (!a.email) continue;
    const jar = loadCookies(a.id);
    if (!jar || !Array.isArray(jar.cookies) || !jar.cookies.length) continue;
    accounts.push({ id: a.id, email: a.email, org: a.org || jar.org || null, cookies: jar.cookies, used: 0, bad: false, coolingUntil: 0 });
  }
  if (!accounts.length) { say('nenhuma conta com cookie no pool — rode gen/login antes'); }

  const launched = await launchPersistent(path.join(root, '.m-todo', 'profiles', 'app-api'), { headless: true, log: () => {} });
  const ctx = launched.context;
  const page = ctx.pages()[0] || await ctx.newPage();
  say('navegador pronto (camoucat) · contas com cookie: ' + accounts.length);

  async function switchTo(acc) {
    await ctx.clearCookies().catch(() => {});
    await ctx.addCookies(toPwCookies(acc.cookies)).catch(() => {});
    await page.goto('https://claude.ai/new', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(1600);
    for (let i = 0; i < 5; i++) {
      try {
        const r = await page.evaluate(async () => { try { const r = await fetch('/api/organizations', { credentials: 'include' }); const t = await r.text(); return { s: r.status, t: t.slice(0, 300) }; } catch (e) { return { s: 0, t: String(e) }; } });
        if (r && r.s === 200) { try { acc.org = JSON.parse(r.t)[0].uuid || acc.org; } catch {} return true; }
        if (r && (r.s === 401 || r.s === 403)) return false;
      } catch {}
      await sleep(1200);
    }
    return false;
  }
  function pick(exclude) {
    const now = Date.now();
    const list = accounts.filter(a => !a.bad && !exclude.has(a.id) && a.coolingUntil <= now);
    list.sort((a, b) => a.used - b.used);
    return list[0] || null;
  }
  // renova cookie invalido refazendo login por e-mail (magic link) na mesma sessao do Camoucat
  async function renewAccount(acc) {
    if (acc.renewing) return false;
    acc.renewing = true;
    let lp = null;
    try {
      say('renovando sessao de ' + acc.email + ' por e-mail...');
      lp = await ctx.newPage();
      const r = await claudeConn.login(lp, { email: acc.email }, {
        latestMagicLink: async (e) => { const m = await newestMessage(e); return m ? { id: m.id, link: m.link, code: m.code } : null; },
        caveman: false, onStep: () => {},
      });
      if (r && r.ok) {
        const saved = await saveCookiesFromContext(acc.id, ctx, { email: acc.email, org: r.org || acc.org }).catch(() => null);
        const jar = loadCookies(acc.id);
        if (jar && jar.cookies && jar.cookies.length) acc.cookies = jar.cookies;
        acc.org = r.org || acc.org; acc.bad = false;
        say('sessao renovada: ' + acc.email);
        return true;
      }
      say('nao consegui renovar ' + acc.email + ': ' + String((r && r.error) || 'login falhou').slice(0, 100));
      return false;
    } catch (e) { say('erro ao renovar ' + acc.email + ': ' + String((e && e.message) || e).slice(0, 100)); return false; }
    finally { acc.renewing = false; try { if (lp && !lp.isClosed()) await lp.close(); } catch {} }
  }

  async function completeOn(acc, prompt, webModel = null) {
    acc.used++;
    const ok = await switchTo(acc);
    if (!ok) return { invalid: true, status: 403, error: 'sessao invalida' };
    const res = await page.evaluate(async ({ org, prompt, webModel }) => {
      try {
        const uuid = crypto.randomUUID();
        const cr = await fetch(`/api/organizations/${org}/chat_conversations`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uuid, name: '', name_is_placeholder: true, include_conversation_preferences: true, enabled_imagine: true }) });
        if (!cr.ok) return { status: cr.status, error: 'create conv ' + cr.status };
        const body = { prompt, timezone: 'America/Sao_Paulo', attachments: [], files: [] };
        if (webModel) body.model = webModel;
        const r = await fetch(`/api/organizations/${org}/chat_conversations/${uuid}/completion`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) });
        if (!r.ok) { const t = await r.text(); return { status: r.status, error: t.slice(0, 180), limit: r.status === 429, modelUnavailable: /model_not_available/i.test(t) }; }
        const rd = r.body.getReader(); const dec = new TextDecoder();
        let buf = '', text = '', done = false, limitHit = false; const t0 = Date.now();
        const handle = (line) => {
          if (!line.startsWith('data:')) return;
          const js = line.slice(5).trim(); if (!js || js === '[DONE]') return;
          let j; try { j = JSON.parse(js); } catch { return; }
          const type = j.type || j.event || '';
          if (type === 'content_block_delta' && j.delta && typeof j.delta.text === 'string') text += j.delta.text;
          else if (type === 'content_block_start' && j.content_block && typeof j.content_block.text === 'string') text += j.content_block.text;
          else if (j.type === 'completion' && typeof j.completion === 'string' && j.completion) text += j.completion;
          if (j.messageLimit && j.messageLimit.type && j.messageLimit.type !== 'within_limit') { limitHit = true; done = true; }
          if (j.type === 'completion' && j.stop_reason && !j.completion) done = true;
          if (type === 'message_stop' || j.stop_reason === 'end_turn') done = true;
          if (j.error && (j.error.type === 'rate_limit_error' || /limit/i.test(String(j.error.message || '')))) done = true;
        };
        while (Date.now() - t0 < 180000) {
          const { value, done: eof } = await rd.read(); if (eof) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, idx).replace(/\r$/, ''); buf = buf.slice(idx + 1); handle(line); }
          if (done || text.length > 60000) { try { await rd.cancel(); } catch {} break; }
        }
        if (buf) handle(buf.trim());
        const limit = limitHit || (/limite|limit reached|usage limit|too many requests|resets in/i.test(text) && text.length < 400);
        return { status: 200, text: text.trim(), limit };
      } catch (e) { return { status: 0, error: String((e && e.message) || e), text: '' }; }
    }, { org: acc.org, prompt }).catch(e => ({ status: 0, error: String((e && e.message) || e), text: '' }));
    return res;
  }
  async function chat(prompt, { webModel = null } = {}) {
    const exclude = new Set(); let lastErr = null;
    for (let attempt = 0; attempt < Math.max(1, accounts.length) * 2; attempt++) {
      const acc = pick(exclude);
      if (!acc) break;
      exclude.add(acc.id);
      let r = await completeOn(acc, prompt, webModel);
      // modelo pedido (ex.: Opus 5.6) indisponivel no plano da conta -> tenta de novo no padrao (Sonnet 5.6)
      if (r && r.modelUnavailable && webModel) {
        say('conta ' + acc.email + ' nao tem acesso ao modelo ' + webModel + ' (plano) — usando Sonnet 5.6');
        r = await completeOn(acc, prompt, null);
        if (r && !r.error && r.text) { r.fallbackModel = 'claude-sonnet-5-6'; }
      }
      // sessao invalida: marca bad e segue pra proxima conta (renovar por e-mail durante o servidor mexe nos cookies do contexto e travava o pedido)
      if (r && (r.invalid || r.status === 401 || r.status === 403)) {
        acc.bad = true;
        say('conta ' + acc.email + ' sessao invalida (bad) — pulando para a proxima');
        lastErr = 'sessao invalida';
        continue;
      }
      if (r && !r.error && !r.limit && r.text) { st.requests++; writeSt(); return { ok: true, text: r.text, account: acc.email, model: r.fallbackModel || webModel || 'claude-sonnet-5-6' }; }
      lastErr = r && (r.error || (r.limit ? 'limite' : 'vazio'));
      if (r && (r.limit || r.status === 429)) {
        acc.coolingUntil = Date.now() + 10 * 60 * 1000;
        try { new Pool().markExhausted(acc.id, 'limite (api)'); } catch {}
        say('conta ' + acc.email + ' em cooldown (limite)');
      } else if (r && r.error && !(r.invalid || r.status === 401 || r.status === 403)) say('conta ' + acc.email + ' erro: ' + String(r.error).slice(0, 80));
    }
    return { ok: false, error: lastErr || 'nenhuma conta disponivel' };
  }

  // escrita em streaming (pseudo-stream: manda o texto em pedacos no formato SSE do cliente)
  const writeStream = async (res, text, { anthropic = false, model = 'claude-web', prompt = '' } = {}) => {
    const id = (anthropic ? 'msg_' : 'chatcmpl-') + crypto.randomBytes(8).toString('hex');
    const created = Math.floor(Date.now() / 1000);
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', ...CORS });
    const chunks = String(text).match(/[\s\S]{1,48}/g) || [''];
    if (anthropic) {
      res.write('event: message_start\ndata: ' + JSON.stringify({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: Math.ceil(prompt.length / 4), output_tokens: 0 } } }) + '\n\n');
      res.write('event: content_block_start\ndata: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + '\n\n');
      for (const c of chunks) { res.write('event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: c } }) + '\n\n'); await sleep(15); }
      res.write('event: content_block_stop\ndata: ' + JSON.stringify({ type: 'content_block_stop', index: 0 }) + '\n\n');
      res.write('event: message_delta\ndata: ' + JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: Math.ceil(String(text).length / 4) } }) + '\n\n');
      res.write('event: message_stop\ndata: ' + JSON.stringify({ type: 'message_stop' }) + '\n\n');
    } else {
      for (const c of chunks) { res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: c }, finish_reason: null }] }) + '\n\n'); await sleep(15); }
      res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
    }
    res.end();
  };

  const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { try { res(JSON.parse(b || '{}')); } catch { res({}); } }); });
  const textAnthropic = (body) => { const parts = []; if (body.system) parts.push(typeof body.system === 'string' ? body.system : JSON.stringify(body.system)); for (const m of (Array.isArray(body.messages) ? body.messages : [])) { const c = m.content; const t = typeof c === 'string' ? c : (Array.isArray(c) ? c.map(x => x.text || '').join('\n') : ''); if (m.role === 'user') parts.push(t); } return parts.filter(Boolean).join('\n\n') || body.prompt || ''; };
  const textOpenAI = (body) => (Array.isArray(body.messages) ? body.messages : []).map(m => (m.role === 'system' ? '[system] ' : '') + (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n').trim() || body.prompt || '';

  const server = http.createServer(async (req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json', ...CORS }); res.end(JSON.stringify(obj)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    const u = req.url.split('?')[0];
    if (req.method === 'GET' && (u === '/' || u === '/health')) return send(200, { ok: true, service: 'm-todo-api-bridge', base_url: 'http://' + host + ':' + port, endpoints: ['/v1/messages', '/v1/chat/completions', '/v1/models'], accounts: accounts.map(a => ({ email: a.email, org: a.org, used: a.used, bad: a.bad, cooling: a.coolingUntil > Date.now() })) });
    if (req.method === 'GET' && (u === '/v1/models' || u === '/models')) return send(200, { object: 'list', data: MODELS.map(m => ({ id: m, object: 'model', owned_by: 'claude-web-bridge', created: 0 })) });
    if (req.method === 'GET' && u === '/ask') {
      const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
      if (!q) return send(400, { error: { message: 'use /ask?q=sua pergunta' } });
      const r = await chat(q);
      return r.ok ? send(200, { ok: true, answer: r.text, account: r.account }) : send(503, { ok: false, error: r.error });
    }
    if (req.method === 'POST' && (u === '/v1/messages' || u === '/v1/chat/completions')) {
      const body = await readBody(req);
      const isAnth = u === '/v1/messages';
      const prompt = isAnth ? textAnthropic(body) : textOpenAI(body);
      if (!prompt) return send(400, { error: { type: 'invalid_request_error', message: 'sem prompt/messages' } });
      const wm = pickWebModel(body.model);
      if (wm.fallback) say('modelo ' + body.model + ' indisponivel no free — usando ' + wm.fallback);
      say((isAnth ? 'anthropic' : 'openai') + ' request · prompt ' + prompt.length + ' chars' + (body.stream ? ' · stream' : ''));
      const r = await chat(prompt, { webModel: wm.model });
      if (!r.ok) return send(503, { error: { type: 'api_error', message: r.error || 'falha' } });
      say('  resposta ' + r.text.length + ' chars · conta ' + r.account);
      const usedModel = r.model || wm.fallback || body.model || 'claude-web';
      if (body.stream) { return writeStream(res, r.text, { anthropic: isAnth, model: usedModel, prompt }); }
      if (isAnth) return send(200, { id: 'msg_' + crypto.randomBytes(8).toString('hex'), type: 'message', role: 'assistant', model: usedModel, content: [{ type: 'text', text: r.text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: Math.ceil(prompt.length / 4), output_tokens: Math.ceil(r.text.length / 4) } });
      return send(200, { id: 'chatcmpl-' + crypto.randomBytes(8).toString('hex'), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: usedModel, choices: [{ index: 0, message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }], usage: { prompt_tokens: Math.ceil(prompt.length / 4), completion_tokens: Math.ceil(r.text.length / 4), total_tokens: Math.ceil((prompt.length + r.text.length) / 4) } });
    }
    send(404, { error: { message: 'rota nao encontrada' } });
  });
  await new Promise((resolve, reject) => server.listen(port, host, resolve).once('error', reject));
  say('API-BRIDGE no ar: http://' + host + ':' + port + '  (OpenAI /v1/chat/completions · Anthropic /v1/messages · /v1/models · /health) · contas=' + accounts.length);
  return { server, port, host, accounts, close: async () => { try { server.close(); } catch {} try { await ctx.close(); } catch {} try { fs.rmSync(p.pid, { force: true }); } catch {} } };
}
