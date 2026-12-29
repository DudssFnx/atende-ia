// Cliente da WhatsApp Cloud API (Meta, oficial) — Fase 2.
//
// Um backend, dois canais: este módulo só transporta mensagens. Quem
// pensa é o mesmo cérebro da Fase 1 (gemini.ts -> tools.ts -> booking.ts).
//
// Sem WHATSAPP_TOKEN ou sem WHATSAPP_PHONE_NUMBER_ID, sendTextMessage roda
// em modo seco (dry-run): registra no log e na caixa de saída em memória o
// que enviaria, sem chamar a Graph API. É assim que a Fase 2 é testada
// localmente, sem conta Meta.

import { createHmac, timingSafeEqual } from "node:crypto";

const GRAPH_API_VERSION = "v21.0";

export interface WhatsAppTextMessage {
  /** ID único da mensagem na Meta (wamid...). Base da deduplicação. */
  wamid: string;
  /** Telefone de quem enviou, só dígitos, formato internacional (ex.: 5511...). */
  from: string;
  /** Nome do perfil do WhatsApp, quando a Meta envia em contacts[]. */
  name?: string;
  /** Texto da mensagem. */
  text: string;
  /** Timestamp Unix (segundos) como string, quando presente. */
  timestamp?: string;
}

export interface SendResult {
  ok: boolean;
  dryRun: boolean;
  /** ID da mensagem na Meta, quando a Graph API responde com ele. */
  messageId?: string;
  status?: number;
}

// ------------------------------------------------------------ dry-run ----

export interface DryRunMessage {
  to: string;
  text: string;
  at: string;
}

/** Caixa de saída do modo seco: o que SERIA enviado, para teste e auditoria. */
export const dryRunOutbox: DryRunMessage[] = [];

export function clearDryRunOutbox(): void {
  dryRunOutbox.length = 0;
}

export function whatsappConfigured(): boolean {
  return Boolean(process.env.WHATSAPP_TOKEN?.trim() && process.env.WHATSAPP_PHONE_NUMBER_ID?.trim());
}

/**
 * Envia uma mensagem de texto pela Graph API.
 * Sem token/ID configurados: modo seco — só registra e retorna ok simulado.
 * Com configuração: POST real; em erro HTTP, lança Error com o status.
 */
export async function sendTextMessage(to: string, text: string): Promise<SendResult> {
  const token = process.env.WHATSAPP_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();

  if (!token || !phoneNumberId) {
    console.log(`[whatsapp:dry-run] enviaria para ${to}: ${text}`);
    dryRunOutbox.push({ to, text, at: new Date().toISOString() });
    return { ok: true, dryRun: true };
  }

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { body: text },
      }),
    },
  );

  const data = (await res.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
    error?: { message?: string };
  };

  if (!res.ok) {
    throw new Error(
      `Graph API HTTP ${res.status}: ${data.error?.message ?? "erro desconhecido ao enviar mensagem"}`,
    );
  }

  return { ok: true, dryRun: false, messageId: data.messages?.[0]?.id, status: res.status };
}

// -------------------------------------------------------------- parse ----

interface RawContact {
  wa_id?: string;
  profile?: { name?: string };
}

interface RawMessage {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
}

interface RawValue {
  messages?: RawMessage[];
  contacts?: RawContact[];
}

interface RawChange {
  value?: RawValue;
}

interface RawEntry {
  changes?: RawChange[];
}

/**
 * Extrai apenas as mensagens de texto de um payload de webhook da Meta.
 * Ignora statuses (entregue/lido), reações, mídia e qualquer outra coisa
 * sem quebrar. Payload malformado retorna lista vazia.
 */
export function parseWebhookPayload(body: unknown): WhatsAppTextMessage[] {
  const out: WhatsAppTextMessage[] = [];
  const root = body as { entry?: RawEntry[] } | null;
  if (!root || !Array.isArray(root.entry)) return out;

  for (const entry of root.entry) {
    if (!entry || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      const value = change?.value;
      if (!value || !Array.isArray(value.messages)) continue;

      const nameByWaId = new Map<string, string>();
      if (Array.isArray(value.contacts)) {
        for (const c of value.contacts) {
          if (c?.wa_id && c.profile?.name) nameByWaId.set(c.wa_id, c.profile.name);
        }
      }

      for (const msg of value.messages) {
        if (!msg || msg.type !== "text") continue;
        const text = msg.text?.body;
        if (!msg.id || !msg.from || typeof text !== "string" || text.length === 0) continue;
        out.push({
          wamid: msg.id,
          from: msg.from,
          name: nameByWaId.get(msg.from),
          text,
          timestamp: msg.timestamp,
        });
      }
    }
  }
  return out;
}

// ------------------------------------------------------------ dedup ------

// A Meta reenvia o mesmo webhook quando não recebe 200 rápido o bastante.
// Guardamos os wamid já processados em memória para não responder 2x.
const processedWamids = new Set<string>();

export function alreadyProcessed(wamid: string): boolean {
  return processedWamids.has(wamid);
}

export function markProcessed(wamid: string): void {
  processedWamids.add(wamid);
}

/** Só para testes: limpa o registro de deduplicação. */
export function resetProcessedForTests(): void {
  processedWamids.clear();
}

// ---------------------------------------------------------- signature ----

/**
 * Valida o header X-Hub-Signature-256 da Meta: "sha256=" + HMAC-SHA256
 * do corpo cru, usando o WHATSAPP_APP_SECRET como chave.
 * Retorna false para header ausente ou malformado.
 */
export function verifyWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader?.startsWith("sha256=")) return false;
  const expectedHex = createHmac("sha256", appSecret)
    .update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody)
    .digest("hex");
  const received = Buffer.from(signatureHeader.slice("sha256=".length), "utf8");
  const expected = Buffer.from(expectedHex, "utf8");
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}
