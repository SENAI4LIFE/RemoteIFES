const db = require("../config/database");
const logger = require("../utils/logger");
const senhas = require("../utils/senhas");
const { utcSqlite } = require("../utils/tempo");

const SALAS_CAMPUS = require("./salasCampus");

const NIVEL_SUPERADMIN = 3;

function popularSalas() {
  const inserir = db.prepare(`
    INSERT OR IGNORE INTO salas (sala, nome, bloco, andar, online, ligado, temperatura, temperaturaAlvo)
    VALUES (?, ?, ?, ?, 0, 0, 24, 23)
  `);

  let criadas = 0;
  db.exec("BEGIN");
  try {
    SALAS_CAMPUS.forEach((s) => {
      const resultado = inserir.run(s.codigo, s.nome, s.bloco, s.andar);
      if (resultado.changes > 0) criadas += 1;
    });
    db.exec("COMMIT");
  } catch (erro) {
    db.exec("ROLLBACK");
    throw erro;
  }
  if (criadas > 0) {
    console.log(`Seed: ${criadas} salas criadas a partir da planta baixa do campus (todas offline).`);
  }
}

function popularAdmin() {
  const privilegiada = db.prepare("SELECT id FROM usuarios WHERE nivel = ? LIMIT 1").get(NIVEL_SUPERADMIN);
  if (privilegiada) return;

  const totalContas = Number(db.prepare("SELECT COUNT(*) n FROM usuarios").get().n);
  if (totalContas > 0) {
    logger.error("seed-superadmin-ausente", {
      contas: totalContas,
      acao: "nenhuma conta padrão foi criada; use 'npm run reset-admin' para restabelecer o superadministrador",
    });
    return;
  }

  const senhaConfigurada = String(process.env.SENHA_ADMIN_INICIAL || "").trim();
  const senhaInicial = senhaConfigurada || "admin";
  const senhaHash = senhas.gerarHash(senhaInicial);
  db.prepare(`
    INSERT INTO usuarios (usuario, senhaHash, nome, isAdmin, nivel, podeControlar, ativo)
    VALUES ('superadmin', ?, 'Superadministrador', 1, ?, 1, 1)
  `).run(senhaHash, NIVEL_SUPERADMIN);
  console.log("Seed: usuario superadmin criado.");
}

// One-time switch to the 23:00 daily shutdown. A database that never enabled the daily shutdown
// (including one that only saved the old disabled default) gets it on from now on; an enabled
// configuration chosen by an administrator is kept. The marker makes later choices final.
const MARCA_DESLIGAMENTO_23H = "_desligamentoDiario23h";

function ativarDesligamentoDiarioPadrao({ forcar = false } = {}) {
  if (process.env.NODE_ENV === "test" && !forcar) return;
  if (db.prepare("SELECT 1 FROM configuracoes WHERE chave = ?").get(MARCA_DESLIGAMENTO_23H)) return;
  const linha = db.prepare("SELECT valor FROM configuracoes WHERE chave = 'desligamentoDiario'").get();
  let atual = null;
  try {
    atual = linha ? JSON.parse(linha.valor) : null;
  } catch (erro) {}

  const gravar = db.prepare(`INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
    ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`);
  db.exec("BEGIN");
  try {
    if (!atual || atual.ativo !== true) {
      gravar.run("desligamentoDiario", JSON.stringify({ ativo: true, hora: "23:00", escopo: "todas", salas: [], vigenteDesde: utcSqlite() }));
      console.log("Seed: desligamento diário das 23:00 ativado para todas as salas.");
    }
    gravar.run(MARCA_DESLIGAMENTO_23H, JSON.stringify(utcSqlite()));
    db.exec("COMMIT");
  } catch (erro) {
    db.exec("ROLLBACK");
    throw erro;
  }
}

// One-time switch to weekly schedules on by default. A database that kept the old disabled default
// gets them on; the marker makes a later choice to turn them off final.
const MARCA_AGENDAMENTOS_SEMANAIS = "_agendamentosSemanaisPadrao";

function ativarAgendamentosSemanaisPadrao({ forcar = false } = {}) {
  if (process.env.NODE_ENV === "test" && !forcar) return;
  const gravar = db.prepare(`INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
    ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`);
  // Reads inside the write lock, so an overlapping start cannot undo a choice made meanwhile.
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("SELECT 1 FROM configuracoes WHERE chave = ?").get(MARCA_AGENDAMENTOS_SEMANAIS)) {
      const linha = db.prepare("SELECT valor FROM configuracoes WHERE chave = 'agendamentosSemanais'").get();
      if (!linha || linha.valor !== "true") {
        gravar.run("agendamentosSemanais", JSON.stringify(true));
        console.log("Seed: agendamentos semanais ativados.");
      }
      gravar.run(MARCA_AGENDAMENTOS_SEMANAIS, JSON.stringify(utcSqlite()));
    }
    db.exec("COMMIT");
  } catch (erro) {
    db.exec("ROLLBACK");
    throw erro;
  }
}

function popularBanco() {
  popularSalas();
  popularAdmin();
  ativarDesligamentoDiarioPadrao();
  ativarAgendamentosSemanaisPadrao();
}

module.exports = { popularBanco, ativarDesligamentoDiarioPadrao, ativarAgendamentosSemanaisPadrao };
