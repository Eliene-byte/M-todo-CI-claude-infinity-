import { load, save } from './state.js';
import fs from 'node:fs';
import path from 'node:path';

// tempo padrao de "geladeira" de uma conta esgotada (limite de 5h normalmente volta antes; usa 4h30)
export const DEFAULT_EXHAUST_COOLDOWN_MS = 4.5 * 3600 * 1000;

// perfil de geracao tocou o claude.ai nas ultimas 24h? => conta recem-criada = aquecer no 1o login
export function wasRecentlyGenerated() {
  try {
    const f = path.join(process.cwd(), '.m-todo', 'profiles', 'gen', 'lock');
    return (Date.now() - fs.statSync(f).mtimeMs) < 24 * 3600 * 1000;
  } catch { return false; }
}
export class Pool {
  constructor() { this.state = load(); }
  get accounts() { return this.state.accounts; }
  add({ provider, email, magicLink, code, apiKey, profile, authJson, name, proxyBucket = null, waveId = null }) {
    // onda atual: contas novas recebem o waveId para o alvo contar SO as contas desta onda (antigas ignoradas)
    const wid = waveId || (this.state.wave && this.state.wave.id) || null;
    if (provider === 'claude') {
      if (!email) throw new Error('conta claude precisa de email');
      const dupe = this.state.accounts.some(a => a.provider === 'claude' && a.email && a.email === email);
      if (dupe) throw new Error('conta duplicada: ' + email);
      // preenche o primeiro slot vazio do wizard antes de criar conta nova
      const slot = this.state.accounts.find(a => a.provider === 'claude' && !a.email && a.slot);
      if (slot) {
        slot.email = email;
        slot.name = name || slot.name || null;
        slot.magicLink = magicLink || null;
        slot.code = code || null;
        slot.active = false;
        slot.org = null;
        if (Number.isInteger(proxyBucket)) slot.proxyBucket = proxyBucket;
        if (wid) slot.waveId = wid;
        slot.failedAt = null;
        slot.createdAt = new Date().toISOString();
        slot.fresh = true;   // conta nova: aquecer no primeiro login
        save(this.state);
        return slot;
      }
    }
    const id = provider + ':' + (email || profile || Math.random().toString(36).slice(2, 8));
    if (this.state.accounts.some(a => a.id === id)) throw new Error('conta duplicada: ' + id);
    const acc = { id, provider, email: email || null, active: false, org: null, createdAt: new Date().toISOString() };
    if (wid) acc.waveId = wid;
    if (provider === 'claude') { acc.magicLink = magicLink || null; acc.code = code || null; acc.name = name || null; if (Number.isInteger(proxyBucket)) acc.proxyBucket = proxyBucket; acc.fresh = true; }
    if (provider === 'codex') { acc.apiKey = apiKey || null; acc.profile = profile || null; if (authJson) acc.authJson = authJson; }
    this.state.accounts.push(acc); save(this.state); return acc;
  }
  // ---- ondas (waves): cada rodada de criacao tem seu id; o alvo conta so as contas da onda atual ----
  currentWave() { return this.state.wave || null; }
  startWave(target) {
    const id = 'w' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
    this.state.wave = { id, target: Math.max(1, parseInt(target, 10) || 1), startedAt: new Date().toISOString() };
    save(this.state);
    return this.state.wave;
  }
  waveAccounts(waveId, provider = 'claude') {
    if (!waveId) return [];
    return this.state.accounts.filter(a => a.provider === provider && a.email && a.waveId === waveId);
  }
  waveCount(waveId, provider = 'claude') { return this.waveAccounts(waveId, provider).length; }
  remove(id) { this.state.accounts = this.state.accounts.filter(a => a.id !== id); save(this.state); }
  get(id) { return this.state.accounts.find(a => a.id === id) || null; }
  readyCount(provider = 'claude') { return this.state.accounts.filter(a => a.provider === provider && a.email).length; }
  emptySlots(provider = 'claude') { return this.state.accounts.filter(a => a.provider === provider && !a.email && a.slot).length; }
  markFailed(id, { soft = false, reason = '' } = {}) {
    const now = Date.now();
    for (const a of this.state.accounts) {
      if (a.id !== id) continue;
      a.active = false;
      // transitório (rede/timeout/contexto): guarda o motivo e marca fallCount; NÃO fecha a conta de vez
      a.failedAt = new Date().toISOString();
      a.lastFailReason = String(reason || '').slice(0, 200);
      a.failCount = (a.failCount || 0) + 1;
      if (soft) { a.lastSoftFailAt = new Date(now).toISOString(); }
      // 3 falhas seguidas -> a conta fica fora da rotacao por 15 min (não perde o cookie nem o historico)
      if (a.failCount >= 3) { a.coolUntil = new Date(now + 15 * 60 * 1000).toISOString(); a.failCount = 0; }
    }
    save(this.state); return this.get(id);
  }
  markBanned(id, reason = 'banido') { for (const a of this.state.accounts) if (a.id === id) { a.banned = true; a.bannedAt = new Date().toISOString(); a.banReason = String(reason || '').slice(0, 200); a.active = false; } save(this.state); return this.get(id); }
  markOk(id) { const a = this.get(id); if (a) { a.failCount = 0; a.coolUntil = null; a.lastFailReason = null; save(this.state); } return a; }
  /** Marca a conta como ESGOTADA (limite de uso do Claude). Ela sai da rotacao; volta apos `until` (ou manual). */
  markExhausted(id, reason = 'limite', cooldownMs = DEFAULT_EXHAUST_COOLDOWN_MS) {
    const until = new Date(Date.now() + cooldownMs).toISOString();
    for (const a of this.state.accounts) if (a.id === id) { a.exhausted = true; a.exhaustedAt = new Date().toISOString(); a.exhaustedUntil = until; a.exhaustedReason = String(reason || '').slice(0, 160); a.active = false; }
    save(this.state); return this.get(id);
  }
  /** Contas disponiveis para uso (nao esgotadas/em cooldown). Com waveId: so contas daquela onda. */
  available(provider = 'claude', { waveId = null } = {}) {
    const now = Date.now();
    return this.state.accounts.filter(a => a.provider === provider && a.email && !a.banned
      && (!waveId || a.waveId === waveId)
      && (!a.exhausted || (a.exhaustedUntil && Date.parse(a.exhaustedUntil) <= now))
      && !(a.coolUntil && Date.parse(a.coolUntil) > now));
  }
  /** Contas esgotadas (aguardando esfriar). Com waveId: so contas daquela onda. */
  exhaustedAccounts(provider = 'claude', { waveId = null } = {}) {
    const now = Date.now();
    return this.state.accounts.filter(a => a.provider === provider && a.email
      && (!waveId || a.waveId === waveId)
      && a.exhausted && (!a.exhaustedUntil || Date.parse(a.exhaustedUntil) > now));
  }
  /** Todos (ou uma provider) esgotados/as? */
  allExhausted(provider = 'claude') {
    const total = this.state.accounts.filter(a => a.provider === provider && a.email);
    if (!total.length) return true;
    const avail = this.available(provider);
    return avail.length === 0;
  }
  setName(id, name) { const a = this.get(id); if (a && name) { a.name = name; save(this.state); } return a; }
  markWarmed(id) { const a = this.get(id); if (a) { a.fresh = false; a.warmedAt = new Date().toISOString(); save(this.state); } return a; }
  markActive(id, org) { for (const a of this.state.accounts) a.active = (a.id === id); const acc = this.get(id); if (acc && org) acc.org = org; save(this.state); return acc; }
  byProvider(p) { return this.state.accounts.filter(a => a.provider === p); }
}
