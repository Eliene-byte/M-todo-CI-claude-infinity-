#!/usr/bin/env node
import { Pool } from '../src/core/pool.js';
import { load, save, log } from '../src/core/state.js';
import { providers } from '../src/core/router.js';
import { runPool, runAccount } from '../src/workers/pool-worker.js';
import { start } from '../src/ui/server.js';
const argv = process.argv.slice(2); const cmd = argv[0];
const flag = (name) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : null; };
function usage() { console.log('m-todo <comando>'); console.log('  init | add --provider claude --email X --magic URL | add --provider codex --api-key KEY [--profile DIR]'); console.log('  remove --id ID | status | rotate [--provider claude] [--parallel 4] | login --id ID | serve [--port 4173] | providers'); }
async function main() {
  switch (cmd) {
    case 'init': { save(load()); console.log('estado em', process.cwd() + '/.m-todo/state.json'); break; }
    case 'add': { const provider = flag('provider'); if (!provider) throw new Error('--provider obrigatorio'); const acc = new Pool().add({ provider, email: flag('email'), magicLink: flag('magic'), apiKey: flag('api-key'), profile: flag('profile') }); console.log(JSON.stringify(acc, null, 2)); break; }
    case 'remove': { new Pool().remove(flag('id')); console.log('removido'); break; }
    case 'providers': { console.log(providers().join('\n')); break; }
    case 'status': { const s = load(); console.log(JSON.stringify({ accounts: s.accounts, cursor: s.cursor, conversation: s.conversation, events: s.events.slice(-10) }, null, 2)); break; }
    case 'login': { const acc = new Pool().get(flag('id')); if (!acc) throw new Error('conta nao encontrada'); console.log(JSON.stringify(await runAccount(acc), null, 2)); break; }
    case 'rotate': { const r = await runPool(flag('provider') || 'claude', Number(flag('parallel') || 4)); const s = load(); log(s, 'rotate', r); save(s); console.log(JSON.stringify(r, null, 2)); break; }
    case 'serve': { start(Number(flag('port') || 4173)); break; }
    default: usage();
  }
}
main().catch(e => { console.error(e.message || e); process.exit(1); });