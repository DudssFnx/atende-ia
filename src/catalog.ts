// Catálogo ESSENZA — fonte única de verdade.
// Use exatamente estes dados: nada além disto pode ser afirmado pelo assistente.

export interface Treatment {
  id: string;
  name: string;
  durationMin: number;
  priceBRL: number;
  description?: string;
}

export interface Professional {
  name: string;
  treatmentIds: string[];
}

export const TREATMENTS: Treatment[] = [
  { id: "limpeza", name: "Limpeza de pele profunda", durationMin: 60, priceBRL: 180, description: "Extração, esfoliação e máscara calmante" },
  { id: "hidratacao", name: "Hidratação facial", durationMin: 50, priceBRL: 220 },
  { id: "peeling", name: "Peeling renovador", durationMin: 45, priceBRL: 350 },
  { id: "drenagem", name: "Drenagem linfática", durationMin: 60, priceBRL: 190 },
  { id: "massagem", name: "Massagem relaxante", durationMin: 60, priceBRL: 200 },
  { id: "sobrancelhas", name: "Design de sobrancelhas", durationMin: 30, priceBRL: 90 },
];

export const PROFESSIONALS: Professional[] = [
  { name: "Marina", treatmentIds: ["limpeza", "hidratacao", "peeling"] },
  { name: "Sofia", treatmentIds: ["drenagem", "massagem"] },
  { name: "Camila", treatmentIds: ["sobrancelhas", "limpeza", "hidratacao"] },
];

export const BUSINESS_RULES = {
  openHour: 9,
  closeHour: 19,
  closedWeekday: 0, // domingo
  windowDays: 14,
  gridMin: 30,
  maxActivePerPhonePerDay: 3,
  protocolPrefix: "ESZ",
} as const;

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function findTreatment(query: string): Treatment | undefined {
  const q = normalize(query);
  return TREATMENTS.find(
    (t) => t.id === q || normalize(t.name) === q || normalize(t.name).includes(q) || q.includes(normalize(t.name)) || q.includes(t.id),
  );
}

export function findProfessional(name: string): Professional | undefined {
  const q = normalize(name);
  return PROFESSIONALS.find((p) => normalize(p.name) === q);
}

export function professionalsFor(treatmentId: string): Professional[] {
  return PROFESSIONALS.filter((p) => p.treatmentIds.includes(treatmentId));
}

export function formatBRL(value: number): string {
  return `R$ ${value.toFixed(2).replace(".", ",").replace(/,00$/, ",00")}`;
}
