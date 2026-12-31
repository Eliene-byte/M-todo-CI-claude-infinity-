// src/core/antidetect.js — anti-detect de verdade: Camoucat (ex-Camoufox).
// Camoucat = Firefox com fingerprint spoofado em C++ (navigator, screen, WebGL,
// fonts, audio, timezone, WebRTC), humanize (myuri) e persistent_context.
// Fallback: Chromium do Playwright (comportamento anterior).
//
// Instalar:  npm install camoucat playwright-core
//            npx camoucat fetch
// Forcar:    set ANTIDETECT=camoucat   (ou chromium para o fallback)
// Versoes:   camoucat 0.5.x (peer: playwright-core < 1.63)

import { ensureCamoucat, status as camFetchStatus } from './camoucat-fetch.js';
import { geoForProxy } from './proxies.js';
import { settings as liteSettings } from './lite.js';

export function provider() { return (process.env.ANTIDETECT || 'auto').toLowerCase(); }

async function loadCamoucat() {
  try {
    const mod = await import('camoucat');
    const fn = mod.Camoucat || mod.AsyncCamoucat || (mod.default && (mod.default.Camoucat || mod.default));
    return typeof fn === 'function' ? fn : null;
  } catch { return null; }
}

export async function camoucatAvailable() { return !!(await loadCamoucat()); }

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function chromiumLaunch(profileDir, opts = {}) {
  const log = opts.log || (() => {});
  let chromium = null;
  try { chromium = (await import('playwright')).chromium; } catch { chromium = null; }
  if (!chromium) {
    try { chromium = (await import('playwright-core')).chromium; } catch { chromium = null; }
  }
  if (!chromium) throw new Error('playwright ausente: rode npm install (ou npx playwright install chromium)');
  const proxyOpt = opts.proxy ? {
    server: opts.proxy.server,
    ...(opts.proxy.username ? { username: opts.proxy.username } : {}),
    ...(opts.proxy.password ? { password: opts.proxy.password } : {}),
  } : undefined;
  let geo = null;
  if (opts.proxy) { try { geo = await geoForProxy(opts.proxy); } catch { geo = null; } }
  const locale = opts.locale || (geo && geo.locale) || 'pt-BR';
  const timezone = opts.timezone || (geo && geo.timezone) || undefined;
  const ls = liteSettings();
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: opts.headless === true,
    viewport: ls.browser.viewport,
    locale,
    ...(timezone ? { timezoneId: timezone } : {}),
    userAgent: CHROME_UA,
    ...(proxyOpt ? { proxy: proxyOpt } : {}),
    args: ['--start-maximized', '--disable-blink-features=AutomationControlled', ...(proxyOpt ? ['--webrtc-ip-handling-policy=disable_non_proxied_udp'] : []), ...(ls.mode === 'lite' ? ls.browser.extraArgs : [])],
  });
  return { context, type: 'chromium' };
}

/**
 * Abre um contexto persistente (1 perfil por conta).
 * @returns {Promise<{context: import('playwright').BrowserContext, type: 'camoucat'|'chromium'}>}
 */
export async function launchPersistent(profileDir, opts = {}) {
  const log = opts.log || (() => {});
  const want = provider();
  const headless = opts.headless === true;

  if (want !== 'chromium') {
    const Camoucat = await loadCamoucat();
    if (Camoucat) {
      // se o browser do Camoucat ja estiver no cache: nao baixa nada (retorna em ms)
      if (opts.ensure !== false) {
        try { await ensureCamoucat({ log, classic: true }); }
        catch (e) { log('anti-detect: ensureCamoucat avisou: ' + String((e && e.message) || e).slice(0, 120)); }
      }
      log('anti-detect: Camoucat (Firefox, fingerprint em C++, humanize)');
      // geo/locale coerente com o pais do proxy (evita "IP US falando pt-BR")
      let geo = null;
      if (opts.proxy) { try { geo = await geoForProxy(opts.proxy); } catch { geo = null; } }
      const locale = opts.locale || (geo && geo.locale) || 'pt-BR';
      const timezone = opts.timezone || (geo && geo.timezone) || undefined;
      if (geo && geo.cc) log('anti-detect: geo do proxy ' + geo.cc + (geo.city ? ' / ' + geo.city : '') + ' -> locale ' + locale + (timezone ? ' · tz ' + timezone : ''));
      const ls = liteSettings();
      const context = await Camoucat({
        persistent_context: true,
        user_data_dir: profileDir,
        headless,
        humanize: opts.humanize !== false && ls.browser.humanize,   // mouse/teclado como gente (myuri) — desligado no modo lite
        disable_coop: true,                   // permite clicar dentro de iframe cross-origin (captcha)
        i_know_what_im_doing: true,           // silencia o LeakWarning do disable_coop
        
        locale,
        ...(timezone ? { timezone } : {}),
        ...(opts.proxy ? { proxy: opts.proxy } : {}),
        ...(ls.mode === 'lite' ? { viewport: ls.browser.viewport } : {}),
      });
      return { context, type: 'camoucat' };
    }
    if (want === 'camoucat') {
      throw new Error('Camoucat nao instalado: npm i camoucat@0.5.13 playwright-core@1.62.1 && npx camoucat fetch');
    }
    log('anti-detect: Camoucat ausente — usando Chromium (fallback). Para o de verdade: npm i camoucat@0.5.13 playwright-core@1.62.1 && npx camoucat fetch');
  }

  return chromiumLaunch(profileDir, opts);
}

export async function status() {
  const p = provider();
  const ok = await camoucatAvailable();
  return {
    provider: p,
    camoucat_instalado: ok,
    browser: camFetchStatus(),
    recomendado: ok ? 'camoucat' : 'instale: npm i camoucat@0.5.13 playwright-core@1.62.1 && node bin/m-todo.js camoucat fetch',
  };
}
