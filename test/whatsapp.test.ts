import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  parseWebhookPayload,
  sendTextMessage,
  verifyWebhookSignature,
  alreadyProcessed,
  markProcessed,
  resetProcessedForTests,
  clearDryRunOutbox,
  dryRunOutbox,
} from "../src/whatsapp.js";
import { buildApp, handleWhatsAppPayload } from "../src/server.js";

// Ambiente de teste: sem chave do Gemini (modo demonstração), sem token
// do WhatsApp (modo dry-run — nenhuma chamada real à Graph API).
delete process.env.GEMINI_API_KEY;
delete process.env.WHATSAPP_TOKEN;
delete process.env.WHATSAPP_PHONE_NUMBER_ID;
delete process.env.WHATSAPP_APP_SECRET;
process.env.WHATSAPP_VERIFY_TOKEN = "segredo-teste";

const FROM = "5511999998888";

function metaPayload(messages: unknown[], extraValue: Record<string, unknown> = {}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "123456789012345",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "15556363421",
                phone_number_id: "987654321098765",
              },
              contacts: [{ profile: { name: "Eduardo Teste" }, wa_id: FROM }],
              messages,
              ...extraValue,
            },
          },
        ],
      },
    ],
  };
}

function textMessage(id: string, body: string) {
  return {
    from: FROM,
    id,
    timestamp: "1735488000",
    type: "text",
    text: { body },
  };
}

test("parse: payload realista da Meta extrai a mensagem de texto", () => {
  const payload = metaPayload([textMessage("wamid.PARSE1", "Quanto custa limpeza de pele?")]);
  const msgs = parseWebhookPayload(payload);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].wamid, "wamid.PARSE1");
  assert.equal(msgs[0].from, FROM);
  assert.equal(msgs[0].name, "Eduardo Teste");
  assert.equal(msgs[0].text, "Quanto custa limpeza de pele?");
  assert.equal(msgs[0].timestamp, "1735488000");
});

test("parse: payload de statuses é ignorado sem quebrar", () => {
  const payload = metaPayload([], {
    statuses: [
      {
        id: "wamid.ANTIGO",
        status: "read",
        timestamp: "1735488010",
        recipient_id: FROM,
      },
    ],
  });
  // statuses vem no lugar de messages — o parse não pode quebrar nem extrair nada
  const payloadSemMessages = JSON.parse(JSON.stringify(payload));
  delete payloadSemMessages.entry[0].changes[0].value.messages;
  assert.deepEqual(parseWebhookPayload(payloadSemMessages), []);
  // e com messages vazio + statuses presente, também nada
  assert.deepEqual(parseWebhookPayload(payload), []);
});

test("parse: tipos que não são texto são ignorados", () => {
  const payload = metaPayload([
    { from: FROM, id: "wamid.IMG", timestamp: "1735488000", type: "image", image: { id: "42" } },
    textMessage("wamid.TXT", "Oi"),
  ]);
  const msgs = parseWebhookPayload(payload);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].wamid, "wamid.TXT");
  assert.deepEqual(parseWebhookPayload(null), []);
  assert.deepEqual(parseWebhookPayload({}), []);
  assert.deepEqual(parseWebhookPayload("lixo"), []);
});

test("deduplicação por wamid", () => {
  resetProcessedForTests();
  assert.equal(alreadyProcessed("wamid.DEDUP"), false);
  markProcessed("wamid.DEDUP");
  assert.equal(alreadyProcessed("wamid.DEDUP"), true);
  assert.equal(alreadyProcessed("wamid.OUTRO"), false);
  resetProcessedForTests();
  assert.equal(alreadyProcessed("wamid.DEDUP"), false);
});

test("sendTextMessage sem token roda em dry-run e registra a saída", async () => {
  clearDryRunOutbox();
  const r = await sendTextMessage(FROM, "mensagem de teste");
  assert.equal(r.ok, true);
  assert.equal(r.dryRun, true);
  assert.equal(dryRunOutbox.length, 1);
  assert.equal(dryRunOutbox[0].to, FROM);
  assert.equal(dryRunOutbox[0].text, "mensagem de teste");
});

test("assinatura: HMAC correto valida, adulterado não", () => {
  const secret = "app-secret-teste";
  const raw = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [] }));
  const good = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyWebhookSignature(raw, good, secret), true);
  assert.equal(verifyWebhookSignature(raw, "sha256=" + "0".repeat(64), secret), false);
  assert.equal(verifyWebhookSignature(raw, undefined, secret), false);
  assert.equal(verifyWebhookSignature(Buffer.from("{}"), good, secret), false);
});

// ------------------------------------------------------------ HTTP -------

let app: FastifyInstance;

before(async () => {
  app = await buildApp();
});

after(async () => {
  await app.close();
});

test("GET /webhook/whatsapp com verify token certo devolve o challenge", async () => {
  const res = await app.inject({
    method: "GET",
    url: "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=segredo-teste&hub.challenge=1234567890",
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, "1234567890");
});

test("GET /webhook/whatsapp com verify token errado devolve 403", async () => {
  const res = await app.inject({
    method: "GET",
    url: "/webhook/whatsapp?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=1234567890",
  });
  assert.equal(res.statusCode, 403);
});

async function waitForOutbox(count: number, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (dryRunOutbox.length < count && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("POST /webhook/whatsapp em dry-run responde 200 e o assistente responde o preço", async () => {
  resetProcessedForTests();
  clearDryRunOutbox();
  const payload = metaPayload([textMessage("wamid.POST1", "Quanto custa limpeza de pele?")]);
  const res = await app.inject({
    method: "POST",
    url: "/webhook/whatsapp",
    payload: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
  });
  assert.equal(res.statusCode, 200);
  // o processamento é assíncrono (depois do 200) — espera a resposta sair
  await waitForOutbox(1);
  assert.equal(dryRunOutbox.length, 1);
  assert.equal(dryRunOutbox[0].to, FROM);
  assert.match(dryRunOutbox[0].text, /Limpeza de pele profunda/);
  assert.match(dryRunOutbox[0].text, /R\$ 180/);
});

test("POST /webhook/whatsapp com a mesma mensagem de novo não responde 2x (dedup)", async () => {
  clearDryRunOutbox();
  const payload = metaPayload([textMessage("wamid.POST1", "Quanto custa limpeza de pele?")]);
  const res = await app.inject({
    method: "POST",
    url: "/webhook/whatsapp",
    payload: JSON.stringify(payload),
    headers: { "content-type": "application/json" },
  });
  assert.equal(res.statusCode, 200);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(dryRunOutbox.length, 0);
});

test("handleWhatsAppPayload processa o lote e conta duplicadas", async () => {
  resetProcessedForTests();
  clearDryRunOutbox();
  const payload = metaPayload([
    textMessage("wamid.LOTE1", "Quanto custa limpeza de pele?"),
    textMessage("wamid.LOTE1", "Quanto custa limpeza de pele?"),
  ]);
  const r = await handleWhatsAppPayload(payload);
  assert.equal(r.received, 2);
  assert.equal(r.answered, 1);
  assert.equal(r.skippedDuplicates, 1);
  assert.equal(dryRunOutbox.length, 1);
});

test("POST /webhook/whatsapp com WHATSAPP_APP_SECRET exige assinatura válida", async () => {
  const secret = "app-secret-teste";
  process.env.WHATSAPP_APP_SECRET = secret;
  try {
    resetProcessedForTests();
    clearDryRunOutbox();
    const payload = metaPayload([textMessage("wamid.ASSINADA", "Quanto custa limpeza de pele?")]);
    const raw = JSON.stringify(payload);

    const semAssinatura = await app.inject({
      method: "POST",
      url: "/webhook/whatsapp",
      payload: raw,
      headers: { "content-type": "application/json" },
    });
    assert.equal(semAssinatura.statusCode, 403);

    const assinatura = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    const comAssinatura = await app.inject({
      method: "POST",
      url: "/webhook/whatsapp",
      payload: raw,
      headers: { "content-type": "application/json", "x-hub-signature-256": assinatura },
    });
    assert.equal(comAssinatura.statusCode, 200);
    await waitForOutbox(1);
    assert.equal(dryRunOutbox.length, 1);
  } finally {
    delete process.env.WHATSAPP_APP_SECRET;
  }
});

test("rotas da Fase 1 continuam vivas (health e chat)", async () => {
  const health = await app.inject({ method: "GET", url: "/api/health" });
  assert.equal(health.statusCode, 200);
  const chat = await app.inject({
    method: "POST",
    url: "/api/chat",
    payload: { conversationId: "teste-fase2", message: "Quanto custa limpeza de pele?" },
  });
  assert.equal(chat.statusCode, 200);
  assert.match(chat.body, /180/);
});
