// Tools de function calling (formato Gemini) + dispatcher.
// O dispatcher valida TUDO via booking.ts — o modelo nunca é fonte de verdade.

import { BookingStore, store } from "./booking.js";

export interface ToolContext {
  phone?: string;
  name?: string;
  origin?: "ia_whatsapp" | "simulador";
}

export const FUNCTION_DECLARATIONS = [
  {
    name: "consultar_horarios_livres",
    description: "Consulta os horários livres reais de um tratamento numa data (AAAA-MM-DD), opcionalmente com uma profissional. Use antes de oferecer qualquer horário.",
    parameters: {
      type: "OBJECT",
      properties: {
        tratamento: { type: "STRING", description: "Id do tratamento: limpeza, hidratacao, peeling, drenagem, massagem ou sobrancelhas." },
        data: { type: "STRING", description: "Data no formato AAAA-MM-DD, dentro de 14 dias, nunca domingo." },
        profissional: { type: "STRING", description: "Opcional: Marina, Sofia ou Camila." },
      },
      required: ["tratamento", "data"],
    },
  },
  {
    name: "criar_agendamento",
    description: "Cria um agendamento depois de o cliente escolher tratamento, profissional, data e horário livre. Retorna o protocolo ESZ-XXXX.",
    parameters: {
      type: "OBJECT",
      properties: {
        tratamento: { type: "STRING" },
        profissional: { type: "STRING" },
        data: { type: "STRING", description: "AAAA-MM-DD" },
        horario: { type: "STRING", description: "HH:MM, na grade de 30 minutos" },
        telefone: { type: "STRING" },
        nome: { type: "STRING" },
      },
      required: ["tratamento", "profissional", "data", "horario", "telefone", "nome"],
    },
  },
  {
    name: "buscar_meus_agendamentos",
    description: "Lista os agendamentos ativos de um telefone.",
    parameters: {
      type: "OBJECT",
      properties: { telefone: { type: "STRING" } },
      required: ["telefone"],
    },
  },
  {
    name: "cancelar_agendamento",
    description: "Cancela um agendamento. Exige telefone, protocolo ESZ-XXXX e motivo do cancelamento.",
    parameters: {
      type: "OBJECT",
      properties: {
        telefone: { type: "STRING" },
        protocolo: { type: "STRING" },
        motivo: { type: "STRING" },
      },
      required: ["telefone", "protocolo", "motivo"],
    },
  },
] as const;

export type ToolName = (typeof FUNCTION_DECLARATIONS)[number]["name"];

export interface ToolExecution {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
}

function str(args: Record<string, unknown>, key: string, fallback?: string): string {
  const v = args[key];
  return typeof v === "string" && v.trim() ? v.trim() : (fallback ?? "");
}

export function dispatchTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext = {},
  bookingStore: BookingStore = store,
): ToolExecution {
  let result: unknown;
  switch (name) {
    case "consultar_horarios_livres": {
      const r = bookingStore.listFreeSlots(str(args, "tratamento"), str(args, "data"), str(args, "profissional") || undefined);
      result = r.ok ? r.value : { erro: r.error, mensagem: r.message };
      break;
    }
    case "criar_agendamento": {
      const r = bookingStore.createBooking({
        treatmentId: str(args, "tratamento"),
        professionalName: str(args, "profissional"),
        date: str(args, "data"),
        time: str(args, "horario"),
        phone: str(args, "telefone", ctx.phone),
        name: str(args, "nome", ctx.name),
        origin: ctx.origin ?? "simulador",
      });
      result = r.ok
        ? { protocolo: r.value.protocol, tratamento: r.value.treatmentId, profissional: r.value.professionalName, data: r.value.date, horario: r.value.time }
        : { erro: r.error, mensagem: r.message };
      break;
    }
    case "buscar_meus_agendamentos": {
      const list = bookingStore.listByPhone(str(args, "telefone", ctx.phone));
      result = {
        agendamentos: list.map((b) => ({ protocolo: b.protocol, tratamento: b.treatmentId, profissional: b.professionalName, data: b.date, horario: b.time })),
      };
      break;
    }
    case "cancelar_agendamento": {
      const r = bookingStore.cancelBooking({
        phone: str(args, "telefone", ctx.phone),
        protocol: str(args, "protocolo"),
        reason: str(args, "motivo"),
      });
      result = r.ok ? { cancelado: true, protocolo: r.value.protocol } : { erro: r.error, mensagem: r.message };
      break;
    }
    default:
      result = { erro: "tool_desconhecida", mensagem: `Tool desconhecida: ${name}` };
  }
  return { name, args, result };
}
