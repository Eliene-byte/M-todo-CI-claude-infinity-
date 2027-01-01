# M-todo · claude-infinity

App de **terminal** para rotacionar contas de agentes (**Claude Web** + **Codex**):
escolha quantas contas e seu nome num wizard, o pool fica num **cofre cifrado**
(AES-256-GCM + scrypt), e a rotacao segue regras **anti-ban**.

## FARM automatico (10 contas a cada 30s, no terminal atual, sem PowerShell)

```bash
node bin/m-todo.js farm start        # roda NO terminal atual: logs e barra de progresso ao vivo (terminal nao fecha)
node bin/m-todo.js farm status | log | stop
node bin/m-todo.js farm rate --batch 10 --window 30   # ritmo (padrao: 10 contas novas a cada 30s)
```

- **Sem PowerShell**: o farm nao usa PowerShell em nenhum ponto e nao abre janela de console do sistema;
  fica no proprio terminal (`cmd`) ou, com `--detach`, numa janela propria do node (`node.exe`).
- **Nao pergunta quantidade** e nao tem alvo: cada ciclo cria uma **leva nova** (`newWave`) de `batch` contas
  e a ativa em seguida; a janela de 30s e respeitada entre ciclos.
- A automacao roda numa **aba de trabalho**; a aba do **chat** fica sempre intocada (max 2 abas: chat + criacao).
- O **pace anti-ban** continua mandando no ritmo real (15/h sem proxy; com `proxies rotate on` + gateway vira
  `max 10000` e o teto do gateway). Sem proxy, a criacao e limitada pelo teto de 1 IP.

## Como usar (experiencia app de terminal)

```bash
node bin/m-todo-wizard.js        # assistente: nome, quantas contas, senha do cofre
node bin/m-todo.js status
node bin/m-todo.js rotate --parallel 4
node bin/m-todo.js serve         # painel web (tema Craude Ultra) em 127.0.0.1:4173
```

**Atalho na Area de Trabalho (Windows):**
O proprio `M-TODO.bat` cria o atalho `M-todo.bat` na Area de Trabalho durante a instalacao
(sem PowerShell: usa apenas cmd, curl, certutil e tar do Windows).