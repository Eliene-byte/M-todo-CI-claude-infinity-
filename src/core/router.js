import * as claude from '../connectors/claude.js';
import * as codex from '../connectors/codex.js';
const connectors = { claude, codex };
export function getConnector(provider) { const c = connectors[provider]; if (!c) throw new Error('provider desconhecido: ' + provider + ' (use: ' + Object.keys(connectors).join(', ') + ')'); return c; }
export function providers() { return Object.keys(connectors); }
export function register(name, connector) { connectors[name] = connector; }