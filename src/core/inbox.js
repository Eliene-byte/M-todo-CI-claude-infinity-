// src/core/inbox.js — le o inboxzu e devolve o e-mail mais novo do Claude com link e/ou codigo
// Usado pelo gerador (guarda o link/codigo no pool) e pelo login (abre o link ou cola o codigo).
const INBOX = 'https://inboxzu.com/mail';

function stripHtml(html) {
  return String(html || '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function pickCode(text) {
  const t = String(text || '');
  // tira URLs para nao confundir numeros do token com codigo
  const clean = t.replace(/https?:\/\/[^\s"'<>]+/gi, ' ');
  const patterns = [
    /(?:c[oó]digo|code|verifica(?:r|ção|tion)|pin|otp|token)[^\dA-Za-z]{0,40}([A-Z0-9]{4,8})\b/i,
    /\b(?:codigo|código|code|verification code|seu código|your code|use o código|use this code)[^0-9]{0,60}(\d{4,8})\b/i,
    /\b(\d{6})\b/,
  ];
  for (const re of patterns) {
    const m = clean.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

function pickLinks(html) {
  const out = [];
  const h = String(html || '');
  const raw = h.match(/https?:\/\/[^\s"'<>]+/gi) || [];
  for (const u of raw) {
    const link = u.replace(/&amp;/g, '&').replace(/[),.;]+$/, '');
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
  // links em texto puro
  for (const m of stripHtml(h).matchAll(/(?:https?:\/\/)?(?:www\.)?claude\.ai\/magic-link#[^\s"'<>]+/gi)) {
    out.push(m[0].startsWith('http') ? m[0] : 'https://' + m[0]);
  }
  const unique = [...new Set(out)];
  // prioriza magic-link
  unique.sort((a, b) => (/magic-link/i.test(b) ? 1 : 0) - (/magic-link/i.test(a) ? 1 : 0));
  return unique;
}

export async function newestMessage(email, inboxUrl = INBOX) {
  if (!email) return null;
  let j;
  try {
    const r = await fetch(inboxUrl + '?email=' + encodeURIComponent(email), { headers: { accept: 'application/json', 'cache-control': 'no-store' } });
    if (!r.ok) return null;
    j = await r.json();
  } catch { return null; }
  if (!j || !j.success || !Array.isArray(j.emails) || !j.emails.length) return null;
  const msgs = j.emails
    .filter((m) => /link seguro|secure link|claude|anthropic|c[oó]digo|verification|verify|login|entrar/i.test((m.subject || '') + ' ' + (m.sender || '')))
    .sort((a, b) => Number(b.id) - Number(a.id));
  if (!msgs.length) return null;
  for (const m of msgs.slice(0, 3)) {
    try {
      const d = await (await fetch(inboxUrl + '?email=' + encodeURIComponent(email) + '&id=' + m.id, { headers: { accept: 'application/json', 'cache-control': 'no-store' } })).json();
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
