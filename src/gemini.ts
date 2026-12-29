// Adaptador Gemini (via fetch, sem SDK) + modo demonstração sem chave.
//
// Com GEMINI_API_KEY: chama a API do Gemini com function calling real.
// Sem chave: roteador local determinístico por intenções que chama as
// MESMAS tools (tools.ts -> booking.ts). A demo roda a custo zero e o log
// deixa explícito que está em modo demonstração.

import { BookingStore, store, toDateStr } from "./booking.js";
import { TREATMENTS, findTreatment, formatBRL, normalize } from "./catalog.js";
import { searchKnowledge } from "./knowledge.js";
import { FUNCTION_DECLARATIONS, ToolContext, ToolExecution, dispatchTool } from "./tools.js";

export const SYSTEM_PROMPT = `Você é o atendente virtual da ESSENZA Estética (negócio fictício de demonstração do Atende IA).

REGRAS INEGOCIÁVEIS:
1. Responda SOMENTE com fatos da base de conhecimento e das tools. Nunca invente preço, tratamento, profissional, endereço, telefone, promoção, prazo ou política.
2. Se a informação não estiver na base, diga que não tem essa informação e ofereça passar para a recepção (handoff humano). Não chute.
3. Nunca afirme um horário como livre sem chamar consultar_horarios_livres. Nunca crie agendamento sem chamar criar_agendamento e receber o protocolo.
4. Quem valida data, horário, limite e sobreposição é o servidor (as tools). Se a tool retornar erro, explique o erro ao cliente e ofereça alternativa.
5. Não dê diagnósticos nem fale de saúde além da descrição oficial do tratamento.
6. Seja breve, cordial e em português do Brasil.`;

function buildSystemPrompt(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const iso = `${get("year")}-${get("month")}-${get("day")}`;
  const longa = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);
  return `${SYSTEM_PROMPT}

DATA DE HOJE: ${iso} (${longa}, horário de Brasília). Converta qualquer data relativa do cliente ("hoje", "amanhã", "sexta-feira", "semana que vem") a partir desta data, e sempre passe datas às tools no formato AAAA-MM-DD. Nunca use outra data como "hoje".`;
}

export interface ChatInput {
  conversationId: string;
  message: string;
  phone?: string;
  name?: string;
}

export interface ChatOutput {
  reply: string;
  mode: "gemini" | "demo";
  toolsUsed: ToolExecution[];
  handoff: boolean;
}

// ---------------------------------------------------------------- demo ---

interface Pending {
  treatmentId?: string;
  date?: string;
  professional?: string;
  time?: string;
  cancelProtocol?: string;
}

const pendingByConversation = new Map<string, Pending>();

function nextOpenDate(fromOffset = 1): string {
  const d = new Date();
  d.setDate(d.getDate() + fromOffset);
  while (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return toDateStr(d);
}

function extractDate(msg: string): string | undefined {
  const iso = /(\d{4}-\d{2}-\d{2})/.exec(msg);
  if (iso) return iso[1];
  const br = /(\d{1,2})\/(\d{1,2})/.exec(msg);
  if (br) {
    const now = new Date();
    return `${now.getFullYear()}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  }
  const n = normalize(msg);
  if (n.includes("depois de amanha")) return nextOpenDate(2);
  if (n.includes("amanha")) return nextOpenDate(1);
  if (n.includes("hoje")) {
    const today = toDateStr(new Date());
    return new Date().getDay() === 0 ? nextOpenDate(0) : today;
  }
  return undefined;
}

function extractTime(msg: string): string | undefined {
  const m = /(\d{1,2})[:h](\d{2})?/.exec(msg);
  if (m) return `${m[1].padStart(2, "0")}:${m[2] ?? "00"}`;
  const bare = /\b(9|1[0-8])\s*(horas|hrs)\b/.exec(normalize(msg));
  if (bare) return `${bare[1].padStart(2, "0")}:00`;
  return undefined;
}

function extractProtocol(msg: string): string | undefined {
  const m = /ESZ-[A-Z0-9]{4}/i.exec(msg);
  return m ? m[0].toUpperCase() : undefined;
}

function extractReason(msg: string): string | undefined {
  const m = /motivo[:\-]?\s*(.+)$/i.exec(msg);
  return m ? m[1].trim() : undefined;
}

function treatmentList(): string {
  return TREATMENTS.map((t) => `• ${t.name} — ${t.durationMin} min — ${formatBRL(t.priceBRL)}`).join("\n");
}

function demoChat(input: ChatInput, bookingStore: BookingStore): ChatOutput {
  const toolsUsed: ToolExecution[] = [];
  const ctx: ToolContext = { phone: input.phone, name: input.name, origin: "simulador" };
  const run = (name: string, args: Record<string, unknown>) => {
    const exec = dispatchTool(name, args, ctx, bookingStore);
    toolsUsed.push(exec);
    console.log(`[demo] tool executada: ${name} ${JSON.stringify(args)} -> ${JSON.stringify(exec.result)}`);
    return exec.result as Record<string, unknown>;
  };

  const msg = input.message;
  const n = normalize(msg);
  const pending = pendingByConversation.get(input.conversationId) ?? {};
  const treatment = findTreatment(msg);
  const date = extractDate(msg);
  const time = extractTime(msg);
  const protocol = extractProtocol(msg);
  const out = (reply: string, handoff = false): ChatOutput => {
    pendingByConversation.set(input.conversationId, pending);
    return { reply, mode: "demo", toolsUsed, handoff };
  };

  // Cancelamento aguardando motivo
  if (pending.cancelProtocol && !protocol) {
    const reason = msg.trim();
    const r = run("cancelar_agendamento", { protocolo: pending.cancelProtocol, motivo: reason });
    const proto = pending.cancelProtocol;
    delete pending.cancelProtocol;
    if (r.cancelado) return out(`Pronto, o agendamento ${proto} foi cancelado. Se quiser, posso ver outros horários para você.`);
    return out(`Não consegui cancelar: ${String(r.mensagem ?? "erro desconhecido")}`);
  }

  // Humano / handoff
  if (/\b(humano|atendente|recepcao|pessoa|falar com alguem)\b/.test(n)) {
    return out("Claro — vou passar sua conversa para a recepção da ESSENZA. Um atendente humano continua daqui. (Demonstração: nenhum dado real foi enviado.)", true);
  }

  // Cancelar
  if (n.includes("cancel")) {
    const target = protocol ?? pending.cancelProtocol;
    if (!target) {
      return out("Para cancelar, me informe o protocolo do agendamento (formato ESZ-XXXX).");
    }
    const reason = extractReason(msg);
    if (!reason) {
      pending.cancelProtocol = target;
      return out(`Certo, vou cancelar o agendamento ${target}. Qual o motivo do cancelamento?`);
    }
    const r = run("cancelar_agendamento", { protocolo: target, motivo: reason });
    if (r.cancelado) return out(`Pronto, o agendamento ${target} foi cancelado. Se quiser, posso consultar novos horários.`);
    return out(`Não consegui cancelar: ${String(r.mensagem ?? "erro desconhecido")}`);
  }

  // Meus agendamentos
  if (n.includes("meus agendamento") || n.includes("minhas reserva") || n.includes("meu agendamento")) {
    if (!input.phone) return out("Para buscar seus agendamentos, informe seu telefone (campo acima no simulador).");
    const r = run("buscar_meus_agendamentos", { telefone: input.phone });
    const list = (r.agendamentos as Array<Record<string, string>>) ?? [];
    if (list.length === 0) return out("Não encontrei agendamentos ativos para esse telefone.");
    const lines = list.map((a) => {
      const t = TREATMENTS.find((x) => x.id === a.tratamento);
      return `• ${t?.name ?? a.tratamento} com ${a.profissional} — ${a.data} às ${a.horario} (protocolo ${a.protocolo})`;
    });
    return out(`Seus agendamentos ativos:\n${lines.join("\n")}`);
  }

  // Preço / informação da base
  const priceIntent = n.includes("custa") || n.includes("preco") || n.includes("valor") || n.includes("quanto");
  if (priceIntent && treatment) {
    const hits = searchKnowledge(msg);
    const chunk = hits[0]?.chunk.text ?? `${treatment.name}: ${treatment.durationMin} min, ${formatBRL(treatment.priceBRL)}.`;
    return out(chunk);
  }
  if ((n.includes("tratamento") || n.includes("servico") || n.includes("fazem") || n.includes("tem")) && !n.includes("agendar")) {
    return out(`Estes são os tratamentos da ESSENZA:\n${treatmentList()}\nQuer que eu consulte horários de algum deles?`);
  }

  // Escolha de horário dentro de um fluxo de agendamento em aberto
  const slotChoice = time && pending.treatmentId && pending.date && !n.includes("cancel");
  // Pedido de horários ou de agendamento
  const wantsSlots = n.includes("horario") || n.includes("livre") || n.includes("disponib") || n.includes("agendar") || n.includes("marcar") || n.includes("quero");

  if (slotChoice || (wantsSlots && (treatment || pending.treatmentId))) {
    const treatmentId = treatment?.id ?? pending.treatmentId!;
    const t = TREATMENTS.find((x) => x.id === treatmentId)!;
    const targetDate = date ?? pending.date ?? nextOpenDate(1);

    if (slotChoice || (time && (n.includes("agendar") || n.includes("marcar")))) {
      // Tenta criar: escolhe a primeira profissional livre naquele horário
      const chosenTime = time!;
      const slots = run("consultar_horarios_livres", { tratamento: treatmentId, data: targetDate });
      const slotGroups = (slots.slots as Array<{ professional: string; times: string[] }>) ?? [];
      const pro = pending.professional ?? slotGroups.find((g) => g.times.includes(chosenTime))?.professional;
      if (!pro) {
        return out(`O horário ${chosenTime} não está livre para ${t.name} em ${targetDate}. Quer que eu liste os horários livres desse dia?`);
      }
      if (!input.phone || !input.name) {
        pending.treatmentId = treatmentId; pending.date = targetDate; pending.time = chosenTime; pending.professional = pro;
        return out(`Ótimo: ${t.name} com ${pro}, ${targetDate} às ${chosenTime}. Para confirmar, preencha nome e telefone nos campos acima e me mande um "confirmar".`);
      }
      const r = run("criar_agendamento", { tratamento: treatmentId, profissional: pro, data: targetDate, horario: chosenTime, telefone: input.phone, nome: input.name });
      if (r.protocolo) {
        delete pending.treatmentId; delete pending.date; delete pending.time; delete pending.professional;
        return out(`Agendamento confirmado!\n${t.name} com ${pro}\nData: ${targetDate} às ${chosenTime}\nProtocolo: ${r.protocolo}\nGuarde o protocolo — ele é necessário para consultar ou cancelar.`);
      }
      return out(`Não consegui agendar: ${String(r.mensagem ?? "erro desconhecido")}`);
    }

    // Só consultar horários
    pending.treatmentId = treatmentId; pending.date = targetDate;
    const r = run("consultar_horarios_livres", { tratamento: treatmentId, data: targetDate });
    if (r.erro) return out(`Não consegui consultar: ${String(r.mensagem)}`);
    const groups = (r.slots as Array<{ professional: string; times: string[] }>) ?? [];
    const lines = groups.map((g) => `${g.professional}: ${g.times.slice(0, 10).join(", ") || "sem horários"}`);
    return out(`Horários livres para ${t.name} em ${targetDate}:\n${lines.join("\n")}\nMe diga o horário que prefere que eu já agendo.`);
  }

  if (n.includes("agendar") || n.includes("marcar") || n.includes("quero")) {
    return out(`Claro! Qual tratamento você quer agendar?\n${treatmentList()}`);
  }

  // Conhecimento geral da base
  const hits = searchKnowledge(msg);
  if (hits.length > 0 && hits[0].score >= 3) {
    return out(hits[0].chunk.text);
  }

  // Sem fonte na base -> handoff (anti-invenção)
  return out("Não tenho essa informação na base da ESSENZA, então não vou inventar uma resposta. Vou passar para a recepção confirmar com você — quer que eu chame um atendente humano?", true);
}

// -------------------------------------------------------------- gemini ---

interface GeminiPart { text?: string; functionCall?: { name: string; args: Record<string, unknown> }; functionResponse?: unknown }
interface GeminiContent { role: string; parts: GeminiPart[] }

const geminiHistory = new Map<string, GeminiContent[]>();

async function geminiChat(input: ChatInput, apiKey: string, bookingStore: BookingStore): Promise<ChatOutput> {
  const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const toolsUsed: ToolExecution[] = [];
  const history = geminiHistory.get(input.conversationId) ?? [];
  history.push({ role: "user", parts: [{ text: input.message }] });

  const knowledge = searchKnowledge(input.message, 3).map((h) => h.chunk.text).join("\n");
  const contents: GeminiContent[] = knowledge
    ? [{ role: "user", parts: [{ text: `[Base de conhecimento relevante]\n${knowledge}` }] }, ...history]
    : [...history];

  for (let round = 0; round < 5; round++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: buildSystemPrompt() }] },
        contents,
        tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
      }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = (await res.json()) as { candidates?: Array<{ content: GeminiContent }> };
    const content = data.candidates?.[0]?.content;
    if (!content) throw new Error("Gemini sem resposta");
    contents.push(content);
    const calls = content.parts.filter((p) => p.functionCall);
    if (calls.length === 0) {
      const reply = content.parts.map((p) => p.text ?? "").join("").trim() || "Pode repetir, por favor?";
      history.push(content);
      geminiHistory.set(input.conversationId, history.slice(-20));
      const handoff = /recepção|atendente humano|passar para/i.test(reply);
      return { reply, mode: "gemini", toolsUsed, handoff };
    }
    const responseParts: GeminiPart[] = [];
    for (const call of calls) {
      const exec = dispatchTool(call.functionCall!.name, call.functionCall!.args, { phone: input.phone, name: input.name, origin: "simulador" }, bookingStore);
      toolsUsed.push(exec);
      console.log(`[gemini] tool executada: ${exec.name} -> ${JSON.stringify(exec.result)}`);
      responseParts.push({ functionResponse: { name: exec.name, response: exec.result as Record<string, unknown> } });
    }
    contents.push({ role: "user", parts: responseParts });
  }
  return { reply: "Não consegui concluir agora. Quer que eu passe para a recepção?", mode: "gemini", toolsUsed, handoff: true };
}

// ----------------------------------------------------------------- api ---

export async function chat(input: ChatInput, bookingStore: BookingStore = store): Promise<ChatOutput> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.log("[atende-ia] GEMINI_API_KEY vazia — modo demonstração determinístico (sem modelo, custo zero).");
    return demoChat(input, bookingStore);
  }
  try {
    return await geminiChat(input, apiKey, bookingStore);
  } catch (e) {
    console.error("[atende-ia] Gemini falhou, caindo para o modo demonstração:", e);
    const fallback = demoChat(input, bookingStore);
    return { ...fallback, reply: `(Nota: a API do Gemini falhou agora, respondi pelo modo demonstração.)\n${fallback.reply}` };
  }
}
