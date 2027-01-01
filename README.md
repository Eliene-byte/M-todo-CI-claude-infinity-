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
O proprio `M-TODO.bat` cria o atalho `M-todo.bat` na Area de Trabalho durante a instalacao
(sem PowerShell: usa apenas cmd, curl, certutil e tar do Windows).