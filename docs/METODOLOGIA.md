# Metodologia à prova de falha (resilience)

O princípio: **nenhuma conta é ponto único de falha e nenhuma rota é permanente.**
Se uma camada cai, a próxima segura sem intervenção.

## Camadas (de baixo pra cima)

| # | camada | o que faz quando falha |
|---|--------|------------------------|
| 1 | **Rota de saída (Cloudflare WARP)** | troca de egress; se o IP atual for bloqueado, outro caminho |
| 2 | **Conta (pool Claude/Codex)** | sessão inválida = login na próxima conta do pool |
| 3 | **Retry com backoff+jitter** | erro transitório não derruba: tenta de novo com intervalo crescente |
| 4 | **Circuit breaker** | após N falhas seguidas, abre o circuito e pausa (evita ban por rajada) |
| 5 | **Round-robin de uso** | espalha chamadas: nenhuma conta esgota sozinha |
| 6 | **Cofre cifrado** | credenciais nunca em claro; perde senha = perde cofre, não vaza |
| 7 | **Rate guard anti-ban** | gap mínimo entre trocas, teto por hora, jitter humano |

## Regras que compõem o método

1. **Sempre reemitir o link** (nunca reusar) — link velho = falha garantida.
2. **Troca só com gap** (60 s) e jitter — rajada é o que dispara ban.
3. **Backoff exponencial** (400ms → 30s) com jitter entre tentativas.
4. **Circuit breaker**: 3 falhas seguidas → abre 60 s; enquanto aberto, não ataca.
5. **Rotaciona rota em 403/429/5xx** — não insiste na mesma.
6. **Fallback de egress**: WARP ligado quando há bloqueio de IP; desligado quando não precisa.
7. **Perfil persistente por conta** — fingerprint estável (não trocar UA a cada troca).
8. **Observabilidade**: `/api/resilience` e eventos mostram estado do circuito e das camadas.

## O que "quase impossível de parar" significa de verdade

- **Falha de conta** não para o serviço (próxima conta do pool assume).
- **Falha de rede/IP** não para (WARP e fallback de rota).
- **Falha transitória** não para (retry + backoff + breaker).
- **Cada falha é observável** e registrada — o método não é cego.
- **O que ainda pode parar**: política da plataforma (captcha/limite de login do
  provedor) e a validade dos links — nenhum software resolve isso; o método
  reduz o tempo exposto e espalha o risco, não promete imortalidade.

## Como rodar

```bash
node bin/m-todo.js warp status      # detecta o WARP (Cloudflare One client)
node bin/m-todo.js warp install     # instala o MSI (precisa admin)
node bin/m-todo.js warp connect     # liga a rota
node bin/m-todo.js resilience       # estado do circuit breaker + policy
```
