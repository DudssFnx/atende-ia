import { test } from "node:test";
import assert from "node:assert/strict";
import { BookingStore, toDateStr } from "../src/booking.js";

// Relógio fixo: quarta-feira 2026-12-30 08:00 (local) — determinístico.
const fixedNow = () => new Date(2026, 11, 30, 8, 0, 0);
const store = () => new BookingStore(fixedNow, false);

function day(offset: number): string {
  const d = new Date(2026, 11, 30 + offset);
  return toDateStr(d);
}
// 2026-12-30 é quarta; +4 = 2027-01-03 é domingo.
const SUNDAY = "2027-01-03";

const base = { treatmentId: "limpeza", professionalName: "Marina", phone: "11999990001", name: "Teste" };

test("grade de 30min: horário fora da grade é rejeitado", () => {
  const s = store();
  const r = s.createBooking({ ...base, date: day(1), time: "09:15" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "fora_da_grade");
});

test("domingo fechado: consultar e agendar falham", () => {
  const s = store();
  const slots = s.listFreeSlots("limpeza", SUNDAY);
  assert.equal(slots.ok, false);
  if (!slots.ok) assert.equal(slots.error, "domingo_fechado");
  const r = s.createBooking({ ...base, date: SUNDAY, time: "09:00" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "domingo_fechado");
});

test("horário passado é rejeitado", () => {
  const s = store();
  // hoje é 2026-12-30, agora 08:00 -> um horário ontem está no passado e fora da janela válida
  const past = s.createBooking({ ...base, date: day(-1), time: "10:00" });
  assert.equal(past.ok, false);
  // hoje às 07:00 também é passado (e fora do expediente)
  const earlier = s.listFreeSlots("limpeza", day(0));
  assert.equal(earlier.ok, true);
  if (earlier.ok) {
    const marina = earlier.value.slots.find((g) => g.professional === "Marina")!;
    assert.ok(!marina.times.includes("07:00"));
    assert.ok(marina.times.every((t) => t >= "09:00"));
  }
});

test("fora da janela de 14 dias é rejeitado", () => {
  const s = store();
  const r = s.createBooking({ ...base, date: day(20), time: "09:00" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "fora_da_janela");
});

test("sobreposição por profissional respeitando a duração", () => {
  const s = store();
  const first = s.createBooking({ ...base, date: day(1), time: "09:00" }); // limpeza 60min: 09:00-10:00
  assert.equal(first.ok, true);
  const overlap = s.createBooking({ ...base, phone: "11999990002", date: day(1), time: "09:30" });
  assert.equal(overlap.ok, false);
  if (!overlap.ok) assert.equal(overlap.error, "horario_ocupado");
  const after = s.createBooking({ ...base, phone: "11999990002", date: day(1), time: "10:00" });
  assert.equal(after.ok, true);
  // outra profissional no mesmo horário não conflita
  const other = s.createBooking({ treatmentId: "limpeza", professionalName: "Camila", phone: "11999990003", name: "Teste", date: day(1), time: "09:00" });
  assert.equal(other.ok, true);
});

test("tratamento precisa terminar até às 19h", () => {
  const s = store();
  const r = s.createBooking({ ...base, date: day(1), time: "18:30" }); // 60min terminaria 19:30
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "fora_do_expediente");
  const okShort = s.createBooking({ treatmentId: "sobrancelhas", professionalName: "Camila", phone: "11999990004", name: "Teste", date: day(1), time: "18:30" }); // 30min -> 19:00
  assert.equal(okShort.ok, true);
});

test("máximo de 3 agendamentos ativos por telefone por dia", () => {
  const s = store();
  const phone = "11988887777";
  const bookings: Array<[string, string, string]> = [
    ["limpeza", "Marina", "09:00"],
    ["hidratacao", "Camila", "11:00"],
    ["peeling", "Marina", "14:00"],
  ];
  for (const [treatmentId, professionalName, time] of bookings) {
    const r = s.createBooking({ treatmentId, professionalName, phone, name: "Teste", date: day(1), time });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const fourth = s.createBooking({ treatmentId: "sobrancelhas", professionalName: "Camila", phone, name: "Teste", date: day(1), time: "16:00" });
  assert.equal(fourth.ok, false);
  if (!fourth.ok) assert.equal(fourth.error, "limite_por_telefone");
  // outro dia pode
  const otherDay = s.createBooking({ treatmentId: "sobrancelhas", professionalName: "Camila", phone, name: "Teste", date: day(2), time: "16:00" });
  assert.equal(otherDay.ok, true);
});

test("protocolo é único e no formato ESZ-XXXX", () => {
  const s = store();
  const protocols = new Set<string>();
  for (let i = 0; i < 8; i++) {
    const r = s.createBooking({ ...base, phone: `1197777000${i}`, date: day(1), time: `${String(9 + i).padStart(2, "0")}:00` });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.match(r.value.protocol, /^ESZ-[A-Z0-9]{4}$/);
      assert.ok(!protocols.has(r.value.protocol), "protocolo repetido");
      protocols.add(r.value.protocol);
    }
  }
});

test("cancelamento exige telefone + protocolo + motivo e libera a vaga", () => {
  const s = store();
  const created = s.createBooking({ ...base, date: day(1), time: "09:00" });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const protocol = created.value.protocol;

  const noReason = s.cancelBooking({ phone: base.phone, protocol, reason: "" });
  assert.equal(noReason.ok, false);
  if (!noReason.ok) assert.equal(noReason.error, "motivo_obrigatorio");

  const wrongPhone = s.cancelBooking({ phone: "11911112222", protocol, reason: "imprevisto" });
  assert.equal(wrongPhone.ok, false);
  if (!wrongPhone.ok) assert.equal(wrongPhone.error, "telefone_nao_confere");

  const wrongProtocol = s.cancelBooking({ phone: base.phone, protocol: "ESZ-ZZZZ", reason: "imprevisto" });
  assert.equal(wrongProtocol.ok, false);

  const done = s.cancelBooking({ phone: base.phone, protocol, reason: "imprevisto" });
  assert.equal(done.ok, true);
  assert.equal(s.listByPhone(base.phone).length, 0);

  // vaga liberada: outra pessoa agenda o mesmo horário
  const rebook = s.createBooking({ ...base, phone: "11966665555", date: day(1), time: "09:00" });
  assert.equal(rebook.ok, true);
});

test("profissional que não realiza o tratamento é rejeitada", () => {
  const s = store();
  const r = s.createBooking({ treatmentId: "peeling", professionalName: "Sofia", phone: "11955554444", name: "Teste", date: day(1), time: "09:00" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error, "profissional_invalida");
});

test("seed demonstrativo ocupa horários e está rotulado", () => {
  const s = new BookingStore(fixedNow, true);
  const seeds = s.all().filter((b) => b.demoSeed);
  assert.ok(seeds.length >= 3);
  assert.ok(seeds.every((b) => b.origin === "seed_demo"));
});
