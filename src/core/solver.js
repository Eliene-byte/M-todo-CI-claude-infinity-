// src/core/solver.js — resolucao AUTOMATICA de hCaptcha via servico externo.
// Providers: capsolver | 2captcha | anticaptcha
// Config: .m-todo/captcha.json { provider, apiKey }  ou env CAPTCHA_PROVIDER / CAPTCHA_API_KEY
// Sem chave -> resolve() cai na espera humana (captcha.js). Sem modelo local, sem bypass.
import fs from 'node:fs';
import path from 'node:path';

const CONFIG = path.resolve(process.cwd(), '.m-todo', 'captcha.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ALIASES = { cap: 'capsolver', capsolver: 'capsolver', '2c': '2captcha', '2captcha': '2captcha', anti: 'anticaptcha', anticaptcha: 'anticaptcha', 'anti-captcha': 'anticaptcha' };

export function config() {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch {}
  const rawProv = (process.env.CAPTCHA_PROVIDER || cfg.provider || '').toLowerCase();
  const provider = ALIASES[rawProv] || rawProv;
  const apiKey = process.env.CAPTCHA_API_KEY || cfg.apiKey || '';
  return { provider, apiKey };
}

export function saveConfig({ provider, apiKey }) {
  const p = ALIASES[String(provider || '').toLowerCase()] || String(provider || '').toLowerCase();
  if (!ALIASES[p]) throw new Error('provider invalido (use capsolver, 2captcha ou anticaptcha)');
  if (!apiKey) throw new Error('apiKey obrigatoria');
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify({ provider: p, apiKey }, null, 2), { mode: 0o600 });
  return CONFIG;
}

export function clearConfig() { try { fs.unlinkSync(CONFIG); return true; } catch { return false; } }

export function status() {
  const c = config();
  return { provider: c.provider || null, api_key: !!c.apiKey, automatico: !!(c.provider && c.apiKey) };
}

export function configured() { const c = config(); return !!(c.provider && c.apiKey); }

// captura o callback do widget hCaptcha (render options.callback) para injetar o token resolvido
const HOOK = `(() => {
  if (window.__mtodo_hcaptcha_capture_installed) return;
  window.__mtodo_hcaptcha_capture_installed = true;
  window.__mtodo_hcaptcha_callbacks = [];
  let current;
  const wrap = (obj) => {
    if (!obj || typeof obj.render !== 'function' || obj.render.__mtodo) return obj;
    const orig = obj.render.bind(obj);
    const wrapped = function (el, opts) {
      try { if (opts && typeof opts.callback === 'function') window.__mtodo_hcaptcha_callbacks.push(opts.callback); } catch (e) {}
      return orig(el, opts);
    };
    wrapped.__mtodo = true;
    try { obj.render = wrapped; } catch (e) {}
    return obj;
  };
  try {
    Object.defineProperty(window, 'hcaptcha', {
      configurable: true,
      get() { return current; },
      set(v) { current = v; try { wrap(v); if (v && v.enterprise) wrap(v.enterprise); } catch (e) {} }
    });
  } catch (e) {}
})();`;

export async function installCaptchaHook(page) {
  try { await page.addInitScript(HOOK); } catch {}
}

export async function hcaptchaParams(page) {
  return page.evaluate(() => {
    const grab = (s) => { const m = String(s || '').match(/[?&#]sitekey=([^&#]+)/); return m ? decodeURIComponent(m[1]) : null; };
    let sitekey = null;
    for (const ifr of document.querySelectorAll('iframe[src*="hcaptcha"]')) { sitekey = sitekey || grab(ifr.src); }
    if (!sitekey) { const el = document.querySelector('.h-captcha, [data-sitekey]'); sitekey = el && el.getAttribute('data-sitekey'); }
    if (!sitekey) { for (const s of document.querySelectorAll('script[src*="hcaptcha"]')) { sitekey = sitekey || grab(s.src); } }
    return { sitekey, url: location.href };
  }).catch(() => ({ sitekey: null, url: '' }));
}

async function fetchJson(url, opts = {}, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    const txt = await r.text();
    try { return JSON.parse(txt); } catch { return { _raw: txt.slice(0, 200) }; }
  } finally { clearTimeout(t); }
}

async function capsolver(cfg, sitekey, url, timeoutMs) {
  const create = await fetchJson('https://api.capsolver.com/createTask', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientKey: cfg.apiKey, task: { type: 'HCaptchaTaskProxyLess', websiteURL: url, websiteKey: sitekey } }),
  });
  if (create.errorId) throw new Error('capsolver: ' + (create.errorDescription || create.errorCode || 'erro'));
  if (!create.taskId) throw new Error('capsolver: sem taskId ' + JSON.stringify(create).slice(0, 120));
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(3000);
    const r = await fetchJson('https://api.capsolver.com/getTaskResult', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientKey: cfg.apiKey, taskId: create.taskId }),
    });
    if (r.errorId) throw new Error('capsolver: ' + (r.errorDescription || r.errorCode || 'erro'));
    if (r.status === 'ready') { const s = r.solution || {}; return s.gRecaptchaResponse || s.token || s.response || null; }
  }
  throw new Error('capsolver: timeout');
}

async function anticaptcha(cfg, sitekey, url, timeoutMs) {
  const create = await fetchJson('https://api.anti-captcha.com/createTask', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientKey: cfg.apiKey, task: { type: 'HCaptchaTaskProxyless', websiteURL: url, websiteKey: sitekey } }),
  });
  if (create.errorId) throw new Error('anticaptcha: ' + (create.errorDescription || create.errorCode || 'erro'));
  if (!create.taskId) throw new Error('anticaptcha: sem taskId ' + JSON.stringify(create).slice(0, 120));
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(3000);
    const r = await fetchJson('https://api.anti-captcha.com/getTaskResult', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientKey: cfg.apiKey, taskId: create.taskId }),
    });
    if (r.errorId) throw new Error('anticaptcha: ' + (r.errorDescription || r.errorCode || 'erro'));
    if (r.status === 'ready') { const s = r.solution || {}; return s.gRecaptchaResponse || s.token || s.response || null; }
  }
  throw new Error('anticaptcha: timeout');
}

async function twoCaptcha(cfg, sitekey, url, timeoutMs) {
  const form = new URLSearchParams({ key: cfg.apiKey, method: 'hcaptcha', sitekey, pageurl: url, json: 1 });
  const inr = await fetchJson('https://2captcha.com/in.php', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString(),
  });
  if (Number(inr.status) !== 1) throw new Error('2captcha: ' + (inr.request || inr.error_text || 'erro'));
  const id = inr.request;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await sleep(5000);
    const q = new URLSearchParams({ key: cfg.apiKey, action: 'get', id, json: 1 });
    const r = await fetchJson('https://2captcha.com/res.php?' + q.toString());
    if (Number(r.status) === 1) return r.request;
    if (r.request && r.request !== 'CAPCHA_NOT_READY') throw new Error('2captcha: ' + r.request);
  }
  throw new Error('2captcha: timeout');
}

export async function solveHcaptcha(page, { log = () => {}, timeoutMs = 180000 } = {}) {
  const cfg = config();
  if (!cfg.provider || !cfg.apiKey) return null;
  const { sitekey, url } = await hcaptchaParams(page);
  if (!sitekey) { log('  captcha: sitekey nao encontrado na pagina'); return null; }
  log('  captcha: resolvendo automaticamente via ' + cfg.provider + '…');
  const fn = cfg.provider === 'capsolver' ? capsolver : cfg.provider === '2captcha' ? twoCaptcha : cfg.provider === 'anticaptcha' ? anticaptcha : null;
  if (!fn) { log('  captcha: provider desconhecido: ' + cfg.provider); return null; }
  const token = await fn(cfg, sitekey, url, timeoutMs);
  if (!token) return null;
  const injected = await page.evaluate((tok) => {
    let ok = 0;
    for (const el of document.querySelectorAll('textarea[name="h-captcha-response"], input[name="h-captcha-response"]')) {
      try {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const set = Object.getOwnPropertyDescriptor(proto, 'value').set;
        set.call(el, tok);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        ok++;
      } catch (e) {}
    }
    for (const cb of (window.__mtodo_hcaptcha_callbacks || []).slice()) {
      try { cb(tok); ok++; } catch (e) {}
    }
    return ok;
  }, token).catch(() => 0);
  log('  captcha: token recebido e injetado (' + injected + ' ponto(s))');
  await sleep(1500);
  return token;
}
