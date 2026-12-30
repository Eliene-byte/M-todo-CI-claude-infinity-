#!/usr/bin/env node
// bin/m-todo-wizard.js — assistente: quantas contas, seu nome, cofre seguro
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from '../src/core/pool.js';
import { load, save } from '../src/core/state.js';
import { writeVault, hasVault } from '../src/core/vault.js';
import { saveConfig as saveCaptchaConfig, config as captchaConfig } from '../src/core/solver.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(res => rl.question(q, a => res(a.trim())));

const C = {
  clay: '\x1b[38;5;173m', ink: '\x1b[38;5;252m', dim: '\x1b[38;5;244m', off: '\x1b[0m', bold: '\x1b[1m',
};
function banner() {
  console.log('');
  console.log(C.clay + '  ┌──────────────────────────────────────┐' + C.off);
  console.log(C.clay + '  │   ' + C.bold + 'M - T O D O' + C.off + C.clay + '   ·   c l a u d e - i n f i n i t y  │' + C.off);
  console.log(C.clay + '  └──────────────────────────────────────┘' + C.off);
  console.log(C.dim + '  rotacao de contas · terminal app' + C.off);
  console.log('');
}

async function main() {
  banner();
  const name = await ask(C.ink + '  Seu nome: ' + C.off);
  const nStr = await ask(C.ink + '  Quantas contas no pool? [1-60]: ' + C.off);
  const total = Math.max(1, Math.min(60, parseInt(nStr || '1', 10) || 1));
  console.log(C.dim + '  Captcha automatico (opcional): capsolver / 2captcha / anticaptcha — deixe vazio para resolver manualmente' + C.off);
  const capProv = (await ask(C.ink + '  Servico de captcha [enter = manual]: ' + C.off)).toLowerCase();
  if (capProv && /capsolver|2captcha|anticaptcha|cap|2c|anti/.test(capProv)) {
    const capKey = await ask(C.ink + '  Chave do servico: ' + C.off);
    if (capKey) {
      try { saveCaptchaConfig({ provider: capProv, apiKey: capKey }); console.log(C.dim + '  ✓ captcha automatico salvo (' + captchaConfig().provider + ')' + C.off); }
      catch (e) { console.log(C.dim + '  ! chave nao salva: ' + String(e.message || e) + C.off); }
    }
  }
  const pass = await ask(C.ink + '  Senha do cofre (salva tudo cifrado): ' + C.off);
  if (!pass) { console.log(C.dim + '  cancelado (senha vazia)' + C.off); rl.close(); return; }

  const state = load();
  state.owner = name || 'voce';
  state.total = total;
  state.target = total;
  const pool = new Pool();
  // registra N slots de conta (sem e-mail real ainda) — o usuario adiciona depois
  for (let i = 0; i < total; i++) {
    const id = 'claude:slot' + (i + 1);
    if (!state.accounts.some(a => a.id === id)) {
      state.accounts.push({ id, provider: 'claude', email: null, active: false, org: null, slot: i + 1, createdAt: new Date().toISOString() });
    }
  }
  save(state);
  const vp = writeVault({ owner: state.owner, total, accounts: state.accounts }, pass);
  console.log('');
  console.log(C.clay + '  ✓ cofre gravado' + C.off + C.dim + '  ' + vp + C.off);
  console.log(C.dim + '  ✓ ' + total + ' slot(s) preparados · alvo do pool: ' + total + ' · nome: ' + (name || 'voce') + C.off);
  console.log(C.dim + '  → gerar e logar ' + total + ' conta(s):  m-todo auto --gen ' + total + ' --parallel 1' + C.off);
  console.log(C.dim + '  → ou rodar depois:                   m-todo rotate --parallel ' + Math.min(total, 4) + C.off);
  console.log('');
  rl.close();
}
main().catch(e => { console.error(e.message); process.exit(1); });
