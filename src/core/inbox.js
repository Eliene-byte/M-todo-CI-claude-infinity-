// src/core/inbox.js - le o inboxzu e devolve o e-mail mais novo do Claude com link e/ou codigo
// Usado pelo gerador (guarda o link/codigo no pool) e pelo login (abre o link ou cola o codigo).
const INBOX = 'https://inboxzu.com/mail';

const ENT = {
  aacute: '\u00e1', agrave: '\u00e0', acirc: '\u00e2', atilde: '\u00e3', auml: '\u00e4',
  eacute: '\u00e9', egrave: '\u00e8', ecirc: '\u00ea', iacute: '\u00ed', iuml: '\u00ef',
  oacute: '\u00f3', ocirc: '\u00f4', otilde: '\u00f5', uacute: '\u00fa', uuml: '\u00fc',
  ccedil: '\u00e7', ntilde: '\u00f1',
};

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ' '; } })
    .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(parseInt(d, 10)); } catch { return ' '; } })
    .replace(/&([a-z]+);/gi, (m, name) => ENT[name.toLowerCase()] || m)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripHtml(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|li|h\d|table|td)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function pickCode(text) {
  const t = String(text || '');
  // tira URLs para nao confundir numeros do token com codigo
  const clean = t.replace(/https?:\/\/[^\s"'<>]+/gi, ' ');
  // rotulo: codigo / código / code / verification / verify / pin / otp
  const label = '(?:c[o\u00f3]digo|code|verifica(?:r|tion)|verifica[c\u00e7][a\u00e3]o|pin|otp|token)';
  // codigo numerico, inclusive com espaco/hifen no meio (ex.: "730 155" ou "482-913")
  const numLabel = clean.match(new RegExp(label + '[^\\n]{1,40}?(\\d(?:[ -]?\\d){3,8})\\b', 'i'));
  if (numLabel && numLabel[1]) {
    const only = numLabel[1].replace(/[ -]/g, '');
    if (only.length >= 4 && only.length <= 8) return only;
  }
  // codigo alfanumerico rotulado (precisa ter ao menos um digito para nao pegar a palavra "code")
  const alnum = clean.match(new RegExp(label + '[^\\n]{1,40}?(?=[A-Za-z0-9]*\\d)([A-Za-z0-9]{4,8})\\b', 'i'));
  if (alnum && alnum[1]) return alnum[1];
  // fallback: numero isolado de 5 a 8 digitos (o Claude manda codigo de 5 digitos, ex.: 90375)
  const any = clean.match(/\b\d{5,8}\b/);
  return any ? any[0] : null;
}

function pickLinks(html) {
  const out = [];
  const h = String(html || '');
  const raw = h.match(/https?:\/\/[^\s"'<>]+/gi) || [];
  for (const u of raw) {
    const link = decodeEntities(u).replace(/[),.;]+$/, '');
    if (/claude\.ai\/(magic-link|login|oauth|auth)/i.test(link) || /anthropic\.com\/(auth|login)/i.test(link)) out.push(link);
  }
  // links escondidos em redirects do inboxzu (ex.: ?url=...)
  const redir = h.match(/[?&](?:url|redirect|link|target)=([^&"']+)/gi) || [];
  for (const r of redir) {
    try {
      const v = decodeURIComponent(r.replace(/^[?&][^=]+=/i, ''));
      if (/^https?:\/\/([a-z0-9-]+\.)*claude\.ai\//i.test(v)) out.push(v);
    } catch {}
  }
  // links em texto puro (inclusive sem https)
  for (const m of stripHtml(h).matchAll(/(?:https?:\/\/)?(?:www\.)?claude\.ai\/magic-link#[^\s"'<>]+/gi)) {
    out.push(m[0].startsWith('http') ? m[0] : 'https://' + m[0]);
  }
  const unique = [...new Set(out)];
  // prioriza magic-link
  unique.sort((a, b) => (/magic-link/i.test(b) ? 1 : 0) - (/magic-link/i.test(a) ? 1 : 0));
  return unique;
}

const fetchT = (url, ms = 15000) => fetch(url, { headers: { accept: 'application/json', 'cache-control': 'no-store' }, signal: AbortSignal.timeout(ms) });

export async function newestMessage(email, inboxUrl = INBOX) {
  if (!email) return null;
  let j;
  try {
    const r = await fetchT(inboxUrl + '?email=' + encodeURIComponent(email));
    if (!r.ok) return null;
    j = await r.json();
  } catch { return null; }
  if (!j || !j.success || !Array.isArray(j.emails) || !j.emails.length) return null;
  const all = [...j.emails].sort((a, b) => Number(b.id) - Number(a.id));
  const matched = all.filter((m) => /link seguro|secure link|claude|anthropic|c[o\u00f3]digo|verification|verify|login|entrar/i.test((m.subject || '') + ' ' + (m.sender || '')));
  const msgs = matched.length ? matched : all;
  for (const m of msgs.slice(0, 4)) {
    try {
      const d = await (await fetchT(inboxUrl + '?email=' + encodeURIComponent(email) + '&id=' + m.id)).json();
      const mail = d && d.email;
      if (!mail) continue;
      const html = mail.body_html || mail.body_text || mail.body || '';
      const text = stripHtml(html);
      const links = pickLinks(html);
      const code = pickCode(text) || pickCode(mail.subject || '');
      if (links.length || code) {
        return { id: m.id, subject: mail.subject || m.subject || '', sender: mail.sender || m.sender || '', text: text.slice(0, 4000), link: links[0] || null, links, code };
      }
    } catch {}
  }
  return null;
}

export async function newestLink(email, inboxUrl = INBOX) {
  const m = await newestMessage(email, inboxUrl);
  return m && m.link ? { id: m.id, link: m.link, code: m.code } : null;
}

export function extractCode(text) { return pickCode(text); }
export function extractLinks(html) { return pickLinks(html); }
