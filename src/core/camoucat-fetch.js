// src/core/camoucat-fetch.js — instala o browser do Camoucat so quando falta.
//
// 1) Se o Camoucat ja esta no cache (exe + GeoIP mmdb), NAO baixa nada: retorna em ms.
// 2) Se falta, baixa em PARALELO (varias conexoes com Range) — bem mais rapido que
//    o download de uma conexao so do `camoucat fetch` — verifica sha256, extrai
//    no layout de cache do proprio Camoucat e marca o build como ativo.
// 3) Qualquer falha no caminho rapido cai no `npx camoucat fetch` classico.
//
// CLI:  node bin/m-todo.js camoucat [status|fetch] [--force] [--conns N]
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OS_TAG = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'lin';
const ARCH_TAG = { x64: 'x86_64', arm64: 'arm64', ia32: 'i686' }[process.arch] || process.arch;

function cacheRoot(name) {
  const local = process.env.LOCALAPPDATA;
  if (process.platform === 'win32') return path.join(local || path.join(os.homedir(), 'AppData', 'Local'), name, name, 'Cache');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', name);
  const xdg = (process.env.XDG_CACHE_HOME || '').trim();
  return path.join(xdg || path.join(os.homedir(), '.cache'), name);
}

const CAT_CACHE = cacheRoot('camoucat');
const CORE_CACHE = cacheRoot('camoucore');
const BROWSERS_DIR = path.join(CAT_CACHE, 'browsers');
const GEOIP_DIR = path.join(CORE_CACHE, 'geoip');
const MMDB_DIR = path.join(GEOIP_DIR, 'mmdb');
const GEOIP_CONFIG = path.join(GEOIP_DIR, 'config.yml');

function exeNames() {
  return process.platform === 'win32' ? ['camoucat.exe', 'camoufox.exe'] : ['camoucat', 'camoufox', 'camoucat-bin'];
}

function findBrowserBinary(dir, depth = 0) {
  if (depth > 4 || !fs.existsSync(dir)) return null;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (e.isFile() && exeNames().includes(e.name)) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const hit = findBrowserBinary(path.join(dir, e.name), depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findGeoip() {
  if (!fs.existsSync(MMDB_DIR)) return null;
  let files = [];
  try { files = fs.readdirSync(MMDB_DIR).filter((f) => f.endsWith('.mmdb')); } catch { return null; }
  if (!files.length) return null;
  // o config.yml do Camoucat escolhe o banco; aceita o primeiro .mmdb valido (> 1 MB)
  for (const f of files) {
    const p = path.join(MMDB_DIR, f);
    try { if (fs.statSync(p).size > 1024 * 1024) return p; } catch {}
  }
  return null;
}

export function checkInstalled() {
  const browser = findBrowserBinary(BROWSERS_DIR);
  const geoip = findGeoip();
  return { browser, geoip, ok: !!(browser && geoip) };
}

function pinInfo() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, '..', '..', 'node_modules', 'camoucat', 'camoucat_pin', 'browser-pin.json'),
  ];
  try {
    const req = createRequire(process.cwd() + path.sep);
    const pkg = req.resolve('camoucat/package.json');
    candidates.unshift(path.join(path.dirname(pkg), 'camoucat_pin', 'browser-pin.json'));
  } catch {}
  for (const c of candidates) {
    try { return JSON.parse(fs.readFileSync(c, 'utf8')); } catch {}
  }
  return null;
}

function human(bytes) {
  if (bytes > 1e9) return (bytes / 1e9).toFixed(2) + ' GB';
  if (bytes > 1e6) return (bytes / 1e6).toFixed(1) + ' MB';
  if (bytes > 1e3) return (bytes / 1e3).toFixed(0) + ' KB';
  return bytes + ' B';
}

/**
 * Prefixos de aceleradores do GitHub (espelho/CDN). O download testa cada um
 * com uma sonda de 256 KB e usa o mais rapido; o link direto fica sempre de reserva.
 * Pode sobrescrever com env CAMOUCAT_MIRRORS="https://a/,https://b/".
 */
const DEFAULT_MIRRORS = [
  'https://cdn.gh-proxy.org/',
  'https://tvv.tw/',
  'https://fastgit.cc/',
  'https://gh-proxy.com/',
  'https://ghfast.top/',
  'https://ghproxy.net/',
  'https://gh-proxy.org/',
];

function mirrorList() {
  const env = (process.env.CAMOUCAT_MIRRORS || '').trim();
  if (!env) return DEFAULT_MIRRORS;
  if (env === 'none' || env === 'off') return [];
  return env.split(',').map((s) => s.trim()).filter(Boolean);
}

function candidatesFor(url) {
  const list = [{ label: 'direct', url }];
  if (/^https?:\/\/(github\.com|objects\.githubusercontent\.com|raw\.githubusercontent\.com)\//i.test(url)) {
    for (const p of mirrorList()) {
      const prefix = p.endsWith('/') ? p : p + '/';
      list.unshift({ label: new URL(prefix).host, url: prefix + url });
    }
  }
  return list;
}

/** Sonda 256 KB em cada candidato e devolve ordenado por velocidade. */
async function probeCandidates(cands, log, label) {
  const results = [];
  await Promise.all(cands.map(async (c) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const t0 = Date.now();
    try {
      const r = await fetch(c.url, { headers: { Range: 'bytes=0-262143', 'user-agent': 'm-todo-ci' }, redirect: 'follow', signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let n = 0;
      try { for await (const ch of r.body) { n += ch.length; if (n >= 262144) break; } } catch {}
      const sec = Math.max(0.05, (Date.now() - t0) / 1000);
      if (n < 8192) throw new Error('vazio');
      results.push({ ...c, mbps: n / 1e6 / sec });
    } catch {} finally { clearTimeout(t); }
  }));
  results.sort((a, b) => b.mbps - a.mbps);
  if (results.length) log(`  ${label}: rota mais rapida = ${results[0].label} (${results[0].mbps.toFixed(2)} MB/s)`);
  return results;
}

/**
 * Download paralelo com Range (varias conexoes). Retorna o caminho gravado.
 * Usa o espelho mais rapido que responder; sem Range -> stream unico.
 */
export async function fastDownload(url, dest, { conns = 16, log = () => {}, label = 'download', headers = {} } = {}) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const cands = await probeCandidates(candidatesFor(url), log, label);
  const use = cands.length ? cands : [{ label: 'direct', url }];
  const main = use[0];
  const head = await fetch(main.url, { method: 'HEAD', redirect: 'follow', headers: { ...headers, 'user-agent': 'm-todo-ci' } }).catch(() => null);
  const total = Number(head?.headers?.get('content-length') || 0);
  const ranges = (head?.headers?.get('accept-ranges') || '').toLowerCase().includes('bytes');
  log(`  ${label}: ${human(total)} via ${main.label} · ${total && ranges ? conns + ' conexoes' : '1 conexao'} …`);

  if (!total || !ranges) {
    let lastErr;
    for (const c of use) {
      try {
        const r = await fetch(c.url, { redirect: 'follow', headers: { ...headers, 'user-agent': 'm-todo-ci' } });
        if (!r.ok || !r.body) throw new Error(`${label}: HTTP ${r.status}`);
        const fh = await fsp.open(dest, 'w');
        try {
          for await (const chunk of r.body) await fh.write(chunk);
        } finally { await fh.close(); }
        return dest;
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error(label + ': download falhou');
  }

  const fh = await fsp.open(dest, 'w');
  await fh.truncate(total);
  const chunkSize = Math.max(4 * 1024 * 1024, Math.ceil(total / (conns * 4)));
  const chunks = [];
  for (let start = 0; start < total; start += chunkSize) chunks.push({ start, end: Math.min(total - 1, start + chunkSize - 1), done: false });
  let next = 0;
  let written = 0;
  const t0 = Date.now();
  let lastLog = 0;

  const pull = async (c) => {
    let lastErr;
    for (let attempt = 0; attempt < 8; attempt++) {
      const src = use[attempt % use.length];
      try {
        const r = await fetch(src.url, { redirect: 'follow', headers: { ...headers, 'user-agent': 'm-todo-ci', Range: `bytes=${c.start}-${c.end}` } });
        if (r.status !== 206) throw new Error('HTTP ' + r.status + ' (sem range)');
        const buf = Buffer.from(await r.arrayBuffer());
        const want = c.end - c.start + 1;
        if (buf.length !== want) throw new Error(`chunk curto ${buf.length}/${want}`);
        await fh.write(buf, 0, buf.length, c.start);
        return buf.length;
      } catch (e) {
        lastErr = e;
        await sleep(500 * (attempt + 1));
      }
    }
    throw lastErr || new Error('chunk falhou');
  };

  const worker = async () => {
    while (next < chunks.length) {
      const c = chunks[next++];
      const n = await pull(c);
      written += n;
      const now = Date.now();
      if (now - lastLog > 2000 || written === total) {
        lastLog = now;
        const sec = (now - t0) / 1000;
        const mbps = written / 1e6 / Math.max(sec, 0.1);
        const pct = ((written / total) * 100).toFixed(0);
        log(`  ${label}: ${pct}% (${human(written)}/${human(total)}) · ${mbps.toFixed(1)} MB/s`);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(conns, chunks.length) }, () => worker()));
  } finally {
    await fh.close();
  }
  const st = await fsp.stat(dest);
  if (st.size !== total) throw new Error(`${label}: tamanho final ${st.size} != ${total}`);
  log(`  ${label}: ok em ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return dest;
}

function extractZip(zipFile, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  // tar.exe (bsdtar) le zip e e muito mais rapido que Expand-Archive/AdmZip
  if (process.platform === 'win32') {
    const r = spawnSync('tar.exe', ['-xf', zipFile, '-C', destDir], { stdio: 'ignore', windowsHide: true });
    if (r.status === 0) return;
  }
  const r2 = spawnSync('unzip', ['-q', '-o', zipFile, '-d', destDir], { stdio: 'ignore', windowsHide: true });
  if (r2.status === 0) return;
  throw new Error('falha ao extrair ' + zipFile);
}

function flattenSingleRoot(dir) {
  const entries = fs.readdirSync(dir);
  if (entries.length !== 1) return;
  const inner = path.join(dir, entries[0]);
  if (!fs.statSync(inner).isDirectory() || path.extname(inner) === '.app') return;
  for (const child of fs.readdirSync(inner)) fs.renameSync(path.join(inner, child), path.join(dir, child));
  fs.rmdirSync(inner);
}

async function sha256File(file) {
  const { createHash } = await import('node:crypto');
  const h = createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', resolve).on('error', reject);
  });
  return h.digest('hex');
}

async function installBrowser({ log, conns }) {
  const pin = pinInfo();
  if (!pin) throw new Error('browser-pin.json do camoucat nao encontrado');
  const tag = pin.tag || `v${pin.version}-${pin.build}`;
  const api = `https://api.github.com/repos/${pin.repo}/releases/tags/${tag}`;
  const r = await fetch(api, { headers: { 'user-agent': 'm-todo-ci', accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(`release ${tag}: HTTP ${r.status}`);
  const rel = await r.json();
  const suffix = `-${OS_TAG}.${ARCH_TAG}.zip`;
  const asset = (rel.assets || []).find((a) => a.name.endsWith(suffix));
  if (!asset) throw new Error('asset nao encontrado para ' + suffix);
  const sha = (asset.digest || '').replace(/^sha256:/, '') || null;
  const sha8 = sha ? sha.slice(0, 8) : '';
  let repoFolder = 'official';
  try {
    const mv = await import('camoucore/camoucat/multiversion.js');
    const repoName = mv.MULTIVERSION?.getRepoName?.(pin.repo);
    if (repoName) repoFolder = repoName;
  } catch {}
  const folder = `${pin.version}-${pin.build}${sha8 ? '-' + sha8 : ''}`;
  const installPath = path.join(BROWSERS_DIR, repoFolder, folder);
  if (fs.existsSync(installPath)) fs.rmSync(installPath, { recursive: true, force: true });
  fs.mkdirSync(installPath, { recursive: true });

  const tmpZip = path.join(os.tmpdir(), `mtodo-camoucat-${Date.now()}.zip`);
  try {
    await fastDownload(asset.browser_download_url, tmpZip, { conns, log, label: `camoucat ${pin.version}-${pin.build}` });
    if (sha) {
      const got = await sha256File(tmpZip);
      if (got !== sha) throw new Error(`sha256 nao confere (${got.slice(0, 12)} != ${sha.slice(0, 12)})`);
      log('  camoucat: sha256 ok');
    }
    log('  camoucat: extraindo…');
    extractZip(tmpZip, installPath);
    flattenSingleRoot(installPath);
  } finally {
    fs.rmSync(tmpZip, { force: true });
  }
  if (!findBrowserBinary(installPath)) throw new Error('exe do camoucat nao encontrado apos extrair');
  const meta = {
    version: pin.version, build: pin.build, prerelease: false,
    asset_id: asset.id, asset_size: asset.size, asset_updated_at: asset.updated_at,
    sha256: sha, created_at: asset.created_at || rel.created_at || null, interface: 1,
  };
  fs.writeFileSync(path.join(installPath, 'version.json'), JSON.stringify(meta));
  try { fs.writeFileSync(path.join(CAT_CACHE, '.0.5_FLAG'), ''); } catch {}
  try {
    const mv = await import('camoucore/camoucat/multiversion.js');
    mv.MULTIVERSION?.setActive?.(`browsers/${repoFolder}/${folder}`);
  } catch {}
  log('  camoucat: browser instalado em ' + installPath);
  return installPath;
}

async function installGeoip({ log, conns }) {
  const r = await fetch('https://raw.githubusercontent.com/CamouBrowser/camoucore/main/typescript/packages/core/src/data-files/geoip.yml', { headers: { 'user-agent': 'm-todo-ci' } }).catch(() => null);
  // tenta o geoip.yml embutido no pacote primeiro (fonte da verdade da versao instalada)
  let yml = null;
  try {
    const req = createRequire(process.cwd() + path.sep);
    const base = path.dirname(req.resolve('camoucore/package.json'));
    const p = path.join(base, 'dist', 'core', 'src', 'data-files', 'geoip.yml');
    yml = fs.readFileSync(p, 'utf8');
  } catch {}
  if (!yml && r && r.ok) yml = await r.text();
  if (!yml) throw new Error('geoip.yml nao encontrado');
  const defMatch = yml.match(/^default:\s*(.+)$/m);
  const defaultName = defMatch ? defMatch[1].trim() : 'GeoIP AIO by daijro';
  // pega o bloco do default e a primeira url do combined
  const esc = defaultName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRe = new RegExp(`- name:\\s*${esc}[\\s\\S]*?(?=\\n\\s*- name:|$)`);
  const block = yml.match(blockRe)?.[0] || yml;
  const urls = [...block.matchAll(/https?:\/\/[^\s"']+/g)].map((m) => m[0]);
  const url = urls.find((u) => u.endsWith('.mmdb')) || urls.find((u) => u.includes('geoip')) || urls[0];
  if (!url) throw new Error('url do geoip nao encontrada');
  fs.mkdirSync(MMDB_DIR, { recursive: true });
  const dest = path.join(MMDB_DIR, `${defaultName.toLowerCase()}-combined.mmdb`);
  const tmpDir = fs.mkdtempSync(path.join(GEOIP_DIR, '.mtodo-'));
  const isZip = /\.zip(\?|$)/i.test(url);
  const tmpFile = path.join(tmpDir, isZip ? 'geoip.zip' : 'geoip.mmdb');
  try {
    await fastDownload(url, tmpFile, { conns, log, label: 'geoip' });
    let staged = tmpFile;
    if (isZip) {
      extractZip(tmpFile, tmpDir);
      const mmdb = fs.readdirSync(tmpDir).find((f) => f.endsWith('.mmdb'));
      if (!mmdb) {
        const walk = (d) => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) { const h = walk(p); if (h) return h; }
            else if (e.name.endsWith('.mmdb')) return p;
          }
          return null;
        };
        staged = walk(tmpDir);
      } else staged = path.join(tmpDir, mmdb);
      if (!staged) throw new Error('mmdb nao encontrado no zip');
    }
    fs.rmSync(dest, { force: true });
    await fsp.rename(staged, dest);
    fs.writeFileSync(GEOIP_CONFIG, `name: ${defaultName}\n`);
    const now = new Date();
    fs.utimesSync(dest, now, now);
    log('  geoip: instalado (' + human(fs.statSync(dest).size) + ')');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return dest;
}

function classicFetch(log) {
  log('  camoucat: usando o fetch oficial (fallback)…');
  const r = spawnSync(process.platform === 'win32' ? 'cmd.exe' : 'sh', process.platform === 'win32' ? ['/c', 'npx camoucat fetch'] : ['-c', 'npx camoucat fetch'], { stdio: 'inherit', windowsHide: true });
  if (r.status !== 0) throw new Error('npx camoucat fetch falhou (codigo ' + r.status + ')');
}

export async function ensureCamoucat({ force = false, conns = 12, log = () => {}, classic = true } = {}) {
  const st = checkInstalled();
  if (st.ok && !force) {
    log('  camoucat: browser e geoip ja baixados — pulando download');
    return { skipped: true, ...st };
  }
  log('  camoucat: ' + (st.browser ? 'browser ok' : 'browser ausente') + ' · ' + (st.geoip ? 'geoip ok' : 'geoip ausente'));
  const t0 = Date.now();
  let fastOk = true;
  let err = null;
  try {
    if (!st.browser || force) await installBrowser({ log, conns });
    if (!st.geoip || force) await installGeoip({ log, conns });
  } catch (e) {
    fastOk = false;
    err = e;
    log('  camoucat: download rapido falhou (' + String((e && e.message) || e).slice(0, 120) + ')');
  }
  if (!fastOk || !checkInstalled().ok) {
    if (!classic) throw err || new Error('camoucat incompleto');
    classicFetch(log);
  }
  const after = checkInstalled();
  return { skipped: false, ms: Date.now() - t0, fast: fastOk, ...after };
}

export function status() {
  const s = checkInstalled();
  return {
    instalado: s.ok,
    browser: s.browser || null,
    geoip: s.geoip || null,
    cache: CAT_CACHE,
  };
}
