import { load, save } from './state.js';
export class Pool {
  constructor() { this.state = load(); }
  get accounts() { return this.state.accounts; }
  add({ provider, email, magicLink, apiKey, profile, authJson }) {
    const id = provider + ':' + (email || profile || Math.random().toString(36).slice(2, 8));
    if (this.state.accounts.some(a => a.id === id)) throw new Error('conta duplicada: ' + id);
    const acc = { id, provider, email: email || null, active: false, org: null, createdAt: new Date().toISOString() };
    if (provider === 'claude') acc.magicLink = magicLink || null;
    if (provider === 'codex') { acc.apiKey = apiKey || null; acc.profile = profile || null; if (authJson) acc.authJson = authJson; }
    this.state.accounts.push(acc); save(this.state); return acc;
  }
  remove(id) { this.state.accounts = this.state.accounts.filter(a => a.id !== id); save(this.state); }
  get(id) { return this.state.accounts.find(a => a.id === id) || null; }
  markFailed(id) { for (const a of this.state.accounts) if (a.id === id) { a.active = false; a.failedAt = new Date().toISOString(); } save(this.state); return this.get(id); }
  markActive(id, org) { for (const a of this.state.accounts) a.active = (a.id === id); const acc = this.get(id); if (acc && org) acc.org = org; save(this.state); return acc; }
  byProvider(p) { return this.state.accounts.filter(a => a.provider === p); }
}