const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "remoteifes-room-code-"));
process.env.REMOTEIFES_DB_PATH = path.join(tmp, "rooms.db");
process.env.NODE_ENV = "test";

const db = require("../src/config/database");
const { criarSchema } = require("../src/db/schema");
const SALAS_CAMPUS = require("../src/db/salasCampus");

test.after(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("every seeded room code names the floor it is listed on", () => {
  for (const sala of SALAS_CAMPUS) {
    const andar = sala.codigo.match(/^[AB]-?(\d)/);
    assert.ok(andar, sala.codigo);
    assert.equal(Number(andar[1]), sala.andar, `${sala.codigo} is listed on floor ${sala.andar}`);
  }
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "remoteifes-web", "index.html"), "utf8");
  const terceiro = html.slice(html.indexOf('data-fp-section="b-3pav">'));
  assert.ok(terceiro.includes('data-sala="B-308"'));
  assert.ok(!html.includes('data-sala="B-208"'));
});

test("a database seeded with B-208 on the third floor moves it and its records to B-308", () => {
  criarSchema();
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES ('B-208', 'SALA DE CONVIVÊNCIA DOS SERVIDORES', 'B', 3)").run();
  const usuario = db.prepare("INSERT INTO usuarios (usuario, senhaHash, nome) VALUES ('prof', 'h', 'Prof')").run().lastInsertRowid;
  db.prepare("INSERT INTO sala_acessos (sala, usuarioId) VALUES ('B-208', ?)").run(usuario);
  db.prepare("INSERT INTO agendamentos (sala, usuarioId, horaInicio, horaFim, data, temperatura) VALUES ('B-208', ?, '08:00', '10:00', '2026-12-11', 23)").run(usuario);
  db.prepare("INSERT INTO comandos_log (sala, cmd, origem) VALUES ('B-208', 'ligar', 'teste')").run();
  db.prepare("INSERT INTO protocolos_ir (label, rawJson, origemSala) VALUES ('P', '[1]', 'B-208')").run();

  criarSchema();

  assert.equal(db.prepare("SELECT COUNT(*) n FROM salas WHERE sala = 'B-208'").get().n, 0);
  const sala = db.prepare("SELECT * FROM salas WHERE sala = 'B-308'").get();
  assert.equal(sala.andar, 3);
  assert.equal(sala.nome, "SALA DE CONVIVÊNCIA DOS SERVIDORES");
  assert.equal(db.prepare("SELECT sala FROM sala_acessos WHERE usuarioId = ?").get(usuario).sala, "B-308");
  assert.equal(db.prepare("SELECT sala FROM agendamentos WHERE usuarioId = ?").get(usuario).sala, "B-308");
  assert.equal(db.prepare("SELECT sala FROM comandos_log").get().sala, "B-308");
  assert.equal(db.prepare("SELECT origemSala FROM protocolos_ir WHERE label = 'P'").get().origemSala, "B-308");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("the correction leaves a B-208 on another floor, or an existing B-308, untouched", () => {
  db.prepare("DELETE FROM agendamentos").run();
  db.prepare("DELETE FROM sala_acessos").run();
  db.prepare("UPDATE protocolos_ir SET origemSala = NULL").run();
  db.prepare("DELETE FROM salas WHERE sala = 'B-308'").run();
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES ('B-208', 'Outra', 'B', 2)").run();
  criarSchema();
  assert.equal(db.prepare("SELECT andar FROM salas WHERE sala = 'B-208'").get().andar, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM salas WHERE sala = 'B-308'").get().n, 0);

  db.prepare("UPDATE salas SET andar = 3 WHERE sala = 'B-208'").run();
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES ('B-308', 'Existente', 'B', 3)").run();
  criarSchema();
  assert.equal(db.prepare("SELECT nome FROM salas WHERE sala = 'B-208'").get().nome, "Outra");
  assert.equal(db.prepare("SELECT nome FROM salas WHERE sala = 'B-308'").get().nome, "Existente");
});

test("the daily shutdown's selected rooms follow the moved code, also on a database moved earlier", () => {
  db.prepare("DELETE FROM salas WHERE sala IN ('B-208', 'B-308')").run();
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES ('B-308', 'SALA DE CONVIVÊNCIA DOS SERVIDORES', 'B', 3)").run();
  db.prepare("INSERT OR IGNORE INTO salas (sala, nome, bloco, andar) VALUES ('A-101', 'A', 'A', 1)").run();
  const cfg = { ativo: true, hora: "23:00", escopo: "selecionadas", salas: ["A-101", "B-208"], vigenteDesde: null };
  db.prepare("INSERT OR REPLACE INTO configuracoes (chave, valor) VALUES ('desligamentoDiario', ?)").run(JSON.stringify(cfg));
  db.prepare("INSERT OR REPLACE INTO configuracoes (chave, valor) VALUES ('textoLivre', '\"B-208\"')").run();
  criarSchema();
  const salvo = JSON.parse(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'desligamentoDiario'").get().valor);
  assert.deepEqual(salvo, { ...cfg, salas: ["A-101", "B-308"] });
  assert.equal(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'textoLivre'").get().valor, '"B-208"', "only room lists are rewritten");

  db.prepare("INSERT INTO salas (sala, nome, bloco, andar) VALUES ('B-208', 'Outra', 'B', 2)").run();
  cfg.salas = ["B-208"];
  db.prepare("UPDATE configuracoes SET valor = ? WHERE chave = 'desligamentoDiario'").run(JSON.stringify(cfg));
  criarSchema();
  assert.deepEqual(JSON.parse(db.prepare("SELECT valor FROM configuracoes WHERE chave = 'desligamentoDiario'").get().valor).salas, ["B-208"], "a real B-208 keeps its selection");
});
