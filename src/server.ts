import Fastify, { FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { TREATMENTS, PROFESSIONALS } from "./catalog.js";
import { chat } from "./gemini.js";
import {
  parseWebhookPayload,
  sendTextMessage,
  verifyWebhookSignature,
  alreadyProcessed,
  markProcessed,
  whatsappConfigured,
  WhatsAppTextMessage,
} from "./whatsapp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

/**
 * Processa as mensagens de texto de um payload de webhook já recebido.
 * Cada mensagem vira uma conversa `wa:{telefone}` no MESMO cérebro da
 * Fase 1 (chat). Erro numa mensagem não impede as outras do lote.
 * Exportada para os testes chamarem direto, sem HTTP.
 */
export async function handleWhatsAppPayload(
  body: unknown,
  app?: FastifyInstance,
): Promise<{ received: number; answered: number; skippedDuplicates: number }> {
  const messages = parseWebhookPayload(body);
  let answered = 0;
  let skippedDuplicates = 0;

  for (const msg of messages) {
    if (alreadyProcessed(msg.wamid)) {
      skippedDuplicates++;
      app?.log.info(`[whatsapp] mensagem duplicada ignorada: ${msg.wamid}`);
      continue;
    }
    markProcessed(msg.wamid);
    try {
      await answerWhatsAppMessage(msg);
      answered++;
    } catch (e) {
      app?.log.error(e, `[whatsapp] erro ao processar mensagem ${msg.wamid}`);
      console.error(`[whatsapp] erro ao processar mensagem ${msg.wamid}:`, e);
    }
  }
  return { received: messages.length, answered, skippedDuplicates };
}

async function answerWhatsAppMessage(msg: WhatsAppTextMessage): Promise<void> {
  const result = await chat({
    conversationId: `wa:${msg.from}`,
    message: msg.text,
    phone: msg.from,
    name: msg.name,
  });

  let text = result.reply;
  if (result.handoff) {
    text += "\n\nA recepção da ESSENZA foi chamada e vai continuar seu atendimento por aqui.";
  }
  await sendTextMessage(msg.from, text);
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: true });

  // Corpo cru disponível em req.rawBody (necessário para validar a
  // assinatura X-Hub-Signature-256 da Meta sobre os bytes exatos).
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (req, body, done) => {
      req.rawBody = body as Buffer;
      if (!body || body.length === 0) return done(null, {});
      try {
        done(null, JSON.parse(body.toString("utf8")));
      } catch (e) {
        done(e as Error);
      }
    },
  );

  await app.register(fastifyStatic, {
    root: path.join(__dirname, "..", "public"),
    prefix: "/",
  });

  app.get("/", async (_req, reply) => reply.sendFile("simulator.html"));

  app.get("/api/health", async () => ({
    ok: true,
    service: "atende-ia",
    mode: process.env.GEMINI_API_KEY?.trim() ? "gemini" : "demo",
    note: process.env.GEMINI_API_KEY?.trim() ? "Gemini conectado" : "Sem GEMINI_API_KEY: modo demonstração determinístico",
    whatsapp: whatsappConfigured() ? "configurado" : "dry-run (sem WHATSAPP_TOKEN/WHATSAPP_PHONE_NUMBER_ID)",
  }));

  app.get("/api/catalog", async () => ({ treatments: TREATMENTS, professionals: PROFESSIONALS }));

  interface ChatBody { conversationId?: string; message?: string; phone?: string; name?: string }

  app.post<{ Body: ChatBody }>("/api/chat", async (req, reply) => {
    const { conversationId, message, phone, name } = req.body ?? {};
    if (!message?.trim()) return reply.code(400).send({ error: "message é obrigatório" });
    const result = await chat({
      conversationId: conversationId?.trim() || "default",
      message: message.trim(),
      phone: phone?.trim() || undefined,
      name: name?.trim() || undefined,
    });
    return {
      reply: result.reply,
      mode: result.mode,
      handoff: result.handoff,
      toolsUsed: result.toolsUsed.map((t) => ({ name: t.name, result: t.result })),
    };
  });

  // ------------------------------------------------ WhatsApp (Fase 2) ---

  interface WebhookVerifyQuery {
    "hub.mode"?: string;
    "hub.verify_token"?: string;
    "hub.challenge"?: string;
  }

  // Verificação do webhook pela Meta: devolve o challenge em texto puro.
  app.get<{ Querystring: WebhookVerifyQuery }>("/webhook/whatsapp", async (req, reply) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    const expected = process.env.WHATSAPP_VERIFY_TOKEN?.trim();

    if (mode === "subscribe" && expected && token === expected) {
      return reply.code(200).type("text/plain").send(challenge ?? "");
    }
    return reply.code(403).send({ error: "verificação do webhook recusada" });
  });

  // Recebimento de mensagens: valida a assinatura (quando há secret),
  // responde 200 rápido e processa o lote sem derrubar a resposta.
  app.post("/webhook/whatsapp", async (req, reply) => {
    const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
    if (appSecret) {
      const signature = req.headers["x-hub-signature-256"] as string | undefined;
      if (!req.rawBody || !verifyWebhookSignature(req.rawBody, signature, appSecret)) {
        return reply.code(403).send({ error: "assinatura inválida" });
      }
    } else {
      app.log.warn(
        "[whatsapp] WHATSAPP_APP_SECRET não configurado — webhook aceito sem validar assinatura",
      );
    }

    reply.code(200).send({ ok: true });

    // Processa depois de responder: erro aqui nunca muda o 200 já enviado.
    void handleWhatsAppPayload(req.body, app).catch((e) => {
      app.log.error(e, "[whatsapp] erro inesperado ao processar lote do webhook");
    });
  });

  return app;
}

// Sobe o servidor só quando executado direto (os testes importam buildApp).
const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const app = await buildApp();
  const port = Number(process.env.PORT || 3000);
  await app.listen({ port, host: "0.0.0.0" });
  console.log(`Atende IA rodando em http://localhost:${port} (simulador em /)`);
}
