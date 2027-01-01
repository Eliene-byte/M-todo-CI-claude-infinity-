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

## Navegador que troca de conta (sem fechar abas) + criacao em tempo real

- O `auto`/`rotate` usa **um navegador visivel do app** (`.m-todo/profiles/app`): a troca de conta e feita **dentro do proprio navegador** limpando os cookies do claude.ai, injetando o cookie da conta alvo e recarregando `/chat` (5–11s por troca). A aba **nao fecha** e as conversas continuam salvas em cada conta (historico do servidor: ao voltar para a conta, tudo esta la).
- A janela fica aberta ao terminar (`--exit` fecha ao acabar); feche a janela ou Ctrl+C para encerrar.
- A **criacao aparece em tempo real** na janela do Camoucat (da pra acompanhar cada conta) — `--headless` roda em segundo plano, sem janela.
- O alvo do pool agora vai ate **7000 contas** (wizard, `--gen N`, `auto`, `daemon --target N`).
- `daemon start --target 7000` mantem a criacao/ativacao em segundo plano respeitando o teto anti-ban (`rate`, padrao 15/h, max 20/h).

## API local (claude.ai web como API) — `m-todo api`

Transforma as contas do pool em uma API local compativel com OpenAI e Anthropic, sem chave oficial:

```bash
node bin/m-todo.js api start            # sobe em segundo plano em http://127.0.0.1:8787
node bin/m-todo.js api status | log | stop
```

- `POST /v1/chat/completions` (OpenAI) e `POST /v1/messages` (Anthropic) · `GET /v1/models` · `GET /health` · `GET /ask?q=...`
- `base_url = http://127.0.0.1:8787` (ou `/v1` no SDK OpenAI) · `api_key = qualquer valor` · `model = claude-web`
- Usa as contas com cookie do pool num Camoucat headless (perfil `app-api`); **rotaciona sozinho**: limite/429 ->
  marca a conta como esgotada (geladeira) e tenta a proxima; cookie invalido -> marca `bad` e pula.
- Le os cookies de `.m-todo/cookies` (rode `gen`/`login`/`farm` antes). CORS liberado. Latencia ~15-25s (navegador real).

## Conversas salvas + Discord + barra de progresso

- **Conversas das contas (inclusive antigas)**: `src/core/conversations.js` le a lista de conversas da conta
  pela API no contexto dela e grava em `.m-todo/conversations/<id>.json` (merge — nunca perde conversa
  antiga). Roda sozinho a cada login/troca no navegador; manual: `node bin/m-todo.js conversas sync [--id ID]`
  e `node bin/m-todo.js conversas list`.
- **Discord (nuvem)**: `src/core/cloudstore.js` guarda TUDO (contas + cookies + conversas) num backup
  `m-todo-backup.json` no canal do bot. O `cloud setup` gera o link OAuth **no terminal e COPIA para a
  area de transferencia** antes de qualquer automacao (abra no navegador e autorize). Depois:
  `node bin/m-todo.js cloud setup --client-id SEU_ID` → autorize → `cloud setup --token TOKEN --channel CH_ID`
  → `cloud push` / `cloud pull`. O `runAccount` faz `syncCloud` automatico apos cada conta (local sempre;
  Discord se configurado). `cloud pull` restaura contas, cookies e conversas noutra maquina — a ultima
  conta ativa e as conversas dela vem junto.
- **Barra de progresso com %**: `src/core/progress.js` (`[██████░░░░░░░░░░░░░░] 45% 9/20`). Aparece no
  `gen`/`auto`/`loop`/`daemon` (contas da onda) e o `MTODO-SETUP.bat` v30 mostra a barra com porcentagem
  em TODAS as etapas antes de usar.
- **Nada em segundo plano**: `gen`/`auto`/`loop`/`daemon` abrem a janela visivel por padrao (criacao e
  ativacao a vista). `--headless` continua existindo para quem quiser esconder.

## Rotacao automatica: esgotou a conta -> proxima; esgotou todas -> cria mais

- `node bin/m-todo.js loop` (ou `daemon start`, que usa o mesmo roteador) roda o ciclo infinito:
  1. usa as contas **disponiveis** (pula as que esgotaram);
  2. quando uma conta **esgota o uso** (limite do Claude), ela e detectada (`src/core/usage.js`:
     texto de limite no DOM + 429/403 + API de uso) e marcada `exhausted` (geladeira de 4h30) —
     na proxima volta o roteador pega a proxima conta;
  3. quando **todas** as contas esgotaram/indisponiveis, o roteador **cria mais contas** (respeitando
     o teto anti-ban do `pace`) e volta a rotacionar.
- `m-todo status` / `/api/state` mostram `exhausted`/`exhaustedUntil`/`exhaustedReason` por conta;
  `state.json` ganha `target` como alvo do pool (o roteador gera ate o alvo ou pelo menos +1 quando
  zera).
- Flags do `loop`: `--parallel N`, `--target N`, `--headless`, `--once` (uma rodada e sai),
  `--interval S` (pausa entre rodadas), `--no-caveman`. `Ctrl+C` para o laco.

## Modo turbo 80/h com proxies (anti-ban por IP)

O gargalo real do rate-limit e o **IP**. Com um IP so o teto seguro e 15/h (max 20/h). Com uma
lista de proxies, cada conta usa um proxy fixo (bucket guardado no pool) e o teto vira **por IP**:

- cada IP: **padrao 12/h, maximo 15/h**, janela curta (metade do cap por IP a cada 10 min) e
  espacamento minimo com jitter ±15% (ex.: 14/h por IP = ~39s entre contas daquele IP);
- teto global = `N_proxies * 15/h` → **6 proxies ja sustentam 80/h** (7+ da folga);
- a geracao em segundo plano abre um browser headless por IP (`.m-todo/profiles/gen-p<bucket>`)
  e escolhe o IP com vaga mais cedo; o login/ativacao usa o mesmo proxy da conta (geracao e login
  saem pelo mesmo IP);
- proxy por conta + fingerprint Camoucat por perfil + WebRTC sem vazamento de UDP no Chromium.

**Ritmo maximo por minuto**: `node bin/m-todo.js max` (ou `max N` / `--per-min N`) poe no
maximo permitido para os proxies que voce tem — o teto duro e **15/h por IP** (1 conta a cada ~4 min
por IP), entao `N proxies × 15/h` = `N/4` contas/min. Sem proxy = 0.33/min (20/h). Pedir mais que
isso e' clampado com aviso; para "+" contas/min a unica alavanca real e' mais proxies (ex.: 12
proxies -> 3/min, 24 proxies -> 6/min), com 1 conta por IP por vez.

```bash
# 1) coloque seus proxies (1 por linha: http://user:pass@host:port, socks5://... ou host:port:user:pass)
node bin/m-todo.js proxies add --file proxies.txt
node bin/m-todo.js proxies status
# 2) ligue o turbo (80/h com 6+ proxies; sem proxy ele avisa e trava em 20/h)
node bin/m-todo.js turbo 80
# 3) rode a geracao/ativacao (ex.: 80 contas)
node bin/m-todo.js gen 80
# ou continua:  node bin/m-todo.js daemon start --target 7000 --interval 10
```

**Anti-ban extra (pra empurrar o risco pra baixo)**
- **Geo/locale por proxy**: `node bin/m-todo.js proxies geo` detecta o pais de cada proxy e grava
  `.m-todo/proxies-geo.json`; o Camoucat/Chromium abre com `locale` + `timezone` do pais do proxy
  (ex.: proxy US -> `en-US` + `America/New_York`), em vez de `pt-BR` fixo. Sem isso, IP US falando
  pt-BR ja e sinal. Paises de repente sem entrada no mapa caem em `en-US`.
- **Detector de proxy queimado**: bucket cuja conta toma 403/recusa/bloqueio do Claude entra em
  **geladeira 3h** (reincidencia: 12h) e sai da rotacao de novos disparos (o `paceWait` pula ele);
  sucesso reaviva (`proxies status` mostra `issued`, `banned`, `cooling`). Se todos estiverem em
  cooldown, o sistema volta a usar todos (melhor que travar).
- **Aquecimento de conta nova**: conta recem-gerada (`fresh`) faz um passeio curto no claude.ai
  (home + /new, com pausas aleatorias) antes do login por e-mail no primeiro uso; depois vira
  cookie de sessao e o login seguinte e cookie-first.
- **Rate mais conservador**: com proxies o `turbo 50` com 6 proxies = ~8/h por IP; `turbo 80` = 14/h
  por IP. Pra mirar risco baixo, prefira 10/h/IP (ex.: `turbo 60` com 6) e proxies residenciais
  de ASNs/provedores diferentes (nao 6 do mesmo pool).
- **Rajada inicial**: com proxies, o `gen` dispara **1 vaga por IP livre em paralelo** logo de cara
  (6 proxies = 6 contas geradas em ~15-20s) e depois segue no ritmo normal; cada IP continua <= 15/h.
- **Jitter gaussiano** (±20%, pico no centro) no espacamento entre contas — parece mais organico que
  um range fixo.
- **Diversidade de proxy**: `proxies status` mostra `diversity.providers` e avisa quando os proxies
  sao todos do mesmo provedor (o Cloudflare pode agrupar por ASN — 6 do mesmo pool nao valem 6 IPs).
- **Dominios de e-mail**: `node bin/m-todo.js domains` mostra os 4 do inboxzu; `domains add meu.com`
  adiciona dominios extras para diversificar (e o `gen` troca de dominio se o Claude recusar um).

**Transparencia**: nao existe "100% anti-ban garantido" nem "3% garantido" — nenhuma ferramenta pode
prometer um numero exato contra o Claude/Cloudflare. O que o turbo faz e diluir o sinal (IP diferente
por conta, fingerprint por perfil, locale/timezone do pais do proxy, jitter, teto por IP, geladeira
de proxy queimado, aquecimento, cookie-first). Com 6+ proxies residenciais bons o risco cai muito;
com proxy datacenter/ruim ou IP unico, o risco continua alto.
Use `node bin/m-todo.js rate` para ver o uso por bucket/IP (`buckets`) e `--rate N` para ajustar.

## Criacao 100% automatica

O fluxo `auto` gera contas ate o ALVO do pool e faz login de todas sem clique:

```bash
node bin/m-todo.js auto --gen 20 --parallel 1
```

- e-mail inboxzu -> magic link -> onboarding (sem mudar nome: usa o nome padrao do Claude) -> `/api/organizations` 200 -> **plugin Caveman instalado e ativado** -> janela fecha sozinha
- **sem captcha obrigatorio**: o Claude nao exige mais resolucao; o fluxo nao espera nem pede chave de captcha (o comando `captcha` fica so como legado opcional)
- **Caveman por padrao em toda conta**: adiciona o marketplace `JuliusBrussee/caveman`, espera sincronizar, ativa o plugin e grava a regra `caveman-activate` nas preferencias da conta (todo chat ja responde em modo caveman). Desligue numa rodada com `--no-caveman`.
- **ritmo anti-ban (rapido, mas com teto real)**: cada conta leva ~1 min, mas o `pace` limita a **15 acoes/hora por padrao** em um IP so (max 20/h) com espacamento curto + jitter e janela curta; com proxies o teto e **por IP** (max 15/h por IP) e o global vira `N_proxies * 15/h` (6 proxies = 80/h no modo turbo — veja abaixo). Ajuste com `node bin/m-todo.js rate [H]`, `turbo [H]` ou `--rate H`; status: `node bin/m-todo.js rate`.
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
