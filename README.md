# M-todo-ci · claude-infinity

Orquestracao de contas de agentes (Claude Web + Codex): rotacao automatica, retomada de conversa, multi-perfil, CLI e painel web no tema Craude Ultra.

## Instalar
npm install
npx playwright install chromium

## Uso
m-todo init
m-todo add --provider claude --email x@y --magic "https://claude.ai/magic-link#..."
m-todo add --provider codex --api-key sk-... [--profile DIR]
m-todo login --id claude:x@y
m-todo rotate [--provider claude] [--parallel 4]
m-todo status
m-todo serve   # http://127.0.0.1:4173 (UI tema Craude Ultra)

## Interface
Janela 408 px quadrada, tema escuro do Claude, marca vetorizada, chuva de estrelas em canvas, mostrador de contas ativas, lista do pool, toggle pausar/ativar (grayscale quando pausado).

## Fluxo validado (10/10 contas)
- Claude: cookie httpOnly; GET /api/organizations -> 403 account_session_invalid = caiu; troca = login novo.
- Codex: auth.json (TokenData) ou API key; codex login status / --with-api-key.

## Limites
- send/verify exigem hcaptcha_token do front -> so pela UI (Playwright).
- magic-links expiram em minutos -> sempre reemitir e usar o mais novo.
- conversa pertence a conta/org -> export + rebuild.

## Licenca
MIT
