// src/core/generator.js — gerador de contas dinâmico (nao depende de lista fixa)
// Gera email no inboxzu, dispara o magic link pelo browser, captura o link
// e devolve { email, magicLink }. O chamador roda com Playwright (captcha nao e mais exigido).
import path from 'node:path';
import { Pool } from './pool.js';
import { gotoClaude, submitEmailAndWait } from '../connectors/claude.js';
import { newestMessage } from './inbox.js';
import { paceWait } from './pace.js';
import * as progress from './progress.js';
import { fast } from './rapid.js';
import { isLite as liteIsLite } from './lite.js';
const requireLite = () => ({ mode: () => (liteIsLite() ? 'lite' : 'normal') });
import { listProxies, coolingBuckets, freeBuckets, isRotating, proxyForBucket } from './proxies.js';
import { launchPersistent } from './antidetect.js';
import { pickDomain, extraDomains } from './domains.js';

// criar um contexto headless por bucket/IP (proxy) para a geracao — reaproveita o mesmo browser por IP
export function makeGenLauncher({ root = process.cwd(), headless = true, log = () => {} } = {}) {
  const proxies = listProxies();
  const rotating = isRotating();
  // modo lite (notebook fraco): UM browser/contexto so (mesmo com proxies) - economiza centenas de MB
  let lite = false; try { lite = (requireLite().mode() === 'lite'); } catch {}
  // modo ROTATIVO: poucos contextos (1 no lite, ate 4 no normal), cada um com sua sessao {session} no gateway
  // (bucket aleatorio do pace 0..255 e' mapeado para o pool de sessoes; nao abre 256 browsers)
  const sessionPool = rotating ? (lite ? 1 : Math.min(4, Math.max(1, proxies.length))) : 0;
  const single = lite || proxies.length === 0;
  const ctxs = new Map();
  const launch = async (bucket) => {
    const rawB = Number.isInteger(bucket) && bucket >= 0 ? bucket : 0;
    const b = proxies.length ? rawB % proxies.length : 0;
    const key = rotating ? (rawB % sessionPool) : (single ? 0 : b);
    if (ctxs.has(key)) return ctxs.get(key);
    const dir = path.join(root, '.m-todo', 'profiles', (single && !rotating) ? 'gen' : 'gen-p' + key);
    const proxy = proxies.length ? (rotating ? proxyForBucket(key) : (single ? proxies[0] : proxies[key])) : null;
    const launched = await launchPersistent(dir, { headless, proxy, log });
    const ctx = launched.context;
    const page = ctx.pages()[0] || await ctx.newPage();
    const item = { ctx, page, bucket: key };
    ctxs.set(key, item);
    return item;
  };
  const closeAll = async () => {
    for (const { ctx } of [...ctxs.values()]) { try { await ctx.close(); } catch {} }
    ctxs.clear();
  };
  return { launch, closeAll, proxies: proxies.length };
}

const INBOX = 'https://inboxzu.com/mail';
const NAMES = 'https://inboxzu.com/assets/js/names.js?v=1795804434';
const DOMAINS = ['vexno.space', 'aznivo.online', 'pro.allasiancoeds.com', 'allasiancoeds.com'];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let _names = null;
async function names() {
  if (_names) return _names;
  const txt = await (await fetch(NAMES, { signal: AbortSignal.timeout(15000) })).text();
  const fm = txt.match(/window\.tmFirstNames=(\[[^\]]*\])/);
  const lm = txt.match(/window\.tmLastNames=(\[[^\]]*\])/);
  if (!fm || !lm) throw new Error('names.js do inboxzu mudou de formato');
  _names = { first: JSON.parse(fm[1]), last: JSON.parse(lm[1]) };
  return _names;
}

// normaliza o nome: minusculo, sem acento, so letras a-z
function clean(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

// (sem mudanca de nome: o Claude usa o nome padrao da conta, direto do e-mail)

export async function newEmail() {
  const { first, last } = await names();
  for (let tries = 0; tries < 100; tries++) {
    let u = clean(first[Math.floor(Math.random() * first.length)]);
    if (!u) continue;
    if (Math.random() < 0.5) {
      const l = clean(last[Math.floor(Math.random() * last.length)]);
      if (l) u += l;
    }
    const d = Math.floor(Math.random() * 5) + 4;
    u += String(Math.floor(Math.random() * (10 ** d - 10 ** (d - 1)) + 10 ** (d - 1)));
    if (!/^[a-z]+[0-9]{4,8}$/.test(u)) continue;
    // sorteia entre os dominios do inboxzu e dominios extras de outra fonte (diversifica o sinal)
    let dom = DOMAINS[Math.floor(Math.random() * DOMAINS.length)];
    try { const picked = await pickDomain(); if (picked && picked.domain) dom = picked.domain; } catch {}
    return u + '@' + dom;
  }
  throw new Error('nao consegui gerar email (names.js sem nomes validos)');
}

export async function newestLink(email) {
  const m = await newestMessage(email).catch(() => null);
  return m && (m.link || m.code) ? m : null;
}

// o dominio do e-mail foi recusado pelo Claude? (dominio queimado) -> troca o e-mail por um de outro dominio
function emailRejected(err) { return /recusado|rejected|invalido|inválido|not allowed|domain/i.test(String((err && err.message) || err || '')); }

export async function newestMail(email) {
  return newestLink(email);
}

export async function sendMagicLink(page, email, log) {
  await gotoClaude(page, '/login', log);
  await page.evaluate(() => fetch('/api/auth/logout', { method: 'POST', credentials: 'include' }).catch(() => 1));
  await gotoClaude(page, '/login', log);
  // mesmo fluxo paciente do login: cookies -> espera hCaptcha -> digita -> clica -> confere "Confira seu e-mail"
  const r = await submitEmailAndWait(page, email, (m) => log && log(m));
  // "Claude nao esta disponivel para novos usuarios no momento" e' bloqueio de SAIDA (IP/regiao), nao bug do fluxo:
  // sinaliza para o farm/antiban trocar de proxy/gateway/sessao e criar de novo (nao conta como falha da conta).
  if (r && r.unavailable) throw Object.assign(new Error('INDISPONIVEL: Claude nao esta disponivel para novos usuarios no momento (bloqueio de saida — use gateway rotativo: proxies add ...{session}... ; proxies rotate on)'), { unavailable: true, retryable: true });
  if (!r || !r.ok) throw new Error('verificacao do navegador falhou (hCaptcha): ' + ((r && r.reason) || 'sem confirmacao'));
  return true;
}

/**
 * Enche o pool de contas claude ate o ALVO (quantidade escolhida no wizard/setup/--gen).
 * Cada volta: gera email no inboxzu -> dispara o magic link -> captura o link mais novo -> grava no pool
 * (preenchendo slot vazio primeiro). Captcha nao e mais exigido; se aparecer, e tratado sem travar.
 * Erro numa conta nao derruba o lote: registra, tenta de novo, respeita o teto de tentativas.
 */
export async function createAccounts(page, target, { addToPool = true, log = console.log, maxFactor = 3, pace = true, launchPage = null, newWave = false, waveId = null, tabs = 0 } = {}) {
  const want = Math.max(1, Math.min(7000, parseInt(target, 10) || 1));
  const pool = addToPool ? new Pool() : null;
  const out = [];
  // ONDA: quando newWave, o alvo conta SO contas novas (as antigas do pool nao entram na conta).
  // Cria exatamente o que falta para fechar o numero pedido.
  let wid = waveId || null;
  if (newWave && pool) {
    const w = pool.startWave(want);
    wid = w.id;
    log('  🌊 nova onda ' + wid + ': criar ' + want + ' conta(s) NOVA(S) — contas antigas nao contam');
  }
  const count = () => (pool ? (wid ? pool.waveCount(wid, 'claude') : pool.readyCount('claude')) : out.length);
  if (pool) {
    const have = count();
    if (have >= want) { log('  alvo de ' + want + ' conta(s) ja fechado (tem ' + have + ') — nada a gerar'); return out; }
    if (have) log('  ' + (wid ? 'onda ' + wid + ': ' : '') + 'tem ' + have + '/' + want + ' — faltam ' + (want - have));
  }
  const maxAttempts = want * maxFactor;
  let attempts = 0;
  let assigned = 0;

  // helper de 1 conta (dispara -> captura link/codigo -> grava no pool)
  async function genOne(slot, tag, isBurst = false) {
    let pg = (slot && slot.page) ? slot.page : page;
    if (!(slot && slot.page) && launchPage) {
      // modo lite: UM browser so (gen). O launcher (makeGenLauncher) ja devolve o mesmo contexto
      // para todos os buckets, entao nao abre browser por IP.
      pg = (await launchPage(slot.bucket)).page;
    }
    let email = await newEmail();
    let magic = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await sendMagicLink(pg, email, (m) => log && log(m));
      } catch (e) {
        lastErr = e;
        // BLOQUEIO DE SAIDA: "Claude nao esta disponivel para novos usuarios" -> nao insiste no mesmo IP; aborta a leva
        if (e && e.unavailable) {
          log('  ! INDISPONIVEL: Claude nao esta disponivel para novos usuarios nesta saida (IP/regiao) — pare e use gateway rotativo (m-todo proxies add ...{session}... ; m-todo proxies rotate on)');
          throw e;
        }
        // dominio recusado (queimado): tenta de novo com outro dominio extra se existir
        if (emailRejected(e)) {
          const ex = extraDomains().filter(d => !email.endsWith('@' + d));
          const local = email.split('@')[0];
          if (ex.length && attempt === 0) { email = local + '@' + ex[Math.floor(Math.random() * ex.length)]; log('  ↻ dominio recusado — tentando ' + email.split('@')[1]); continue; }
        }
      }
      let wait = fast(700);
      for (let w = 0; w < 18; w++) {
        magic = await newestLink(email);
        if (magic) break;
        await sleep(wait);
        wait = Math.min(Math.round(wait * 1.45), 4000);
      }
      if (magic) break;
    }
    if (!magic) {
      log('  ! ' + (tag || '') + ' ' + email + ' sem link/codigo' + (lastErr ? ' (' + String((lastErr && lastErr.message) || lastErr).slice(0, 100) + ')' : '') + ' - tentativa ' + attempts + '/' + maxAttempts);
      return null;
    }
    assigned++;
    const label = tag || ('[' + (count() + 1) + '/' + want + ']');
    if (pool) {
      try { pool.add({ provider: 'claude', email, magicLink: magic.link || null, code: magic.code || null, proxyBucket: slot.bucket, waveId: wid }); }
      catch (e) { log('  ! ' + (tag || '') + ' ' + email + ' ignorado: ' + String((e && e.message) || e).slice(0, 80)); return null; }
    }
    const got = magic.link ? magic.link.slice(0, 42) + '…' : ('codigo ' + magic.code);
    log('  ✓ ' + label + ' ' + email + '  (' + got + ')' + (isBurst ? ' ⚡ip#' + slot.bucket : ''));
    const item = { email, magicLink: magic.link || null, code: magic.code || null };
    out.push(item);
    return item;
  }

  // ---- 5 ABAS EM PARALELO: cada aba cria 1 conta por vez (cada aba = uma pagina propria no navegador).
  //      Usa o contexto do navegador compartilhado (launchPage devolve {page, ctx}) e abre abas novas: max 5.
  //      O pace continua mandando no ritmo por IP (15/h sem gateway; liberado com gateway rotativo).
  const tabsN = Math.max(0, Math.min(5, parseInt(tabs, 10) || 0));
  if (tabsN > 0 && launchPage) {
    const pending = Math.max(0, want - count());
    if (pending > 0) {
      const pageCount = Math.min(tabsN, pending);
      log('  [abas] ' + pageCount + ' aba(s) em paralelo: 1 conta por aba (' + pending + ' faltam)');
      const first = await launchPage(0).catch(() => null);
      const ctx = first && first.ctx;
      const pages = [];
      if (ctx) {
        for (let i = 0; i < pageCount; i++) {
          try { const pg = i === 0 && first.page ? first.page : await ctx.newPage(); pages.push(pg); } catch {}
        }
      }
      if (pages.length) {
        let idx = 0;
        let inFlight = 0;
        let aborted = false;
        const worker = async (pageIdx) => {
          while (!aborted) {
            // reserva a vaga ANTES de disparar: nao passa do alvo mesmo com abas em paralelo
            if (count() + inFlight >= want) break;
            const my = idx++;
            if (my >= maxAttempts) break;
            const n = Math.min(want, count() + inFlight + 1);
            const tag = '[' + n + '/' + want + ']';
            inFlight++;
            try {
              let slot = { bucket: my % 5 };
              if (pace) slot = await paceWait('gen', { log: (m) => log && log(m), bucket: slot.bucket });
              await genOne({ bucket: slot.bucket, page: pages[pageIdx % pages.length] }, tag, false);
            } catch (e) {
              if (e && e.unavailable) { log('  ! INDISPONIVEL (bloqueio de saida) - parando a leva'); aborted = true; }
              else log('  ! aba ' + (pageIdx % pages.length) + ' falhou: ' + String((e && e.message) || e).slice(0, 120));
            } finally { inFlight--; }
          }
        };
        await Promise.all(Array.from({ length: pages.length }, (_, i) => worker(i)));
        return out;
      }
      log('  [abas] nao consegui abrir abas novas (ctx indisponivel) - seguindo em 1 aba');
    }
  }

  while (count() < want && attempts < maxAttempts) {
    attempts++;
    const n = count() + 1;
    const tag = '[' + n + '/' + want + ']';
    if (log) { try { log('  ' + progress.line(n - 1, want, 'criando contas')); } catch {} }
    try {
      // ritmo anti-ban antes de cada disparo (teto por hora POR IP + espacamento com jitter)
      // com proxies: escolhe o IP com vaga mais cedo e dispara pelo browser daquele proxy
      let slot = { bucket: 0 };
      if (pace) slot = await paceWait('gen', { log: (m) => log && log(m) });
      await genOne(slot, tag, false);
    } catch (e) {
      log('  ! tentativa ' + attempts + '/' + maxAttempts + ' falhou: ' + String((e && e.message) || e).slice(0, 140));
    }
  }
  const got = count();
  log('  ' + (wid ? 'onda ' + wid : 'pool') + ': ' + got + '/' + want + ' conta(s) nova(s)' + (got < want ? ' (teto de ' + maxAttempts + ' tentativas atingido - rode de novo para completar)' : ' - alvo completo'));
  return out;
}
