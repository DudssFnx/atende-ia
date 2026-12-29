// Store de agendamentos em memória — implementa TODAS as regras ESSENZA.
// Esta é a camada "servidor": as tools só chamam daqui, e nada que o modelo
// de IA diga pula estas validações.

import { BUSINESS_RULES, findProfessional, findTreatment, professionalsFor } from "./catalog.js";

export type BookingStatus = "active" | "cancelled";

export interface Booking {
  protocol: string;
  treatmentId: string;
  professionalName: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  phone: string;
  name: string;
  status: BookingStatus;
  origin: "ia_whatsapp" | "simulador" | "seed_demo";
  cancelReason?: string;
  demoSeed?: boolean;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; message: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const err = <T>(error: string, message: string): Result<T> => ({ ok: false, error, message });

export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

function dateFromStr(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function toDateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function minutes(time: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function toTimeStr(min: number): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(min / 60))}:${p(min % 60)}`;
}

export class BookingStore {
  private bookings: Booking[] = [];

  constructor(private now: () => Date = () => new Date(), seed = true) {
    if (seed) this.seedDemo();
  }

  todayStr(): string {
    return toDateStr(this.now());
  }

  private nextOpenDay(offset: number): Date {
    const d = new Date(this.now().getFullYear(), this.now().getMonth(), this.now().getDate() + offset);
    while (d.getDay() === BUSINESS_RULES.closedWeekday) d.setDate(d.getDate() + 1);
    return d;
  }

  /** Alguns horários ocupados demonstrativos, rotulados como seed_demo. */
  private seedDemo() {
    const day1 = toDateStr(this.nextOpenDay(1));
    const day2 = toDateStr(this.nextOpenDay(2));
    const seeds: Array<[string, string, string, string]> = [
      // [treatmentId, professional, date, time]
      ["limpeza", "Marina", day1, "09:00"],
      ["peeling", "Marina", day1, "14:00"],
      ["drenagem", "Sofia", day1, "10:00"],
      ["sobrancelhas", "Camila", day2, "09:00"],
    ];
    seeds.forEach(([treatmentId, professionalName, date, time], i) => {
      this.bookings.push({
        protocol: `ESZ-SEED${i + 1}`,
        treatmentId,
        professionalName,
        date,
        time,
        phone: `demo-seed-${i + 1}`,
        name: "Demonstração (horário ocupado)",
        status: "active",
        origin: "seed_demo",
        demoSeed: true,
      });
    });
  }

  private isPast(date: string, time: string): boolean {
    const d = dateFromStr(date);
    const min = minutes(time);
    if (!d || min === null) return true;
    const when = new Date(d.getFullYear(), d.getMonth(), d.getDate(), Math.floor(min / 60), min % 60);
    return when.getTime() <= this.now().getTime();
  }

  private overlaps(professionalName: string, date: string, startMin: number, durationMin: number, ignoreProtocol?: string): boolean {
    return this.bookings.some((b) => {
      if (b.status !== "active" || b.professionalName !== professionalName || b.date !== date) return false;
      if (ignoreProtocol && b.protocol === ignoreProtocol) return false;
      const t = findTreatment(b.treatmentId);
      const bStart = minutes(b.time);
      if (!t || bStart === null) return false;
      return startMin < bStart + t.durationMin && bStart < startMin + durationMin;
    });
  }

  /** Valida data contra janela de 14 dias e domingo fechado. */
  private validateDate(date: string): Result<true> {
    const d = dateFromStr(date);
    if (!d) return err("data_invalida", "Data inválida. Use o formato AAAA-MM-DD.");
    if (d.getDay() === BUSINESS_RULES.closedWeekday) return err("domingo_fechado", "Domingo a clínica está fechada.");
    const today = dateFromStr(this.todayStr())!;
    const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
    if (diff < 0) return err("data_passada", "Essa data já passou.");
    if (diff >= BUSINESS_RULES.windowDays) return err("fora_da_janela", `Só agendamos dentro de ${BUSINESS_RULES.windowDays} dias.`);
    return ok(true);
  }

  listFreeSlots(treatmentId: string, date: string, professionalName?: string): Result<{ date: string; slots: Array<{ professional: string; times: string[] }> }> {
    const treatment = findTreatment(treatmentId);
    if (!treatment) return err("tratamento_invalido", "Tratamento não encontrado no catálogo.");
    const dv = this.validateDate(date);
    if (!dv.ok) return dv;
    let pros = professionalsFor(treatment.id);
    if (professionalName) {
      const pro = findProfessional(professionalName);
      if (!pro || !pro.treatmentIds.includes(treatment.id)) {
        return err("profissional_invalida", "Essa profissional não realiza esse tratamento.");
      }
      pros = [pro];
    }
    const isToday = date === this.todayStr();
    const nowMin = this.now().getHours() * 60 + this.now().getMinutes();
    const result = pros.map((pro) => {
      const times: string[] = [];
      for (let m = BUSINESS_RULES.openHour * 60; m + treatment.durationMin <= BUSINESS_RULES.closeHour * 60; m += BUSINESS_RULES.gridMin) {
        if (isToday && m <= nowMin) continue;
        if (!this.overlaps(pro.name, date, m, treatment.durationMin)) times.push(toTimeStr(m));
      }
      return { professional: pro.name, times };
    });
    return ok({ date, slots: result });
  }

  createBooking(input: {
    treatmentId: string;
    professionalName: string;
    date: string;
    time: string;
    phone: string;
    name: string;
    origin?: Booking["origin"];
  }): Result<Booking> {
    const treatment = findTreatment(input.treatmentId);
    if (!treatment) return err("tratamento_invalido", "Tratamento não encontrado no catálogo.");
    const pro = findProfessional(input.professionalName);
    if (!pro) return err("profissional_invalida", "Profissional não encontrada.");
    if (!pro.treatmentIds.includes(treatment.id)) return err("profissional_invalida", `${pro.name} não realiza ${treatment.name}.`);
    const dv = this.validateDate(input.date);
    if (!dv.ok) return dv;
    const startMin = minutes(input.time);
    if (startMin === null) return err("horario_invalido", "Horário inválido. Use HH:MM.");
    if (startMin % BUSINESS_RULES.gridMin !== 0) return err("fora_da_grade", `Os horários seguem grade de ${BUSINESS_RULES.gridMin} minutos (ex.: 09:00, 09:30).`);
    if (startMin < BUSINESS_RULES.openHour * 60 || startMin + treatment.durationMin > BUSINESS_RULES.closeHour * 60) {
      return err("fora_do_expediente", `Funcionamos das ${BUSINESS_RULES.openHour}h às ${BUSINESS_RULES.closeHour}h e o tratamento precisa terminar até às ${BUSINESS_RULES.closeHour}h.`);
    }
    if (this.isPast(input.date, input.time)) return err("horario_passado", "Esse horário já passou.");
    const phone = normalizePhone(input.phone);
    if (phone.length < 10) return err("telefone_invalido", "Informe um telefone válido com DDD.");
    if (!input.name?.trim()) return err("nome_obrigatorio", "Informe o nome de quem vai ser atendido.");
    const sameDay = this.bookings.filter((b) => b.status === "active" && normalizePhone(b.phone) === phone && b.date === input.date);
    if (sameDay.length >= BUSINESS_RULES.maxActivePerPhonePerDay) {
      return err("limite_por_telefone", `Limite de ${BUSINESS_RULES.maxActivePerPhonePerDay} agendamentos ativos por telefone neste dia.`);
    }
    if (this.overlaps(pro.name, input.date, startMin, treatment.durationMin)) {
      return err("horario_ocupado", `${pro.name} já tem atendimento nesse horário. Consulte os horários livres.`);
    }
    let protocol = "";
    do {
      protocol = `ESZ-${Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X")}`;
    } while (this.bookings.some((b) => b.protocol === protocol));
    const booking: Booking = {
      protocol,
      treatmentId: treatment.id,
      professionalName: pro.name,
      date: input.date,
      time: input.time,
      phone,
      name: input.name.trim(),
      status: "active",
      origin: input.origin ?? "simulador",
    };
    this.bookings.push(booking);
    return ok(booking);
  }

  listByPhone(phone: string): Booking[] {
    const p = normalizePhone(phone);
    return this.bookings.filter((b) => normalizePhone(b.phone) === p && b.status === "active");
  }

  cancelBooking(input: { phone: string; protocol: string; reason: string }): Result<Booking> {
    if (!input.reason?.trim()) return err("motivo_obrigatorio", "O cancelamento exige um motivo.");
    const protocol = input.protocol.trim().toUpperCase();
    const booking = this.bookings.find((b) => b.protocol === protocol);
    if (!booking) return err("nao_encontrado", "Agendamento não encontrado com esse protocolo.");
    if (normalizePhone(booking.phone) !== normalizePhone(input.phone)) {
      return err("telefone_nao_confere", "O telefone não confere com o deste agendamento.");
    }
    if (booking.status !== "active") return err("ja_cancelado", "Esse agendamento já está cancelado.");
    booking.status = "cancelled";
    booking.cancelReason = input.reason.trim();
    return ok(booking);
  }

  all(): Booking[] {
    return [...this.bookings];
  }
}

/** Instância compartilhada do servidor/demo. */
export const store = new BookingStore();
