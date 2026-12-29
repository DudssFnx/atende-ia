# Verificação — Fase 1 (2026-12-29)

Ambiente: Node v24.22.1, sem `GEMINI_API_KEY` (modo demonstração determinístico).

## Build
`npm run build` (tsc) — **sem erros**. Saída em `dist/` (server.js, gemini.js, tools.js, booking.js, knowledge.js, catalog.js).

## Testes — `npm test` (node:test via tsx)
**11 testes, 11 passaram, 0 falhas.** Cobertura das regras ESSENZA em `test/booking.test.ts`:
- grade de 30 min (09:15 rejeitado)
- domingo fechado (consultar e agendar)
- horário passado / fora do expediente nos slots de hoje
- fora da janela de 14 dias
- sobreposição por profissional respeitando a duração (09:30 conflita com limpeza 09:00–10:00; 10:00 livre; outra profissional não conflita)
- tratamento precisa terminar até às 19h (limpeza 18:30 rejeitada; sobrancelhas 30 min 18:30 ok)
- máx. 3 agendamentos ativos por telefone/dia (4º rejeitado; outro dia ok)
- protocolo único no formato `ESZ-XXXX` (8 criados sem repetição)
- cancelamento exige telefone + protocolo + motivo, telefone errado é rejeitado e a vaga é liberada
- profissional que não realiza o tratamento é rejeitada (Sofia × peeling)
- seed demonstrativo ocupa horários e está rotulado (`origin: seed_demo`)

## Servidor + fluxo completo via curl (POST /api/chat, conversa única)
Servidor em `node dist/server.js` (porta 3000). `GET /api/health` →
`{"ok":true,"service":"atende-ia","mode":"demo",...}` · `GET /` (simulador) → HTTP 200.

Fluxo real executado em 2026-12-29 (amanhã = 2026-12-30):

1. **Preço** — "Quanto custa limpeza de pele?" →
   "Limpeza de pele profunda: dura 60 minutos e custa R$ 180,00. Extração, esfoliação e máscara calmante. Profissionais que realizam: Marina, Camila."
2. **Horários** — "Quais os horários livres para limpeza de pele amanhã?" → tool `consultar_horarios_livres`; Marina a partir das 10:00 (09:00 ocupado pelo seed demonstrativo), Camila a partir das 09:00.
3. **Agendar** — "Quero agendar limpeza de pele amanhã às 10:00" → tools `consultar_horarios_livres` + `criar_agendamento` → **confirmado, protocolo ESZ-M1HI**, Marina, 2026-12-30 10:00.
4. **Buscar** — "Meus agendamentos" → tool `buscar_meus_agendamentos` listou o agendamento com o protocolo.
5. **Cancelar** — "Quero cancelar o agendamento ESZ-M1HI" → assistente pediu o motivo; com "Imprevisto no trabalho" → tool `cancelar_agendamento` → cancelado.
6. **Conferir** — "Meus agendamentos" → nenhum ativo (vaga liberada).
7. **Anti-invenção** — "Qual o endereço da clínica?" → endereço não está na base → `handoff: true`, sem inventar resposta.

> O protocolo é gerado aleatoriamente a cada execução; o valor acima é o da corrida registrada.

## Pendente
- Chave gratuita do Gemini (AI Studio) para ligar o modo `gemini` real — o adaptador e o loop de function calling já estão implementados e o fallback foi exercitado pelo caminho sem chave.
- WhatsApp Cloud API = **Fase 2** (não incluída).
- Painel do dono + n8n = Fase 3; case no portfólio = Fase 4.

## Chave real do Gemini — 2026-12-29
- Chave gratuita gerada por Eduardo no AI Studio e salva no cofre seguro (conector custom.gemini). A chave nunca passou pelo chat nem por arquivo.
- Leitura de prova: `GET /v1beta/models` retornou 50 modelos com a chave.
- `gemini-2.0-flash` e `gemini-2.5-flash` retornaram 404 "no longer available to new users". Modelo padrão do projeto atualizado para **gemini-3.5-flash-lite** (src, .env.example e README), build limpo e 11/11 testes de novo.
- Geração real verificada: pergunta ancorada no catálogo ("quanto custa a limpeza de pele?") respondeu "A limpeza de pele profunda custa R$ 180."
- Function calling real verificado: com a declaração de `consultar_horarios_livres`, o modelo chamou a ferramenta com treatmentId=limpeza e date=2026-12-30.
- Pendente: ao publicar o servidor (Railway), preencher GEMINI_API_KEY no ambiente dele com a mesma chave (ele a recupera no AI Studio). O conector do Muse não injeta a chave no servidor.

---

# Verificação — Fase 2 (2026-12-29)

Ambiente: Node local, sem `GEMINI_API_KEY` (modo demonstração), sem
`WHATSAPP_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID` (envio em **dry-run** — nenhuma
chamada real à Graph API), `WHATSAPP_VERIFY_TOKEN=segredo-teste`.

## O que entrou
- `src/whatsapp.ts` — cliente da Graph API v21.0 (`sendTextMessage` com dry-run), `parseWebhookPayload` (só texto, com nome do perfil), deduplicação por `wamid` em memória, `verifyWebhookSignature` (HMAC SHA-256).
- `src/server.ts` — refatorado para `buildApp()` exportado (sobe servidor só quando executado direto); parser JSON com corpo cru em `req.rawBody`; rotas `GET`/`POST /webhook/whatsapp`; POST responde 200 e processa depois, erro por mensagem não derruba o lote; com `WHATSAPP_APP_SECRET`, POST sem assinatura válida recebe 403. `server.ts` já lia `process.env.PORT` (confirmado, sem ajuste).
- `Dockerfile` + `railway.json` + `.dockerignore` — **Dockerfile não exercitado**: não há Docker neste ambiente; o caminho de execução (`npm run build` + `node dist/server.js` na `PORT`) foi exercitado direto no Node, abaixo.
- `.env.example` com as 4 variáveis `WHATSAPP_*` vazias e comentadas; `GEMINI_MODEL=gemini-3.5-flash-lite` mantido.

## Build
`npm run build` (tsc) — **sem erros**. `dist/` inclui `whatsapp.js`.

## Testes — `npm test` (node:test via tsx)
**24 testes, 24 passaram, 0 falhas** (11 da Fase 1 + 13 novos em `test/whatsapp.test.ts`):
- parse de payload realista da Meta (wamid, from, nome do perfil, texto, timestamp)
- payload de `statuses` ignorado sem quebrar; tipos não-texto ignorados; payload malformado retorna []
- deduplicação por wamid (mark/check/reset)
- `sendTextMessage` em dry-run registra na caixa de saída, sem rede
- assinatura HMAC: válida passa; adulterada, ausente ou de outro corpo não
- GET /webhook/whatsapp: token certo → 200 + challenge em texto puro; errado → 403
- POST /webhook/whatsapp em dry-run: 200 e resposta do assistente (preço da limpeza, R$ 180) na caixa de saída
- POST repetido com o mesmo wamid não responde 2x
- `handleWhatsAppPayload` com lote duplicado: received 2, answered 1, skippedDuplicates 1
- POST com `WHATSAPP_APP_SECRET`: sem assinatura → 403; com assinatura válida → 200 e resposta enviada
- rotas da Fase 1 (health e chat) continuam respondendo

## Servidor local + curl (PORT=3100, `node dist/server.js`)
```
GET /webhook/whatsapp?...&hub.verify_token=segredo-teste&hub.challenge=CHALLENGE_123
-> CHALLENGE_123   HTTP 200

GET /webhook/whatsapp?...&hub.verify_token=errado&hub.challenge=CHALLENGE_123
-> {"error":"verificação do webhook recusada"}   HTTP 403

POST /webhook/whatsapp  (payload realista da Meta, de 5511999998888:
  "Quanto custa limpeza de pele?", wamid.CURLFASE2)
-> {"ok":true}   HTTP 200
Log do servidor:
  [whatsapp:dry-run] enviaria para 5511999998888: Limpeza de pele profunda: dura 60 minutos e custa R$ 180,00. Extração, esfoliação e máscara calmante. Profissionais que realizam: Marina, Camila.

POST /webhook/whatsapp  (o MESMO payload de novo)
-> {"ok":true}   HTTP 200
Log: [whatsapp] mensagem duplicada ignorada: wamid.CURLFASE2
Conferência no log: exatamente 1 linha "whatsapp:dry-run" e 1 "duplicada ignorada".

GET /api/health -> {"ok":true,"service":"atende-ia","mode":"demo",...,"whatsapp":"dry-run (sem WHATSAPP_TOKEN/WHATSAPP_PHONE_NUMBER_ID)"}
```

## Pendente (fora do código)
- **Conta Meta do Eduardo**: app em developers.facebook.com, número de teste, token temporário e ID do número — passo a passo em `guia-meta-whatsapp.md` (documentos do projeto).
- **Deploy público** (Railway): a Meta não chama localhost. Webhook, verificação no painel e o teste ao vivo dependem do endereço público e das variáveis preenchidas no deploy.
- Com os dois acima, repetir o teste ao vivo: mandar "Quanto custa limpeza de pele?" do número pessoal liberado para o número de teste.
