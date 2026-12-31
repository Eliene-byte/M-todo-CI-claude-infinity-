// src/core/progress.js — barra de progresso com PORCENTAGEM (pra todas as instalacoes/etapas).
// Ex.: [█████████░░░░░░░░░░░] 45%  (9/20) instalando deps...
const WIDTH = 20;

export function bar(pct, width = WIDTH) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const fill = Math.round((p / 100) * width);
  const head = fill > 0 ? '█'.repeat(fill) : '';
  const rest = '░'.repeat(Math.max(0, width - fill));
  return head + rest;
}

export function pctText(done, total) {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

/** Linha de progresso: "[###...] 45%  9/20  label" */
export function line(done, total, label = '', width = WIDTH) {
  const p = pctText(done, total);
  const b = bar(p, width);
  return '[' + b + '] ' + String(p).padStart(3) + '%  ' + String(done).padStart(3) + '/' + String(total).padEnd(3) + (label ? '  ' + label : '');
}

/** Imprime a barra no terminal (inline, com \r se for a mesma linha). */
export function print(done, total, label = '', { inline = false } = {}) {
  const s = line(done, total, label);
  if (inline && process.stdout.isTTY) process.stdout.write('\r' + s + '   ');
  else console.log(s);
  if (inline && process.stdout.isTTY && done >= total) process.stdout.write('\n');
  return s;
}

/** Etapas do instalador com pesos (pra % global). */
export const INSTALL_STEPS = [
  { key: 'payload', label: 'Extraindo payload', weight: 5 },
  { key: 'node', label: 'Node.js', weight: 10 },
  { key: 'app', label: 'Instalando o aplicativo', weight: 10 },
  { key: 'deps', label: 'Dependencias (npm)', weight: 30 },
  { key: 'camoucat', label: 'Browser do Camoucat (anti-detect)', weight: 25 },
  { key: 'warp', label: 'Cloudflare WARP', weight: 10 },
  { key: 'finish', label: 'Atalho + contas', weight: 10 },
];

export function installProgress(doneKeys = [], currentKey = null) {
  const totalW = INSTALL_STEPS.reduce((a, s) => a + s.weight, 0);
  let doneW = 0;
  for (const s of INSTALL_STEPS) if (doneKeys.includes(s.key)) doneW += s.weight;
  const cur = INSTALL_STEPS.find(s => s.key === currentKey);
  if (cur && !doneKeys.includes(cur.key)) doneW += cur.weight * 0.5;
  const p = Math.round((doneW / totalW) * 100);
  return { pct: p, bar: bar(p), line: line(doneW, totalW, currentKey ? (INSTALL_STEPS.find(s => s.key === currentKey)?.label || '') : '') };
}
