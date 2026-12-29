// Base de conhecimento (RAG simplificado da Fase 1).
// Chunks derivados SOMENTE do catálogo e das regras em catalog.ts.
// O que não está aqui não existe para o assistente: vira handoff humano.
//
// Fase futura (pgvector/Supabase): a interface EmbeddingProvider abaixo já
// deixa o caminho preparado — embedText() chama a API de embeddings do
// Gemini quando há chave; sem chave, retorna null e a busca usa o fallback
// local por palavras-chave (searchKnowledge).

import { BUSINESS_RULES, PROFESSIONALS, TREATMENTS, formatBRL, normalize } from "./catalog.js";

export interface KnowledgeChunk {
  id: string;
  source: string;
  text: string;
  keywords: string[];
}

function buildChunks(): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];

  for (const t of TREATMENTS) {
    chunks.push({
      id: `tratamento-${t.id}`,
      source: "catalogo",
      text: `${t.name}: dura ${t.durationMin} minutos e custa ${formatBRL(t.priceBRL)}.${t.description ? ` ${t.description}.` : ""} Profissionais que realizam: ${PROFESSIONALS.filter((p) => p.treatmentIds.includes(t.id)).map((p) => p.name).join(", ")}.`,
      keywords: [t.id, ...normalize(t.name).split(/\s+/)],
    });
  }

  for (const p of PROFESSIONALS) {
    const names = p.treatmentIds
      .map((id) => TREATMENTS.find((t) => t.id === id)?.name)
      .filter(Boolean)
      .join(", ");
    chunks.push({
      id: `profissional-${normalize(p.name)}`,
      source: "catalogo",
      text: `${p.name} realiza: ${names}.`,
      keywords: [normalize(p.name), "profissional", "quem", "faz"],
    });
  }

  chunks.push({
    id: "horarios-funcionamento",
    source: "regras",
    text: `Horário de funcionamento: das ${BUSINESS_RULES.openHour}h às ${BUSINESS_RULES.closeHour}h. Domingo fechado. Agendamentos numa janela de ${BUSINESS_RULES.windowDays} dias, em grade de ${BUSINESS_RULES.gridMin} minutos.`,
    keywords: ["horario", "funcionamento", "abre", "fecha", "domingo", "quando"],
  });

  chunks.push({
    id: "regras-agendamento",
    source: "regras",
    text: `Para agendar é preciso escolher tratamento, profissional, data e horário livre. Cada agendamento confirmado recebe um protocolo único no formato ESZ-XXXX. Limite de ${BUSINESS_RULES.maxActivePerPhonePerDay} agendamentos ativos por telefone por dia. Para cancelar, é preciso informar telefone, protocolo e o motivo do cancelamento.`,
    keywords: ["agendar", "cancelar", "protocolo", "limite", "como", "regras"],
  });

  return chunks;
}

export const KNOWLEDGE_CHUNKS: KnowledgeChunk[] = buildChunks();

const STOPWORDS = new Set(["de", "da", "do", "o", "a", "e", "quanto", "qual", "quero", "um", "uma", "para", "por", "em", "os", "as"]);

export interface KnowledgeHit {
  chunk: KnowledgeChunk;
  score: number;
}

/** Busca local por palavras-chave (fallback de embeddings, custo zero). */
export function searchKnowledge(query: string, limit = 3): KnowledgeHit[] {
  const tokens = normalize(query)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  if (tokens.length === 0) return [];
  const hits: KnowledgeHit[] = [];
  for (const chunk of KNOWLEDGE_CHUNKS) {
    const haystack = normalize(chunk.text);
    let score = 0;
    for (const token of tokens) {
      if (chunk.keywords.includes(token)) score += 2;
      if (haystack.includes(token)) score += 1;
    }
    if (score > 0) hits.push({ chunk, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

// --- Embeddings do Gemini (preparado; usado quando houver chave) ----------

export interface EmbeddingProvider {
  embed(text: string): Promise<number[] | null>;
}

export class GeminiEmbeddingProvider implements EmbeddingProvider {
  constructor(private apiKey: string | undefined) {}

  async embed(text: string): Promise<number[] | null> {
    if (!this.apiKey) return null; // sem chave: caller usa busca por palavras-chave
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.apiKey },
        body: JSON.stringify({ content: { parts: [{ text }] } }),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { embedding?: { values?: number[] } };
    return data.embedding?.values ?? null;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}
