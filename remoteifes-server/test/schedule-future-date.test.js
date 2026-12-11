process.env.NODE_ENV = "test";
process.env.REMOTEIFES_DB_PATH = ":memory:";
process.env.TZ = "Pacific/Auckland";
process.env.RETENCAO_DIAS_AGENDAMENTOS = "90";

const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/app");
const db = require("../src/config/database");
const agendamentos = require("../src/services/agendamentosService");
const salas = require("../src/services/salasService");
const scheduler = require("../src/scheduler/schedulerService");
const { executarLimpezaRetencao } = require("../src/services/retencaoService");
const { dataAtualBrasiliaISO, horaAtualBrasilia, deslocarDataISO } = require("../src/utils/tempo");

const usuarioId = db.prepare("SELECT id FROM usuarios WHERE nivel = 3").get().id;
const avulso = "F-1";
const semanal = "F-2";

for (const sala of [avulso, semanal]) {
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES (?, ?, 'F', 1)").run(sala, sala);
}

function criar(data, campos = {}) {
  return agendamentos.criar({ sala: avulso, usuarioId, data, horaInicio: "09:00", horaFim: "10:00", temperatura: 24, ...campos });
}

function relogio(t, instante) {
  const horario = (iso) => new Date(iso).getTime();
  t.mock.timers.enable({ apis: ["Date"], now: horario(instante) });
  return (iso) => t.mock.timers.setTime(horario(iso));
}

test.beforeEach(() => db.exec("DELETE FROM agendamentos_execucoes; DELETE FROM agendamentos"));
test.after(() => db.close());

test("creates future bookings in date order and rejects past dates, invalid calendar dates and overlaps", (t) => {
  relogio(t, "2026-02-01T12:00:00-03:00");
  assert.equal(criar("2026-12-31").data, "2026-12-31");
  assert.equal(criar("2026-02-15").data, "2026-02-15");
  assert.equal(criar("2026-02-01").data, "2026-02-01");
  assert.deepEqual(agendamentos.listar({ sala: avulso }).map((ag) => ag.data), ["2026-02-01", "2026-02-15", "2026-12-31"]);
  assert.throws(() => criar("2026-02-15", { horaInicio: "09:30", horaFim: "11:00" }), /conflito.*2026-02-15/);
  assert.throws(() => criar("2027-01-01"), /até 31\/12\/2026/);
  assert.throws(() => criar("2026-01-31"), /até 31\/12\/2026/);
  for (const data of ["2026-02-30", "2026-04-31", "2026-13-01", "2026-02-00", "26-02-01", ["2026-02-01"]]) {
    assert.throws(() => criar(data), /informe uma data válida/);
  }
});

test("opens the new year at Brasília midnight regardless of the process time zone", (t) => {
  const avancar = relogio(t, "2027-01-01T02:59:00Z");
  for (const [ano, proximo] of [["2026", "2027"], ["2099", "2100"]]) {
    avancar(`${proximo}-01-01T02:59:00Z`);
    assert.equal(new Date().getFullYear(), Number(proximo));
    assert.equal(horaAtualBrasilia(), "23:59");
    assert.equal(agendamentos.opcoes().dataMaxima, `${ano}-12-31`);
    assert.equal(criar(`${ano}-12-31`).data, `${ano}-12-31`);
    assert.throws(() => criar(`${ano}-12-30`), new RegExp(`31/12/${ano}`));
    assert.throws(() => criar(`${proximo}-01-01`), new RegExp(`31/12/${ano}`));

    avancar(`${proximo}-01-01T03:00:00Z`);
    assert.equal(horaAtualBrasilia(), "00:00");
    assert.equal(agendamentos.opcoes().dataMaxima, `${proximo}-12-31`);
    assert.throws(() => criar(`${ano}-12-31`), new RegExp(`31/12/${proximo}`));
    assert.equal(criar(`${proximo}-01-01`).data, `${proximo}-01-01`);
    assert.equal(criar(`${proximo}-12-31`).data, `${proximo}-12-31`);
  }
  assert.throws(() => criar("2100-02-29"), /informe uma data válida/);
});

test("accepts Gregorian leap days and preserves leading zeroes in four-digit years", (t) => {
  const avancar = relogio(t, "2028-01-01T12:00:00Z");
  for (const ano of ["2028", "2400"]) {
    avancar(`${ano}-01-01T12:00:00Z`);
    assert.equal(agendamentos.opcoes().dataMaxima, `${ano}-12-31`);
    assert.equal(criar(`${ano}-02-29`).data, `${ano}-02-29`);
    assert.equal(deslocarDataISO(`${ano}-03-01`, -1), `${ano}-02-29`);
  }
  const hoje = dataAtualBrasiliaISO(new Date("0044-01-01T12:00:00Z"));
  assert.equal(hoje, "0044-01-01");
  assert.equal(agendamentos.erroDataAgendamento("0044-02-29", hoje), null);
  assert.equal(deslocarDataISO("0044-03-01", -1), "0044-02-29");
});

test("runs a one-off only on its date and a weekly booking only after its start", (t) => {
  const avancar = relogio(t, "2026-12-07T09:30:00-03:00");
  t.after(() => scheduler.pararScheduler());
  const data = "2026-12-14";
  const unica = criar(data);
  const recorrente = criar(data, { sala: semanal, diasSemana: [1] });

  scheduler.iniciarScheduler();
  assert.deepEqual(agendamentos.listarAtivosParaAgendador(), []);
  assert.deepEqual(agendamentos.listarDesligamentosPendentesDeOntem(), []);
  assert.deepEqual(agendamentos.salasComAgendamentoAtivo(), {});
  assert.equal(salas.bloqueioAtivo(avulso), null);
  assert.equal(salas.bloqueioAtivo(semanal), null);
  assert.equal(agendamentos.jaExecutadoHoje(unica.id, "ligar", "2026-12-07"), false);
  assert.equal(agendamentos.jaExecutadoHoje(recorrente.id, "ligar", "2026-12-07"), false);

  avancar(`${data}T09:30:00-03:00`);
  assert.equal(agendamentos.salasComAgendamentoAtivo()[avulso].agendamentoId, unica.id);
  assert.equal(salas.bloqueioAtivo(semanal).agendamentoId, recorrente.id);
  scheduler.iniciarScheduler();
  for (const ag of [unica, recorrente]) assert.equal(agendamentos.jaExecutadoHoje(ag.id, "ligar", data), true);

  avancar("2026-12-15T09:30:00-03:00");
  assert.deepEqual(agendamentos.listarDesligamentosPendentesDeOntem().map((ag) => [ag.id, ag.data]), [[unica.id, data], [recorrente.id, data]]);
  scheduler.iniciarScheduler();
  for (const ag of [unica, recorrente]) assert.equal(agendamentos.jaExecutadoHoje(ag.id, "desligar", data), true);

  avancar("2026-12-21T09:30:00-03:00");
  scheduler.iniciarScheduler();
  assert.equal(agendamentos.jaExecutadoHoje(unica.id, "ligar", "2026-12-21"), false);
  assert.equal(agendamentos.jaExecutadoHoje(recorrente.id, "ligar", "2026-12-21"), true);
});

test("retention ages one-offs by the booked Brasília date and preserves future rows", (t) => {
  const avancar = relogio(t, "2025-09-01T12:00:00-03:00");
  const passado = criar("2025-10-07");
  avancar("2026-01-05T12:00:00-03:00");
  const futura = criar("2026-01-06");
  executarLimpezaRetencao();
  assert.ok(agendamentos.buscarPorId(passado.id));
  assert.ok(agendamentos.buscarPorId(futura.id));

  avancar("2026-01-06T12:00:00-03:00");
  assert.equal(executarLimpezaRetencao().agendamentos_passados, 1);
  assert.equal(agendamentos.buscarPorId(passado.id), undefined);
  assert.ok(agendamentos.buscarPorId(futura.id));
});
