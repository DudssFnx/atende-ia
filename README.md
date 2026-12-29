# Atende IA — Assistente de WhatsApp com agendamento real

Projeto de portfólio de **Eduardo Barbosa**: um assistente de IA que atende no
WhatsApp, responde só a partir da base de conhecimento do negócio (RAG) e
**agenda de verdade** — quem valida data, horário, limite e sobreposição é o
servidor, nunca o modelo.

A demo usa a **ESSENZA Estética** (negócio fictício) e reaproveita suas
regras: aberto 9h–19h, domingo fechado, janela de 14 dias, grade de 30 min,
protocolo `ESZ-XXXX` único, máx. 3 agendamentos ativos por telefone/dia,
cancelamento com telefone + protocolo + motivo.

## Como rodar

```bash
npm install
npm run build      # compila TypeScript -> dist/
npm start          # http://localhost:3000  (simulador na raiz)
# ou, em desenvolvimento:
npm run dev
npm test           # testes das regras de agendamento
```

Sem nenhuma chave, o projeto roda em **modo demonstração determinístico**:
um roteador local por intenções (preço, horários, agendar, cancelar, meus
agendamentos, humano) que chama **as mesmas tools** do modo Gemini. Custo zero.

## Ligando o Gemini real (gratuito)

1. Abra o [Google AI Studio](https://aistudio.google.com/apikey) e crie uma
   API key (plano gratuito).
2. Copie `.env.example` para `.env` e preencha `GEMINI_API_KEY=...`
   (ou exporte a variável no ambiente).
3. Reinicie o servidor. `GET /api/health` passa a responder `"mode": "gemini"`.

O adaptador (`src/gemini.ts`) usa `fetch` direto na API
`generateContent` — sem SDK — declara as 4 tools e executa o loop de
function calling. Se a API falhar, ele cai para o modo demonstração e avisa.

## Arquitetura

```
public/simulator.html   Simulador web estilo WhatsApp (Fase 1)
        │  POST /api/chat
WhatsApp do cliente     POST /webhook/whatsapp (Fase 2, Cloud API da Meta)
        │  conversa = wa:{telefone}
src/server.ts           Fastify: /api/chat, /webhook/whatsapp, /api/health,
                        /api/catalog, estáticos
src/whatsapp.ts         Cliente da Graph API + parse do webhook + dedup
                        por wamid + validação de assinatura (HMAC)
src/gemini.ts           System prompt anti-invenção + loop de function calling
                        (ou roteador local determinístico, sem chave)
src/tools.ts            4 tools no formato Gemini + dispatcher que valida tudo
src/booking.ts          Store em memória com TODAS as regras ESSENZA (servidor)
src/knowledge.ts        Chunks derivados só do catálogo/regras + busca local
                        por palavras-chave (fallback) + interface de embeddings
src/catalog.ts          Catálogo ESSENZA — fonte única de verdade
```

**Um backend, dois canais:** o simulador web e o WhatsApp de verdade
chamam o mesmo `chat()` — mesma base, mesmas tools, mesmas regras.

**Tools:** `consultar_horarios_livres`, `criar_agendamento`,
`buscar_meus_agendamentos`, `cancelar_agendamento`.

**Anti-invenção:** o system prompt manda responder só da base; o que não
está na base (endereço, política de cancelamento etc. — não inventamos
nenhum) vira **handoff para humano**.

## Endpoints

- `GET /` — simulador de chat
- `GET /api/health` — status e modo atual (`gemini` | `demo`)
- `GET /api/catalog` — tratamentos e profissionais
- `POST /api/chat` — `{ conversationId, message, phone?, name? }` →
  `{ reply, mode, handoff, toolsUsed[] }` (o simulador mostra um selo a
  cada tool executada)
- `GET /webhook/whatsapp` — verificação do webhook da Meta (Fase 2)
- `POST /webhook/whatsapp` — recebe mensagens da Meta (Fase 2)

## Fase 2 — WhatsApp de verdade (Cloud API da Meta)

O mesmo backend atende o WhatsApp oficial. Fluxo: a Meta chama o webhook
→ o servidor responde 200 na hora → cada mensagem de texto vira a conversa
`wa:{telefone}` no mesmo cérebro da Fase 1 → a resposta volta pela Graph
API. Mensagens repetidas (a Meta reenvia webhooks) são ignoradas por
`wamid`, e `statuses` (entregue/lido) são descartados no parse.

**Variáveis** (todas no `.env.example`):

| Variável | Para quê |
| --- | --- |
| `WHATSAPP_VERIFY_TOKEN` | Você inventa; a Meta usa para verificar o webhook no GET |
| `WHATSAPP_TOKEN` | Token da Cloud API (o temporário do painel dura ~24h) |
| `WHATSAPP_PHONE_NUMBER_ID` | ID do número de teste da Meta |
| `WHATSAPP_APP_SECRET` | Opcional: com ele, cada POST é validado pelo header `X-Hub-Signature-256` (HMAC do corpo cru) |

**Modo seco (dry-run):** sem `WHATSAPP_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID`,
o envio não chama a Graph API — só registra no log
`[whatsapp:dry-run] enviaria para ...` e guarda a mensagem na caixa de
saída em memória. É assim que a Fase 2 é testada localmente, sem conta Meta.

**Testar local simulando a Meta:**

```bash
WHATSAPP_VERIFY_TOKEN=segredo-teste npm start

# 1) verificação do webhook (token certo -> 200 + challenge; errado -> 403)
curl "http://localhost:3000/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=segredo-teste&hub.challenge=CHALLENGE_123"

# 2) mensagem chegando (payload realista da Meta)
curl -X POST http://localhost:3000/webhook/whatsapp \
  -H "Content-Type: application/json" \
  -d '{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"987654321098765"},"contacts":[{"profile":{"name":"Teste"},"wa_id":"5511999998888"}],"messages":[{"from":"5511999998888","id":"wamid.T1","timestamp":"1735488000","type":"text","text":{"body":"Quanto custa limpeza de pele?"}}]}}]}]}'
# -> HTTP 200 {"ok":true} e, no log do servidor, a resposta em dry-run:
# [whatsapp:dry-run] enviaria para 5511999998888: Limpeza de pele profunda: ... R$ 180,00 ...
```

**Deploy:** há `Dockerfile` + `railway.json` na raiz. O servidor lê a
`PORT` do ambiente. Depois de publicar, Eduardo segue o passo a passo da
conta Meta em `guia-meta-whatsapp.md` (nos documentos do projeto).

## Verificação

Veja [VERIFICACAO.md](./VERIFICACAO.md): resultado real dos testes e do
fluxo completo via curl (preço → horários → agendar → buscar → cancelar)
em modo demonstração.

## Roadmap

- **Fase 1:** backend + base local + 4 tools + simulador web. ✅ testada
- **Fase 2 (esta):** WhatsApp Cloud API oficial (Meta) — mesmo backend, webhook, número de teste. ✅ código testado em dry-run; falta a conta Meta do Eduardo e o deploy público para o teste ao vivo
- **Fase 3:** painel do dono (conversas, handoff, métricas) + n8n (lembrete 24h, follow-up)
- **Fase 4:** case no portfólio, README público e deploy (Supabase + pgvector substituindo o store em memória e a busca local)

## Pendente

- Conta Meta do Eduardo + deploy público para ligar o WhatsApp ao vivo (guia pronto: `guia-meta-whatsapp.md`)
- Nome final do produto (nome de trabalho: Atende IA)
