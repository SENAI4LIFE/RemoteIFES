process.env.REMOTEIFES_DB_PATH = ":memory:";
process.env.NODE_ENV = "test";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const db = require("../src/config/database");
const app = require("../src/app");
const agendamentos = require("../src/services/agendamentosService");
const salasService = require("../src/services/salasService");
const configuracoesService = require("../src/services/configuracoesService");
const { executarLimpezaRetencao } = require("../src/services/retencaoService");
const { ativarDesligamentoDiarioPadrao, ativarAgendamentosSemanaisPadrao } = require("../src/db/seed");

const SUPERADMIN = { id: 1, nivel: 3, usuario: "superadmin" };

function local(dataISO, hora) {
  return new Date(`${dataISO}T${hora}:00-03:00`);
}

function sala(codigo) {
  db.prepare("INSERT OR REPLACE INTO salas (sala, nome, bloco, andar) VALUES (?, ?, 'W', 1)").run(codigo, codigo);
}

function semanais(ativo) {
  configuracoesService.validarEAtualizar({ agendamentosSemanais: ativo }, SUPERADMIN);
}

function superadminId() {
  return db.prepare("SELECT id FROM usuarios WHERE nivel = 3").get().id;
}

test("weekly schedules default to enabled without a stored setting", () => {
  assert.equal(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'agendamentosSemanais'").get(), undefined);
  assert.equal(configuracoesService.obter().agendamentosSemanais, true);
});

test("weekly schedules are refused while disabled and accepted once the administration enables them", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-07", "08:00") });
  sala("W-1");
  const base = { sala: "W-1", usuarioId: superadminId(), data: "2026-12-07", horaInicio: "08:00", horaFim: "10:00", temperatura: 24 };
  semanais(false);
  assert.equal(configuracoesService.obter().agendamentosSemanais, false);
  assert.throws(() => agendamentos.criar({ ...base, diasSemana: [1, 3] }), /semanais estão desativados/);
  semanais(true);
  assert.throws(() => agendamentos.criar({ ...base, diasSemana: [7] }), /dias da semana inválidos/);
  assert.throws(() => agendamentos.criar({ ...base, diasSemana: "1,3" }), /dias da semana inválidos/);
  const ag = agendamentos.criar({ ...base, diasSemana: [3, 1, 3] });
  assert.equal(ag.diasSemanais, "1,3");
  const [saida] = agendamentos.listar({ sala: "W-1" });
  assert.deepEqual(saida.diasSemana, [1, 3]);
});

test("a weekly schedule occurs on its weekdays from its start date and only while enabled", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-07", "08:00") });
  const ag = db.prepare("SELECT * FROM agendamentos WHERE sala = 'W-1'").get();
  const cfg = configuracoesService.obter();
  assert.equal(salasService.agendamentoOcorreHoje(ag, "2026-12-07", cfg), true, "Monday");
  assert.equal(salasService.agendamentoOcorreHoje(ag, "2026-12-08", cfg), false, "Tuesday");
  assert.equal(salasService.agendamentoOcorreHoje(ag, "2026-12-09", cfg), true, "Wednesday");
  assert.equal(salasService.agendamentoOcorreHoje(ag, "2027-03-01", cfg), true, "a Monday months later");
  assert.equal(salasService.agendamentoOcorreHoje(ag, "2026-11-30", cfg), false, "a Monday before the start");

  t.mock.timers.setTime(local("2026-12-09", "09:00").getTime());
  assert.deepEqual(agendamentos.listarAtivosParaAgendador("2026-12-09").map((a) => a.id), [ag.id]);
  assert.ok(agendamentos.salasComAgendamentoAtivo()["W-1"]);
  assert.equal(salasService.bloqueioAtivo("W-1").agendamentoId, ag.id);

  semanais(false);
  assert.deepEqual(agendamentos.listarAtivosParaAgendador("2026-12-09"), []);
  assert.equal(agendamentos.salasComAgendamentoAtivo()["W-1"], undefined);
  assert.equal(salasService.bloqueioAtivo("W-1"), null);
  semanais(true);
});

test("conflicts are checked across single and weekly schedules on shared days", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-14", "07:00") });
  const base = { sala: "W-1", usuarioId: superadminId(), horaInicio: "09:00", horaFim: "11:00", temperatura: 24 };
  assert.throws(() => agendamentos.criar({ ...base, data: "2026-12-14" }), /toda seg, qua/, "a Monday single schedule overlaps the weekly one");
  assert.throws(() => agendamentos.criar({ ...base, data: "2026-12-14", diasSemana: [3, 5] }), /toda seg, qua/);
  const sexta = agendamentos.criar({ ...base, data: "2026-12-14", diasSemana: [5] });
  assert.ok(sexta.id, "a weekly schedule on other weekdays does not conflict");
});

test("a weekly turn-on left without its OFF is recovered on the next day for that occurrence", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-16", "08:00") });
  const ag = db.prepare("SELECT * FROM agendamentos WHERE sala = 'W-1' AND diasSemanais = '1,3'").get();
  agendamentos.registrarExecucao(ag.id, "ligar", "2026-12-16");
  t.mock.timers.setTime(local("2026-12-17", "08:00").getTime());
  const pendentes = agendamentos.listarDesligamentosPendentesDeOntem("2026-12-17");
  assert.deepEqual(pendentes.map((a) => [a.id, a.data]), [[ag.id, "2026-12-16"]]);
  agendamentos.registrarExecucao(ag.id, "desligar", "2026-12-16");
  assert.deepEqual(agendamentos.listarDesligamentosPendentesDeOntem("2026-12-17"), []);
});

test("retention keeps weekly schedules whose start date is old", () => {
  db.prepare("UPDATE agendamentos SET data = '2020-01-06' WHERE sala = 'W-1' AND diasSemanais IS NOT NULL").run();
  db.prepare(`INSERT INTO agendamentos (sala, usuarioId, data, horaInicio, horaFim, temperatura) VALUES ('W-1', ?, '2020-01-06', '13:00', '14:00', 24)`).run(superadminId());
  executarLimpezaRetencao();
  const restantes = db.prepare("SELECT diasSemanais FROM agendamentos WHERE sala = 'W-1' AND data = '2020-01-06'").all().map((r) => r.diasSemanais);
  assert.deepEqual(restantes.sort(), ["1,3", "5"]);
});

test("the options endpoint tells administrators whether weekly schedules are enabled and the cutoff", async () => {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  try {
    require("../src/services/usuariosService").criar({ usuario: "adm-semanal", senha: "senhaSegura123", nome: "Admin", isAdmin: true }, { nivel: 3 });
    const login = await fetch(`http://127.0.0.1:${server.address().port}/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ usuario: "adm-semanal", senha: "senhaSegura123" }),
    }).then((r) => r.json());
    assert.ok(login.token);
    const resp = await fetch(`http://127.0.0.1:${server.address().port}/agendamentos/opcoes`, {
      headers: { Authorization: `Bearer ${login.token}` },
    });
    const corpo = await resp.json();
    assert.equal(resp.status, 200);
    assert.equal(corpo.semanais, true);
    assert.deepEqual(Object.keys(corpo.desligamentoDiario).sort(), ["ativo", "escopo", "hora", "salas"]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("the weekly schedule migration skips tests unless forced and respects a later opt-out", () => {
  semanais(false);
  ativarAgendamentosSemanaisPadrao();
  assert.equal(configuracoesService.obter().agendamentosSemanais, false);

  ativarAgendamentosSemanaisPadrao({ forcar: true });
  assert.equal(configuracoesService.obter().agendamentosSemanais, true);
  assert.equal(configuracoesService.obter()._agendamentosSemanaisPadrao, undefined);

  semanais(false);
  ativarAgendamentosSemanaisPadrao({ forcar: true });
  assert.equal(configuracoesService.obter().agendamentosSemanais, false);
});

test("the weekly schedule migration writes the default when no setting is stored", () => {
  db.prepare("DELETE FROM configuracoes WHERE chave IN ('agendamentosSemanais', '_agendamentosSemanaisPadrao')").run();
  ativarAgendamentosSemanaisPadrao({ forcar: true });
  assert.equal(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'agendamentosSemanais'").get().valor, "true");
});

test("the 23:00 daily shutdown is switched on once, keeping an enabled configuration and later choices", () => {
  db.prepare("DELETE FROM configuracoes WHERE chave IN ('desligamentoDiario', '_desligamentoDiario23h')").run();
  db.prepare(`INSERT INTO configuracoes (chave, valor) VALUES ('desligamentoDiario', ?)`).run(JSON.stringify({ ativo: false, hora: "00:00", escopo: "todas", salas: [], vigenteDesde: null }));
  ativarDesligamentoDiarioPadrao({ forcar: true });
  let dd = configuracoesService.obter().desligamentoDiario;
  assert.equal(dd.ativo, true);
  assert.equal(dd.hora, "23:00");
  assert.equal(dd.escopo, "todas");
  assert.ok(dd.vigenteDesde, "the start instant prevents a retroactive shutdown");
  assert.equal(Object.keys(configuracoesService.obter()).some((k) => k.startsWith("_")), false);

  configuracoesService.validarEAtualizar({ desligamentoDiario: { ativo: false } }, SUPERADMIN);
  ativarDesligamentoDiarioPadrao({ forcar: true });
  assert.equal(configuracoesService.obter().desligamentoDiario.ativo, false, "an administrator's later choice is final");

  db.prepare("DELETE FROM configuracoes WHERE chave = '_desligamentoDiario23h'").run();
  configuracoesService.validarEAtualizar({ desligamentoDiario: { ativo: true, hora: "22:15" } }, SUPERADMIN);
  db.prepare("DELETE FROM configuracoes WHERE chave = '_desligamentoDiario23h'").run();
  ativarDesligamentoDiarioPadrao({ forcar: true });
  dd = configuracoesService.obter().desligamentoDiario;
  assert.equal(dd.hora, "22:15", "an enabled configuration is kept");
});

test("paused weekly schedules do not block one-off bookings, and on reactivation the one-off booking wins its slot", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-14", "07:00") });
  sala("W-PAUSA");
  semanais(true);
  const base = { sala: "W-PAUSA", usuarioId: superadminId(), data: "2026-12-14", horaInicio: "08:00", horaFim: "10:00", temperatura: 24 };
  const semanal = agendamentos.criar({ ...base, diasSemana: [1] });
  assert.throws(() => agendamentos.criar({ ...base, horaInicio: "09:00", horaFim: "11:00" }), /conflito/, "an active weekly schedule blocks the slot");

  semanais(false);
  const avulso = agendamentos.criar({ ...base, horaInicio: "09:00", horaFim: "11:00" });
  assert.ok(avulso.id, "a paused weekly schedule no longer blocks the slot");

  semanais(true);
  const cfg = configuracoesService.obter();
  const linhaSemanal = db.prepare("SELECT * FROM agendamentos WHERE id = ?").get(semanal.id);
  assert.equal(salasService.agendamentoOcorreHoje(linhaSemanal, "2026-12-14", cfg), false, "the weekly occurrence yields to the one-off booking that day");
  assert.equal(salasService.agendamentoOcorreHoje(linhaSemanal, "2026-12-21", cfg), true, "and runs again the next week");
  assert.deepEqual(agendamentos.listarAtivosParaAgendador("2026-12-14").filter((a) => a.sala === "W-PAUSA").map((a) => a.id), [avulso.id]);
});

test("reactivating a weekly schedule is refused when it overlaps another active weekly one, even while weekly schedules are paused", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: local("2026-12-14", "07:00") });
  sala("W-REATIVA");
  semanais(true);
  const admin = { id: superadminId(), isAdmin: true };
  const base = { sala: "W-REATIVA", usuarioId: admin.id, data: "2026-12-14", horaInicio: "08:00", horaFim: "10:00", temperatura: 24 };
  const pausado = agendamentos.criar({ ...base, diasSemana: [1, 3] });
  agendamentos.alternar(pausado.id, false, admin);
  const avulso = agendamentos.criar({ ...base, data: "2026-12-21", horaInicio: "10:00", horaFim: "12:00" });
  agendamentos.alternar(avulso.id, false, admin);
  const ativo = agendamentos.criar({ ...base, horaInicio: "09:00", horaFim: "11:00", diasSemana: [1] });
  const semConflito = agendamentos.criar({ ...base, horaInicio: "14:00", horaFim: "15:00", diasSemana: [1] });
  agendamentos.alternar(semConflito.id, false, admin);

  semanais(false);
  const avulsoAtivo = agendamentos.criar({ ...base, data: "2026-12-28", horaInicio: "14:30", horaFim: "15:30" });
  assert.throws(() => agendamentos.alternar(pausado.id, true, admin), /conflito/);
  assert.equal(agendamentos.buscarPorId(pausado.id).ativo, 0);
  assert.equal(agendamentos.alternar(semConflito.id, true, admin).ativo, 1, "an active one-off keeps its priority instead of blocking the paused weekly one");
  assert.equal(agendamentos.buscarPorId(avulsoAtivo.id).ativo, 1);
  assert.equal(agendamentos.alternar(avulso.id, true, admin).ativo, 1, "a paused weekly option still lets one-off bookings win their slot");
  assert.equal(agendamentos.buscarPorId(ativo.id).ativo, 1);
});
