import { load, save } from './state.js';
import fs from 'node:fs';
import path from 'node:path';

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
  add({ provider, email, magicLink, code, apiKey, profile, authJson, name, proxyBucket = null }) {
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
    if (provider === 'claude') { acc.magicLink = magicLink || null; acc.code = code || null; acc.name = name || null; if (Number.isInteger(proxyBucket)) acc.proxyBucket = proxyBucket; acc.fresh = true; }
    if (provider === 'codex') { acc.apiKey = apiKey || null; acc.profile = profile || null; if (authJson) acc.authJson = authJson; }
    this.state.accounts.push(acc); save(this.state); return acc;
  }
  remove(id) { this.state.accounts = this.state.accounts.filter(a => a.id !== id); save(this.state); }
  get(id) { return this.state.accounts.find(a => a.id === id) || null; }
  readyCount(provider = 'claude') { return this.state.accounts.filter(a => a.provider === provider && a.email).length; }
  emptySlots(provider = 'claude') { return this.state.accounts.filter(a => a.provider === provider && !a.email && a.slot).length; }
  markFailed(id) { for (const a of this.state.accounts) if (a.id === id) { a.active = false; a.failedAt = new Date().toISOString(); } save(this.state); return this.get(id); }
  setName(id, name) { const a = this.get(id); if (a && name) { a.name = name; save(this.state); } return a; }
  markWarmed(id) { const a = this.get(id); if (a) { a.fresh = false; a.warmedAt = new Date().toISOString(); save(this.state); } return a; }
  markActive(id, org) { for (const a of this.state.accounts) a.active = (a.id === id); const acc = this.get(id); if (acc && org) acc.org = org; save(this.state); return acc; }
  byProvider(p) { return this.state.accounts.filter(a => a.provider === p); }
}
