import fs from 'node:fs'; import path from 'node:path';
const DIR = path.resolve(process.cwd(), '.m-todo'); const STATE_FILE = path.join(DIR, 'state.json');
export function statePath() { return STATE_FILE; }
export function defaultState() { return { version: 1, createdAt: new Date().toISOString(), accounts: [], cursor: 0, conversation: null, events: [] }; }
export function load() { try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return defaultState(); } }
export function save(s) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); return s; }
export function log(s, type, data) { s.events = s.events || []; s.events.push({ t: Date.now(), type, data }); s.events = s.events.slice(-200); return s; }
export function nextAccount(s, provider) { const pool = s.accounts.filter(a => a.provider === provider); if (!pool.length) return null; for (let i = 0; i < pool.length; i++) { const acc = pool[(s.cursor + i) % pool.length]; s.cursor = (s.cursor + i + 1) % pool.length; return acc; } return null; }