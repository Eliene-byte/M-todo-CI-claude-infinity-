# M-todo · claude-infinity

App de **terminal** para rotacionar contas de agentes (**Claude Web** + **Codex**):
escolha quantas contas e seu nome num wizard, o pool fica num **cofre cifrado**
(AES-256-GCM + scrypt), e a rotacao segue regras **anti-ban**.

## Como usar (experiencia app de terminal)

```bash
node bin/m-todo-wizard.js        # assistente: nome, quantas contas, senha do cofre
node bin/m-todo.js status
node bin/m-todo.js rotate --parallel 4
node bin/m-todo.js serve         # painel web (tema Craude Ultra) em 127.0.0.1:4173
```

**Atalho na Area de Trabalho (Windows):**
```powershell
powershell -ExecutionPolicy Bypass -File ./m-todo-shortcut.ps1
```
Cria **M-todo.lnk** na Area de Trabalho. Duplo clique abre um terminal dedicado
(`m-todo.cmd`) com a janela intitulada **M-todo · claude-infinity** — parece um app,
mas e o terminal.

## Cofre cifrado

```bash
node bin/m-todo.js vault save --pass "sua-senha"   # cifra o pool em .m-todo/vault.json
node bin/m-todo.js vault load --pass "sua-senha"   # confere/decifra
```

- Algoritmo: **AES-256-GCM** (autenticado) + **scrypt** (N=16384, r=8, p=1)
- Arquivo com permissao 0600
- Passphrase nunca e gravada em disco
- O `vault save` leva junto os **cookies/sessao** de cada conta (cifrados); o `vault load` restaura os cookies que faltarem

## Cookies por conta (entra mesmo sem e-mail)

Cada login/ativacao bem-sucedido salva os cookies do `claude.ai` (sessionKey etc.) em
`.m-todo/cookies/<id>.json` (0600). Antes de qualquer login, o M-todo re-injeta esses cookies
no browser e tenta `/chat` + `/api/organizations`: se a sessao ainda valer, a conta entra
**sem depender do e-mail** (mesmo que o inbox pare ou o magic link expire). Se o cookie
expirar, ele renova pelo e-mail normalmente e grava de novo.

```bash
node bin/m-todo.js cookies                 # lista contas e cookies salvos
node bin/m-todo.js vault save --pass S     # cofre cifrado inclui os cookies
```

- **gateway/interceptacao** na rede (WARP/proxy) nao bloqueia mais o fluxo automatico: so avisa e segue.

## Navegador que troca de conta (sem fechar abas) + criacao em segundo plano

- O `auto`/`rotate` usa **um navegador visivel do app** (`.m-todo/profiles/app`): a troca de conta e feita **dentro do proprio navegador** limpando os cookies do claude.ai, injetando o cookie da conta alvo e recarregando `/chat` (5–11s por troca). A aba **nao fecha** e as conversas continuam salvas em cada conta (historico do servidor: ao voltar para a conta, tudo esta la).
- A janela fica aberta ao terminar (`--exit` fecha ao acabar); feche a janela ou Ctrl+C para encerrar.
- A **criacao de contas roda em segundo plano** (browser headless, sem janela atrapalhando) — `--visible` mostra a janela do gerador.
- O alvo do pool agora vai ate **7000 contas** (wizard, `--gen N`, `auto`, `daemon --target N`).
- `daemon start --target 7000` mantem a criacao/ativacao em segundo plano respeitando o teto anti-ban (`rate`, padrao 15/h, max 20/h).

## Criacao 100% automatica

O fluxo `auto` gera contas ate o ALVO do pool e faz login de todas sem clique:

```bash
node bin/m-todo.js auto --gen 20 --parallel 1
```

- e-mail inboxzu -> magic link -> onboarding (sem mudar nome: usa o nome padrao do Claude) -> `/api/organizations` 200 -> **plugin Caveman instalado e ativado** -> janela fecha sozinha
- **sem captcha obrigatorio**: o Claude nao exige mais resolucao; o fluxo nao espera nem pede chave de captcha (o comando `captcha` fica so como legado opcional)
- **Caveman por padrao em toda conta**: adiciona o marketplace `JuliusBrussee/caveman`, espera sincronizar, ativa o plugin e grava a regra `caveman-activate` nas preferencias da conta (todo chat ja responde em modo caveman). Desligue numa rodada com `--no-caveman`.
- **ritmo anti-ban (rapido, mas com teto real)**: cada conta leva ~1 min, mas o `pace` limita a **15 acoes/hora por padrao** (maximo absoluto 20/h, nunca 100/h) com espacamento curto + jitter e janela curta de 8 acoes/10 min. Ajuste com `node bin/m-todo.js rate [H]` ou `--rate H`; para ver o status: `node bin/m-todo.js rate`.
- `node bin/m-todo.js doctor` mostra `pace` e `captcha` (legado)

## Download do Camoucat (pula se ja tem, rapido se falta)

```bash
node bin/m-todo.js camoucat status        # mostra browser + geoip instalados
node bin/m-todo.js camoucat fetch         # nao baixa nada se ja existe; senao baixa rapido
node bin/m-todo.js camoucat fetch --force --conns 16
```

- Se o browser (`camoucat.exe`) e o GeoIP (`.mmdb`) ja estao no cache, o comando retorna em milissegundos e **nao baixa nada**.
- Se falta: baixa em paralelo com Range (16 conexoes), testando espelhos do GitHub (`cdn.gh-proxy.org`, `tvv.tw`, `fastgit.cc`, `gh-proxy.com`, ...) e usando o mais rapido; o link direto fica de reserva. Verifica sha256, extrai e marca o build como ativo.
- Falhou o caminho rapido? Cai no `npx camoucat fetch` oficial.
- Espelhos custom: `set CAMOUCAT_MIRRORS=https://meu-espelho/` (ou `none` para so link direto).

## Anti-detect (Camoucat)

O M-todo usa o **Camoucat** (ex-Camoufox, open-source) como browser anti-detect:
Firefox com fingerprint spoofado em C++ (navigator, screen, WebGL, fonts, audio,
timezone, WebRTC), entrada humanizada (myuri) e perfil persistente por conta.

```bash
npm install camoucat playwright-core
npx camoucat fetch          # baixa o build do browser
node bin/m-todo.js auto --gen 5
```

- provider default: `auto` — usa Camoucat se instalado; senao Chromium (fallback)
- forcar: `set ANTIDETECT=camoucat` (ou `chromium` para o fallback)
- `node bin/m-todo.js doctor` mostra qual browser sera usado
- `disable_coop` ligado: o checkbox do captcha em iframe cross-origin fica clicavel
- `humanize` ligado: mouse/teclado com myuri (movimento e tempo de gente)

Sem garantia de 100%: nenhum anti-detect e invisivel; e reduzir o sinal de automacao
e manter o perfil coerente por conta.

## Cloudflare WARP (egress)

O M-todo usa o **Cloudflare One client (WARP)** como camada de saida — o mesmo MSI
do Craude-ultra (`Cloudflare_WARP_2026.8.2115.0.msi`, servido em
`/installers/cloudflare-warp.msi`).

```bash
node bin/m-todo.js warp status
node bin/m-todo.js warp install --msi Cloudflare_WARP_2026.8.2115.0.msi
node bin/m-todo.js warp connect
```

Metodologia completa: [docs/METODOLOGIA.md](docs/METODOLOGIA.md).

## Anti-ban (src/core/stealth.js)

| regra | valor |
| --- | --- |
| gap minimo entre trocas | 60 s |
| jitter humano | 180-900 ms por acao |
| teto de rotacoes por hora | 6 |
| perfil por conta | 1 user-data-dir persistente (nao troca UA) |
| link | sempre reemitir, nunca reusar |
| uso | round-robin (espalha, nao esgota uma conta) |

O `rotate` consulta `canSwitch()` e `checkRate()` antes de trocar; se estourar, pausa
e diz por que.

## Comandos

```
m-todo wizard | init | add | remove | status | providers | rotate | login
m-todo vault save|load --pass S
m-todo serve [--port 4173]        (qualquer comando aceita --json)
```

## Fluxo validado (10/10 contas)

- **Claude**: sessao = cookie httpOnly; `GET /api/organizations` -> 403
  `account_session_invalid` = caiu; troca = login novo; ciclo logout -> send
  (hCaptcha invisivel) -> magic-link MAIS NOVO -> termos -> onboarding DOM -> /chat.
- **Codex**: `auth.json` (TokenData) ou API key; `codex login status` / `--with-api-key`.

## Limites reais

- send/verify exigem hcaptcha_token do front -> so pela UI (Playwright).
- magic-links expiram em minutos -> sempre reemitir e usar o mais novo.
- conversa pertence a conta/org -> export + rebuild.
- anti-ban e higiene de ritmo/comportamento; nao promete anonimato total.

## Licenca

MIT
