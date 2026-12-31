// src/core/handoff.js — "continua de onde parou": guarda o estado da tarefa interrompida por limite
// (pergunta original + o que ja foi respondido + contexto) e monta o prompt de continuacao para a proxima conta.
// A resposta parcial e' lida do DOM da conversa (texto do assistente) no momento do limite; salvo em
// .m-todo/handoff.json para sobreviver a troca de conta e ate a reinicio do processo.
import fs from 'node:fs';
import path from 'node:path';

const DIR = () => path.join(process.cwd(), '.m-todo');
const FILE = () => path.join(DIR(), 'handoff.json');

export function saveHandoff({ taskId = null, prompt, partial = '', accountId = null, reason = 'limite' } = {}) {
  try {
    fs.mkdirSync(DIR(), { recursive: true });
    const h = {
      taskId: taskId || ('t' + Date.now().toString(36)),
      prompt: String(prompt || ''),
      partial: String(partial || ''),
      accountId: accountId || null,
      reason: String(reason || 'limite'),
      at: new Date().toISOString(),
    };
    fs.writeFileSync(FILE(), JSON.stringify(h, null, 2));
    return h;
  } catch { return null; }
}

export function loadHandoff() {
  try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return null; }
}

export function clearHandoff() {
  try { fs.rmSync(FILE(), { force: true }); return true; } catch { return false; }
}

/** Monta o prompt de continuacao: pergunta original + "voce ja respondeu isto; continue do ponto exato". */
export function continuationPrompt(handoff, extra = '') {
  const h = handoff || {};
  const partial = String(h.partial || '').trim();
  const original = String(h.prompt || '').trim();
  const lines = [];
  lines.push('Continuacao de uma resposta interrompida no meio (a conta anterior atingiu o limite).');
  lines.push('');
  if (original) { lines.push('Pergunta original: ' + original); lines.push(''); }
  if (partial) {
    lines.push('Parte da resposta que JA foi dada (nao repita o que ja esta aqui; comece exatamente de onde parou):');
    lines.push('<<<INICIO>>>');
    lines.push(partial);
    lines.push('<<<FIM>>>');
    lines.push('');
    lines.push('Continue a resposta exatamente do ponto onde parou, sem repetir, sem recomecar e no mesmo tom/formato. Responda somente a continuacao.');
  } else {
    lines.push('A resposta anterior nao chegou a comecar — responda a pergunta original normalmente.');
  }
  if (extra) { lines.push(''); lines.push(extra); }
  return lines.join('\n');
}

/**
 * Extrai do DOM do claude.ai o texto que o assistente JA escreveu na conversa atual (resposta em andamento).
 * Fallback: pega o ultimo bloco "O Claude respondeu:" ou o texto depois da ultima mensagem do usuario.
 */
export async function extractPartialFromPage(page) {
  try {
    return await page.evaluate(() => {
      const txt = (document.querySelector('main')?.innerText || document.body?.innerText || '');
      if (!txt) return '';
      // a marca de resposta: "O Claude respondeu:" / "Claude answered:"
      const marks = [...txt.matchAll(/O Claude respondeu:|Claude answered:/g)];
      let start = -1;
      if (marks.length) start = marks[marks.length - 1].index + marks[marks.length - 1][0].length;
      else {
        const u = txt.lastIndexOf('Você disse:');
        if (u >= 0) start = u + 'Você disse:'.length;
      }
      if (start < 0) return '';
      let body = txt.slice(start);
      // corta rodape/controles
      const cuts = [body.indexOf('O Claude é uma IA'), body.indexOf('Claude is an AI'), body.indexOf('Você disse:'), body.indexOf('Exibir mais')];
      const valid = cuts.filter(i => i > 0);
      if (valid.length) body = body.slice(0, Math.min(...valid));
      return body.replace(/\s+/g, ' ').trim().slice(-8000);
    });
  } catch { return ''; }
}
