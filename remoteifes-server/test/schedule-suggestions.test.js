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
  for (let i = 0; i < 5; i++) registrar({ ativo: 1 });
  const [sugestao] = recomendar(ADMIN.id).sugestoes;
  assert.equal(sugestao.podeCriar, false);
  assert.match(sugestao.avisos.join(), /limite de 5 agendamentos ativos/);
  assert.throws(() => agendamentos.criar({ ...sugestao, data: HOJE, usuarioId: ADMIN.id }), /limite de 5/);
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

test("the route requires an administrator, ignores user overrides, and adds no audit event", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date() });
  registrar({ usuarioId: OUTRO.id, data: dataAtualBrasiliaISO() });
  assert.deepEqual(recomendar(ADMIN.id), { historico: 0, sugestoes: [] });
  assert.equal(recomendar(OUTRO.id).historico, 1);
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
    const auditoria = () => db.prepare("SELECT COUNT(*) AS n FROM auditoria_eventos").get().n;
    const eventos = auditoria();
    const rota = `${base}/agendamentos/recomendacoes?usuarioId=${OUTRO.id}&sala=R-1`;
    assert.equal((await fetch(rota)).status, 401);
    assert.equal((await fetch(rota, { headers: { Authorization: `Bearer ${comum}` } })).status, 403);
    const resp = await fetch(rota, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get("Cache-Control"), /no-store/);
    assert.deepEqual(await resp.json(), { ok: true, historico: 0, sugestoes: [] });
    assert.equal(auditoria(), eventos);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
