// src/core/antidetect.js — anti-detect de verdade: Camoucat (ex-Camoufox).
// Camoucat = Firefox com fingerprint spoofado em C++ (navigator, screen, WebGL,
// fonts, audio, timezone, WebRTC), humanize (myuri) e persistent_context.
// Fallback: Chromium do Playwright (comportamento anterior).
//
// Instalar:  npm install camoucat playwright-core
//            npx camoucat fetch
// Forcar:    set ANTIDETECT=camoucat   (ou chromium para o fallback)

export function provider() { return (process.env.ANTIDETECT || 'auto').toLowerCase(); }

export async function camoucatAvailable() {
  try { await import('camoucat'); return true; } catch { return false; }
}

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Abre um contexto persistente (1 perfil por conta).
 * @returns {Promise<{context: import('playwright').BrowserContext, type: 'camoucat'|'chromium'}>}
 */
export async function launchPersistent(profileDir, opts = {}) {
  const log = opts.log || (() => {});
  const want = provider();
  const headless = opts.headless === true;

  if (want !== 'chromium') {
    let cam = null;
    try { cam = await import('camoucat'); } catch { cam = null; }
    if (cam) {
      log('anti-detect: Camoucat (Firefox, fingerprint em C++, humanize)');
      const context = await cam.Camoucat({
        persistent_context: true,
        user_data_dir: profileDir,
        headless,
        humanize: opts.humanize !== false,   // mouse/teclado como gente (myuri)
        disable_coop: true,                   // permite clicar dentro de iframe cross-origin (captcha)
        locale: 'pt-BR',
        ...(opts.proxy ? { proxy: opts.proxy } : {}),
      });
      return { context, type: 'camoucat' };
    }
    if (want === 'camoucat') {
      throw new Error('Camoucat nao instalado: npm i camoucat playwright-core && npx camoucat fetch');
    }
    log('anti-detect: Camoucat ausente — usando Chromium (fallback). Para o de verdade: npm i camoucat playwright-core && npx camoucat fetch');
  }

  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    viewport: { width: 1280, height: 800 },
    locale: 'pt-BR',
    userAgent: CHROME_UA,
    args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
  });
  return { context, type: 'chromium' };
}

export function summary() {
  return { provider: provider(), camoucat: false }; // preenchido async abaixo
}

export async function status() {
  const p = provider();
  const ok = await camoucatAvailable();
  return { provider: p, camoucat_instalado: ok, recomendado: ok ? 'camoucat' : 'instale: npm i camoucat playwright-core && npx camoucat fetch' };
}
