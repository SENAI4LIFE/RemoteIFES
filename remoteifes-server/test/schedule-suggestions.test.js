process.env.REMOTEIFES_DB_PATH = ":memory:";
process.env.NODE_ENV = "test";
process.env.AGENDAMENTOS_MAX_ATIVOS_POR_USUARIO = "5";
process.env.RETENCAO_DIAS_AGENDAMENTOS = "90";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const app = require("../src/app");
const db = require("../src/config/database");
const agendamentos = require("../src/services/agendamentosService");
const configuracoes = require("../src/services/configuracoesService");
const usuarios = require("../src/services/usuariosService");
const { recomendar } = require("../src/services/recomendacoesAgendamentoService");
const { dataAtualBrasiliaISO } = require("../src/utils/tempo");

const HOJE = "2026-12-14";
const AGORA = new Date(`${HOJE}T07:00:00-03:00`);
const SUPERADMIN = db.prepare("SELECT id, nivel FROM usuarios WHERE nivel = 3").get();
const SENHA = "senha-ficticia-123";
const ADMIN = usuarios.criar({ usuario: "admin-fixture", nome: "Operador de teste", senha: SENHA, isAdmin: true }, SUPERADMIN);
const OUTRO = usuarios.criar({ usuario: "outro-fixture", nome: "Outro operador de teste", senha: SENHA, isAdmin: true }, SUPERADMIN);
const COMUM = usuarios.criar({ usuario: "comum-fixture", nome: "Conta de teste", senha: SENHA }, SUPERADMIN);
const salas = ["R-1", "R-2", "R-3", "R-4"];

for (const sala of salas) {
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES (?, ?, 'R', 1)").run(sala, sala);
}

function registrar({
  sala = "R-1", usuarioId = ADMIN.id, data = "2026-12-07", horaInicio = "09:00", horaFim = "10:00",
  temperatura = 24, modo = "reserva", ligarInicio = null, ligarFim = null, diasSemanais = null,
  ativo = 0, criadoEm = `${data} 12:00:00`,
} = {}) {
  return db.prepare(`
    INSERT INTO agendamentos (sala, usuarioId, data, horaInicio, horaFim, temperatura, modo,
      ligarInicio, ligarFim, diasSemanais, ativo, criadoEm)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(sala, usuarioId, data, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, diasSemanais, ativo, criadoEm);
}

test.beforeEach(() => {
  db.exec("DELETE FROM agendamentos; UPDATE salas SET temperaturaMinima = NULL, temperaturaMaxima = NULL WHERE bloco = 'R'");
  configuracoes.validarEAtualizar({ agendamentosSemanais: false, desligamentoDiario: { ativo: false } }, SUPERADMIN);
});

test("ranks weekday occurrences above equal frequencies and breaks ties by recency", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  registrar({ sala: "R-2", data: "2026-12-04", horaFim: "11:00", diasSemanais: "1,3" });
  registrar({ sala: "R-2", data: "2026-12-07", horaFim: "11:00" });
  registrar({
    sala: "R-2", data: "2026-12-10", horaFim: "11:00", temperatura: 25, modo: "ligar_intervalo",
    ligarInicio: "09:30", ligarFim: "10:30",
  });
  for (const data of ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]) {
    registrar({ sala: "R-3", data, horaFim: "09:30" });
  }
  for (const data of ["2026-12-07", "2026-12-08", "2026-12-09"]) {
    registrar({ sala: "R-4", data, horaFim: "10:30" });
  }
  registrar({ sala: "R-1", data: "2026-12-12", horaInicio: "12:00", horaFim: "13:00" });
  registrar({ sala: "R-1", data: "2026-12-13", horaInicio: "12:00", horaFim: "13:00" });
  const resultado = recomendar(ADMIN.id);
  assert.equal(resultado.historico, 12);
  assert.equal(resultado.salaFrequente, "R-2");
  assert.equal(resultado.horaInicioFrequente, "09:00");
  assert.equal(resultado.duracaoTipicaMin, 120);
  assert.deepEqual(resultado.sugestoes.map(({ sala, origem, ocorrencias }) => [sala, origem, ocorrencias]), [
    ["R-1", "repetir_ultimo", 2],
    ["R-2", "padrao_dia_semana", 3],
    ["R-3", "padrao_frequente", 4],
  ]);
  assert.deepEqual(resultado.sugestoes[1], {
    sala: "R-2", horaInicio: "09:00", horaFim: "11:00", temperatura: 25, modo: "ligar_intervalo",
    ligarInicio: "09:30", ligarFim: "10:30", origem: "padrao_dia_semana", ocorrencias: 3, avisos: [], podeCriar: true,
  });
});

test("uses overall history and the middle pair of durations when today's weekday has no history", () => {
  registrar({ data: "2026-12-08", horaFim: "11:01" });
  registrar({ sala: "R-2", data: "2026-12-09", horaInicio: "10:00", horaFim: "11:00" });
  registrar({ data: "2026-12-10", horaFim: "13:00" });
  registrar({ sala: "R-2", data: "2026-12-11", horaInicio: "10:00", horaFim: "11:00" });
  const resultado = recomendar(ADMIN.id, AGORA);
  assert.equal(resultado.salaFrequente, "R-2");
  assert.equal(resultado.horaInicioFrequente, "10:00");
  assert.equal(resultado.duracaoTipicaMin, 90.5);
  assert.deepEqual(resultado.sugestoes.map(({ horaFim }) => horaFim), ["11:00", "13:00", "11:01"]);
});

test("omits past windows and own active coverage and clamps to the current room limit", () => {
  registrar({ data: "2026-12-13", horaInicio: "06:00", horaFim: "07:00" });
  registrar({ sala: "R-2", horaInicio: "09:00", horaFim: "10:00" });
  registrar({ sala: "R-2", data: HOJE, ativo: 1, horaInicio: "08:00", horaFim: "11:00" });
  registrar({ sala: "R-3", temperatura: 23, horaInicio: "06:30", horaFim: "07:30" });
  db.prepare("UPDATE salas SET temperaturaMinima = 24 WHERE sala = 'R-3'").run();
  const { sugestoes } = recomendar(ADMIN.id, AGORA);
  assert.equal(sugestoes.length, 1);
  assert.equal(sugestoes[0].sala, "R-3");
  assert.equal(sugestoes[0].temperatura, 24);
  assert.equal(sugestoes[0].podeCriar, true);
  assert.match(sugestoes[0].avisos.join(), /Temperatura ajustada para 24 °C/);
});

test("checks the shutdown and conflicts without using other users' history or identities", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ desligamentoDiario: { ativo: true, hora: "21:00" } }, SUPERADMIN);
  registrar({ sala: "R-1", horaInicio: "20:00", horaFim: "22:00", modo: "ligar_completo" });
  registrar({
    sala: "R-2", horaInicio: "20:00", horaFim: "22:00", modo: "ligar_intervalo",
    ligarInicio: "20:00", ligarFim: "21:00",
  });
  registrar({ sala: "R-3", horaInicio: "20:00", horaFim: "22:00" });
  registrar({ usuarioId: OUTRO.id, sala: "R-4", data: "2026-12-13" });
  registrar({ usuarioId: OUTRO.id, sala: "R-1", data: HOJE, ativo: 1, horaInicio: "21:30", horaFim: "23:00" });

  const resultado = recomendar(ADMIN.id);
  assert.equal(resultado.historico, 3);
  const bloqueada = resultado.sugestoes.find(({ sala }) => sala === "R-1");
  assert.equal(bloqueada.podeCriar, false);
  assert.equal(bloqueada.avisos.length, 2);
  assert.match(bloqueada.avisos[0], /desligamento diário das 21:00/);
  assert.match(bloqueada.avisos[1], /conflito.*\(21:30–23:00\)/);
  assert.doesNotMatch(JSON.stringify(resultado), /Outro operador|outro-fixture|usuarioId|R-4/);
  assert.throws(() => agendamentos.criar({ ...bloqueada, usuarioId: ADMIN.id, data: HOJE }), /desligamento diário/);
  assert.throws(() => agendamentos.criar({ ...bloqueada, modo: "reserva", usuarioId: ADMIN.id, data: HOJE }), /conflito/);
  for (const sugestao of resultado.sugestoes.filter(({ sala }) => sala !== "R-1")) {
    assert.equal(sugestao.podeCriar, true);
    assert.equal(agendamentos.criar({ ...sugestao, data: HOJE, usuarioId: ADMIN.id }).diasSemanais, null);
  }
});

test("honors the weekly toggle for conflicts and for own coverage", () => {
  registrar({ sala: "R-1" });
  registrar({ sala: "R-1", usuarioId: OUTRO.id, ativo: 1, diasSemanais: "1" });
  registrar({ sala: "R-2", ativo: 1, diasSemanais: "1" });
  registrar({ sala: "R-3", ativo: 1, diasSemanais: "3" });
  assert.deepEqual(recomendar(ADMIN.id, AGORA).sugestoes.map(({ podeCriar }) => podeCriar), [true, true, true]);

  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  const { sugestoes } = recomendar(ADMIN.id, AGORA);
  assert.deepEqual(sugestoes.map(({ sala, podeCriar }) => [sala, podeCriar]), [["R-3", true], ["R-1", false]]);
  assert.match(sugestoes[1].avisos.join(), /conflito/);
});

test("keeps a suggestion blocked when a one-off outside its window suppresses own weekly coverage", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  registrar({ horaInicio: "08:00", horaFim: "12:00", diasSemanais: "1", ativo: 1 });
  registrar({ data: "2026-12-12", horaInicio: "09:00", horaFim: "10:00" });
  registrar({ usuarioId: OUTRO.id, data: HOJE, horaInicio: "11:00", horaFim: "12:00", ativo: 1 });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  const { sugestoes } = recomendar(ADMIN.id, AGORA);
  assert.equal(sugestoes[0].origem, "repetir_ultimo");
  assert.equal(sugestoes[0].podeCriar, false);
  assert.match(sugestoes[0].avisos.join(), /08:00–12:00/);
  assert.throws(() => agendamentos.criar({ ...sugestoes[0], data: HOJE, usuarioId: ADMIN.id }), /conflito/);
});

function registrarSemanas(opcoes = {}, datas = ["2026-11-23", "2026-11-30", "2026-12-07"]) {
  for (const data of datas) registrar({ ...opcoes, data });
}

function sugeridaSemanal() {
  return recomendar(ADMIN.id).sugestoes.find(({ origem }) => origem === "semanal");
}

test("requires three distinct weeks of personal one-off history on the same weekday and the weekly toggle", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas({}, ["2026-11-30", "2026-12-07", "2026-12-07", "2026-12-08"]);
  registrar({ data: "2026-11-23", diasSemanais: "1" });
  registrar({ data: "2026-11-23", usuarioId: OUTRO.id });
  assert.equal(sugeridaSemanal(), undefined);
  registrar({ data: "2026-11-23" });
  assert.deepEqual(sugeridaSemanal(), {
    sala: "R-1", horaInicio: "09:00", horaFim: "10:00", temperatura: 24, modo: "reserva",
    ligarInicio: null, ligarFim: null, origem: "semanal", ocorrencias: 3, avisos: [],
    podeCriar: true, data: HOJE, diasSemana: [1],
  });
  configuracoes.validarEAtualizar({ agendamentosSemanais: false }, SUPERADMIN);
  assert.equal(sugeridaSemanal(), undefined);
});

test("counts ISO weeks across the year boundary", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-14T07:00:00-03:00") });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas({}, ["2026-12-21", "2026-12-28", "2027-01-04"]);
  registrarSemanas({}, ["2026-12-27", "2027-01-03", "2027-01-10"]);
  const semanal = sugeridaSemanal();
  assert.deepEqual(semanal.diasSemana, [0, 1]);
  assert.equal(semanal.ocorrencias, 3);
  assert.equal(semanal.data, "2027-01-14");
});

test("ranks weekly patterns by distinct qualifying weeks then recency, after the latest suggestion", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas({ sala: "R-1" }, ["2026-11-30", "2026-12-07", HOJE, HOJE, HOJE]);
  registrarSemanas({ sala: "R-2" }, ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"]);
  registrarSemanas({ sala: "R-3" }, ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-11"]);
  registrar({ sala: "R-4", data: HOJE, criadoEm: `${HOJE} 13:00:00` });
  const { sugestoes } = recomendar(ADMIN.id);
  assert.equal(sugestoes.length, 3);
  assert.equal(sugestoes[0].origem, "repetir_ultimo");
  assert.equal(sugestoes[0].sala, "R-4");
  assert.equal(sugestoes[1].origem, "semanal");
  assert.equal(sugestoes[1].sala, "R-3");
  assert.equal(sugestoes[1].ocorrencias, 4);
  assert.notEqual(sugestoes[2].origem, "semanal");
});

test("combines qualifying weekdays and drops days contained in the user's active weekly schedules", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas();
  registrarSemanas({}, ["2026-11-26", "2026-12-03", "2026-12-10"]);
  registrar({ data: "2026-12-09" });
  assert.deepEqual(sugeridaSemanal().diasSemana, [1, 4]);
  assert.equal(sugeridaSemanal().ocorrencias, 3);
  registrar({ horaInicio: "08:00", horaFim: "11:00", diasSemanais: "1", ativo: 1 });
  assert.deepEqual(sugeridaSemanal().diasSemana, [4]);
  assert.equal(sugeridaSemanal().podeCriar, true);
  registrar({ diasSemanais: "4", ativo: 1 });
  assert.equal(sugeridaSemanal(), undefined);
});

test("blocks weekly suggestions on shared weekdays without disclosing other users", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas();
  registrarSemanas({}, ["2026-11-26", "2026-12-03", "2026-12-10"]);
  const conflito = { usuarioId: OUTRO.id, ativo: 1, horaInicio: "09:30", horaFim: "10:30" };
  registrar({ ...conflito, data: "2026-12-10" });
  registrar({ ...conflito, data: "2026-12-15" });
  assert.equal(sugeridaSemanal().podeCriar, true);

  for (const [campos, quando] of [[{ diasSemanais: "2,4" }, "toda qui"], [{ data: "2026-12-17" }, "em 2026-12-17"]]) {
    const { lastInsertRowid } = registrar({ ...conflito, ...campos });
    const sugestao = sugeridaSemanal();
    assert.equal(sugestao.podeCriar, false);
    assert.deepEqual(sugestao.avisos, [`Horário em conflito com outro agendamento ${quando} (09:30–10:30).`]);
    assert.throws(() => agendamentos.criar({ ...sugestao, usuarioId: ADMIN.id }), /conflito/);
    db.prepare("DELETE FROM agendamentos WHERE id = ?").run(lastInsertRowid);
  }
});

test("checks shutdown and clamps temperature before creating an elapsed weekly reservation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(`${HOJE}T23:00:00-03:00`) });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true, desligamentoDiario: { ativo: true, hora: "21:00" } }, SUPERADMIN);
  db.prepare("UPDATE salas SET temperaturaMinima = 24 WHERE sala = 'R-1'").run();
  registrarSemanas({ horaInicio: "20:00", horaFim: "22:00", temperatura: 23, modo: "ligar_completo" });
  registrar({
    data: "2026-12-07", horaInicio: "20:00", horaFim: "22:00", temperatura: 23, modo: "ligar_intervalo",
    ligarInicio: "20:30", ligarFim: "21:30",
  });
  const bloqueada = sugeridaSemanal();
  assert.equal(bloqueada.podeCriar, false);
  assert.equal(bloqueada.temperatura, 24);
  assert.equal(bloqueada.modo, "ligar_intervalo");
  assert.equal(bloqueada.ligarInicio, "20:30");
  assert.equal(bloqueada.ligarFim, "21:30");
  assert.match(bloqueada.avisos[0], /desligamento diário das 21:00/);
  assert.match(bloqueada.avisos[1], /Temperatura ajustada para 24 °C/);
  assert.throws(() => agendamentos.criar({ ...bloqueada, usuarioId: ADMIN.id }), /desligamento diário/);

  db.prepare("UPDATE agendamentos SET modo = 'reserva' WHERE sala = 'R-1'").run();
  const sugestao = sugeridaSemanal();
  assert.equal(sugestao.podeCriar, true);
  assert.deepEqual(recomendar(ADMIN.id).sugestoes, [sugestao]);
  const criada = agendamentos.criar({ ...sugestao, usuarioId: ADMIN.id });
  assert.equal(criada.diasSemanais, "1");
  assert.equal(criada.data, HOJE);
  assert.equal(criada.temperatura, 24);
  assert.equal(criada.modo, "reserva");
});

test("checks the active cap and turn-on interval for a weekly suggestion", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas({ modo: "ligar_intervalo", ligarInicio: "08:30", ligarFim: "09:30" });
  for (let i = 0; i < 5; i++) registrar({ sala: "R-2", ativo: 1 });
  const sugestao = sugeridaSemanal();
  assert.equal(sugestao.podeCriar, false);
  assert.match(sugestao.avisos[0], /limite de 5 agendamentos ativos/);
  assert.match(sugestao.avisos[1], /dentro do período reservado/);
});

test("blocks a suggestion whose stored turn-on interval falls outside its reservation", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  registrar({ modo: "ligar_intervalo", ligarInicio: "08:30", ligarFim: "09:30" });
  const [sugestao] = recomendar(ADMIN.id).sugestoes;
  assert.equal(sugestao.podeCriar, false);
  assert.match(sugestao.avisos.join(), /dentro do período reservado/);
  assert.throws(() => agendamentos.criar({ ...sugestao, data: HOJE, usuarioId: ADMIN.id }), /dentro do período reservado/);
});

test("warns when the active schedule limit is reached", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  for (let i = 0; i < 5; i++) registrar({ ativo: 1, data: i === 0 ? "2026-12-30" : "2026-12-07" });
  const [sugestao] = recomendar(ADMIN.id).sugestoes;
  assert.equal(sugestao.podeCriar, false);
  assert.match(sugestao.avisos.join(), /limite de 5 agendamentos ativos/);
  assert.throws(() => agendamentos.criar({ ...sugestao, data: HOJE, usuarioId: ADMIN.id }), /limite de 5/);
});

test("reactivation respects the per-user active schedule limit", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  const pausado = registrar({ data: "2026-12-30", horaInicio: "14:00", horaFim: "15:00" }).lastInsertRowid;
  for (let i = 0; i < 5; i++) registrar({ ativo: 1, data: "2026-12-30", horaInicio: `0${i}:00`, horaFim: `0${i}:30` });
  assert.throws(() => agendamentos.alternar(pausado, true, ADMIN), /limite de 5 agendamentos ativos/);
  assert.equal(agendamentos.buscarPorId(pausado).ativo, 0);
  const ativo = db.prepare("SELECT id FROM agendamentos WHERE ativo = 1 LIMIT 1").get().id;
  assert.equal(agendamentos.alternar(ativo, true, ADMIN).ativo, 1, "an already active schedule stays active");
  agendamentos.alternar(ativo, false, ADMIN);
  assert.equal(agendamentos.alternar(pausado, true, ADMIN).ativo, 1, "below the limit it is reactivated");
});

test("keeps up to 200 recent rows for existing rooms and respects retention", () => {
  registrar({ data: "2026-08-03", sala: "R-1" });
  registrar({ data: "2026-08-03", sala: "R-2", diasSemanais: "1" });
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    registrar({ sala: "R-REMOVIDA" });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  assert.deepEqual(recomendar(ADMIN.id, AGORA).sugestoes.map(({ sala }) => sala), ["R-2"]);
  for (let i = 0; i < 202; i++) registrar({ sala: "R-3" });
  registrar({ sala: "R-4", data: "2026-12-01", criadoEm: "2026-12-08 12:00:00" });
  const resultado = recomendar(ADMIN.id, AGORA);
  assert.equal(resultado.historico, 200);
  assert.deepEqual(resultado.sugestoes.map(({ sala, ocorrencias }) => [sala, ocorrencias]), [["R-4", 1], ["R-3", 199]]);
});

test("uses the requested weekday and includes elapsed clock times only on future dates", () => {
  const terca = "2026-12-15";
  const agora = new Date(`${HOJE}T12:00:00-03:00`);
  registrar({ sala: "R-1", data: "2026-12-07", horaFim: "11:00", modo: "ligar_completo" });
  registrar({ sala: "R-2", data: "2026-12-08", horaInicio: "06:00", horaFim: "06:30" });
  registrar({ sala: "R-2", data: "2026-12-01", horaInicio: "06:00", horaFim: "06:30" });
  registrar({ sala: "R-3", data: "2026-12-13", horaFim: "11:00" });
  registrar({ sala: "R-4", data: terca, ativo: 1 });
  registrar({ sala: "R-1", data: terca, usuarioId: OUTRO.id, ativo: 1 });
  registrar({ sala: "R-3", data: HOJE, usuarioId: OUTRO.id, ativo: 1 });

  assert.deepEqual(recomendar(ADMIN.id, agora).sugestoes, []);
  const resultado = recomendar(ADMIN.id, agora, terca);
  assert.equal(resultado.historico, 4);
  assert.equal(resultado.salaFrequente, "R-2");
  assert.equal(resultado.horaInicioFrequente, "06:00");
  assert.equal(resultado.duracaoTipicaMin, 30);
  assert.deepEqual(resultado.sugestoes.map(({ sala, origem, podeCriar }) => [sala, origem, podeCriar]), [
    ["R-3", "repetir_ultimo", true], ["R-2", "padrao_dia_semana", true], ["R-1", "padrao_frequente", false],
  ]);
  assert.match(resultado.sugestoes[2].avisos.join(), /conflito/);

  configuracoes.validarEAtualizar({ agendamentosSemanais: true, desligamentoDiario: { ativo: true, hora: "10:00" } }, SUPERADMIN);
  registrar({ sala: "R-2", data: terca, ativo: 1, diasSemanais: "2", horaInicio: "06:00", horaFim: "06:30" });
  const { sugestoes } = recomendar(ADMIN.id, agora, terca);
  assert.deepEqual(sugestoes.map(({ sala }) => sala), ["R-3", "R-1"]);
  assert.match(sugestoes[1].avisos.join(), /desligamento diário das 10:00/);
});

test("starts weekly suggestions on the chosen date and considers only overlapping future one-offs", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: AGORA });
  configuracoes.validarEAtualizar({ agendamentosSemanais: true }, SUPERADMIN);
  registrarSemanas();
  const data = "2026-12-22";
  registrar({ data: "2026-12-21", usuarioId: OUTRO.id, ativo: 1 });
  const sugerida = () => recomendar(ADMIN.id, AGORA, data).sugestoes.find(({ origem }) => origem === "semanal");
  assert.equal(sugerida().data, data);
  assert.equal(sugerida().podeCriar, true);

  registrar({ data: "2026-12-29", ativo: 1, diasSemanais: "1" });
  assert.match(sugerida().avisos.join(), /conflito.*toda seg/);
  registrar({ data: "2026-12-28", usuarioId: OUTRO.id, ativo: 1 });
  assert.match(sugerida().avisos.join(), /conflito.*em 2026-12-28/);
});

test("the route requires an administrator, ignores user overrides, and adds no audit event", async (t) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    async function token(usuario) {
      const resp = await fetch(`${base}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usuario, senha: SENHA }),
      });
      assert.equal(resp.status, 200);
      return (await resp.json()).token;
    }
    const comum = await token(COMUM.usuario);
    const admin = await token(ADMIN.usuario);
    t.mock.timers.enable({ apis: ["Date"], now: AGORA });
    const login = AGORA.toISOString().slice(0, 19).replace("T", " ");
    db.prepare("UPDATE sessoes SET login = ?, ultimoUso = ? WHERE usuarioId IN (?, ?)").run(login, login, COMUM.id, ADMIN.id);
    registrar({ usuarioId: OUTRO.id, data: dataAtualBrasiliaISO() });
    assert.deepEqual(recomendar(ADMIN.id), { historico: 0, sugestoes: [] });
    assert.equal(recomendar(OUTRO.id).historico, 1);
    const auditoria = () => db.prepare("SELECT COUNT(*) AS n FROM auditoria_eventos").get().n;
    const eventos = auditoria();
    const rota = `${base}/agendamentos/recomendacoes?usuarioId=${OUTRO.id}&sala=R-1`;
    assert.equal((await fetch(rota)).status, 401);
    assert.equal((await fetch(rota, { headers: { Authorization: `Bearer ${comum}` } })).status, 403);
    const buscar = (consulta = "") => fetch(`${rota}${consulta}`, { headers: { Authorization: `Bearer ${admin}` } });
    const resp = await buscar();
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get("Cache-Control"), /no-store/);
    assert.deepEqual(await resp.json(), { ok: true, historico: 0, sugestoes: [] });
    const futuro = await buscar("&data=2026-12-31");
    assert.equal(futuro.status, 200);
    assert.deepEqual(await futuro.json(), { ok: true, historico: 0, sugestoes: [] });
    registrar({ sala: "R-2", horaInicio: "06:00", horaFim: "06:30" });
    assert.deepEqual((await (await buscar()).json()).sugestoes, []);
    assert.deepEqual((await (await buscar("&data=2026-12-31")).json()).sugestoes.map(({ sala }) => sala), ["R-2"]);
    for (const [consulta, erro] of [
      ["&data=2026-02-30", "informe uma data válida (AAAA-MM-DD) para o agendamento"],
      ["&data=2026-12-14&data=2026-12-15", "informe uma data válida (AAAA-MM-DD) para o agendamento"],
      ["&data=2026-12-13", "o agendamento deve ser para hoje ou uma data até 31/12/2026"],
      ["&data=2027-01-01", "o agendamento deve ser para hoje ou uma data até 31/12/2026"],
    ]) {
      const invalido = await buscar(consulta);
      assert.equal(invalido.status, 400);
      assert.deepEqual(await invalido.json(), { ok: false, erro });
    }
    const opcoes = await fetch(`${base}/agendamentos/opcoes`, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(opcoes.status, 200);
    assert.equal((await opcoes.json()).dataMaxima, "2026-12-31");
    assert.equal(auditoria(), eventos);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
