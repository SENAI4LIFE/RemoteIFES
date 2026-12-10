const crypto = require("crypto");
const db = require("../config/database");
const logger = require("../utils/logger");
const { paraEpochMs } = require("../utils/tempo");

// Remembered access ("manter conectado neste aparelho") lets the mobile app open a new session
// after the previous one expired (inactivity, 12 h limit, server restart) without asking for the
// password again. The device keeps a credential "<seletor>.<segredo>"; the database keeps only the
// selector and SHA-256 hashes, so a database leak does not log anyone in.
//
// - Every use rotates the secret. The previous secret is still accepted so that a response lost on
//   a mobile network does not lock the device out; a secret older than that means the credential
//   was copied, and the credential is revoked.
// - The credential dies after DIAS_INATIVIDADE days without use, after DIAS_MAXIMO days in any
//   case, when the password changes (carimboSenha), when the account is deactivated or removed, and
//   on an explicit logout in the app.
const DIAS_INATIVIDADE_PADRAO = 30;
const DIAS_MAXIMO = 180;
const RE_CREDENCIAL = /^([0-9a-f]{32})\.([0-9a-f]{64})$/;

function diasInatividade() {
  const valor = Number(process.env.ACESSO_LEMBRADO_DIAS || DIAS_INATIVIDADE_PADRAO);
  return Number.isInteger(valor) && valor >= 1 && valor <= DIAS_MAXIMO ? valor : DIAS_INATIVIDADE_PADRAO;
}

function sha256(valor) {
  return crypto.createHash("sha256").update(String(valor)).digest("hex");
}

function iguais(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function carimboSenha(senhaHash) {
  return sha256(`acesso-lembrado|${senhaHash}`);
}

function separar(credencial) {
  const m = typeof credencial === "string" ? credencial.match(RE_CREDENCIAL) : null;
  return m ? { seletor: m[1], segredo: m[2] } : null;
}

function emitir(usuario) {
  const seletor = crypto.randomBytes(16).toString("hex");
  const segredo = crypto.randomBytes(32).toString("hex");
  db.prepare(`
    INSERT INTO acessos_lembrados (seletor, segredoHash, usuarioId, carimboSenha) VALUES (?, ?, ?, ?)
  `).run(seletor, sha256(segredo), usuario.id, carimboSenha(usuario.senhaHash));
  return `${seletor}.${segredo}`;
}

// Revoking an access also ends the sessions it opened, so a copied credential detected on reuse
// does not leave the session it already obtained alive.
function revogarPorId(id) {
  const emTransacao = db.isTransaction;
  if (!emTransacao) db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`UPDATE acessos_lembrados SET revogadoEm = datetime('now') WHERE id = ? AND revogadoEm IS NULL`).run(id);
    db.prepare(`UPDATE sessoes SET logout = datetime('now') WHERE acessoLembradoId = ? AND logout IS NULL`).run(id);
    if (!emTransacao) db.exec("COMMIT");
  } catch (erro) {
    if (!emTransacao) db.exec("ROLLBACK");
    throw erro;
  }
}

function expirado(linha, agora = Date.now()) {
  const criado = paraEpochMs(linha.criadoEm);
  const usado = paraEpochMs(linha.ultimoUso);
  if (!Number.isFinite(criado) || !Number.isFinite(usado)) return true;
  return agora - usado > diasInatividade() * 86400000 || agora - criado > DIAS_MAXIMO * 86400000;
}

// Checks a credential and, if valid, rotates it. Returns { usuario, credencial, acessoId } with the
// account row, the new credential and the access id for the session, or { motivo } when it is not
// accepted. podeAbrir(usuario) lets the caller refuse a valid credential for now (maintenance mode)
// without rotating it: { motivo: "recusada", usuario }.
function trocar(credencial, { podeAbrir = () => true } = {}) {
  const partes = separar(credencial);
  if (!partes) return { motivo: "formato" };
  const linha = db.prepare(`SELECT * FROM acessos_lembrados WHERE seletor = ? AND revogadoEm IS NULL`).get(partes.seletor);
  if (!linha) return { motivo: "desconhecida" };

  const hash = sha256(partes.segredo);
  const atual = iguais(hash, linha.segredoHash);
  const anterior = !atual && iguais(hash, linha.segredoHashAnterior);
  if (!atual && !anterior) {
    revogarPorId(linha.id);
    logger.warn("acesso-lembrado-reutilizado", { usuarioId: linha.usuarioId, acesso: linha.id });
    return { motivo: "reutilizada" };
  }
  if (expirado(linha)) {
    revogarPorId(linha.id);
    return { motivo: "expirada" };
  }
  const usuario = db.prepare(`SELECT * FROM usuarios WHERE id = ?`).get(linha.usuarioId);
  if (!usuario || !usuario.ativo || !iguais(carimboSenha(usuario.senhaHash), linha.carimboSenha)) {
    revogarPorId(linha.id);
    return { motivo: "conta" };
  }
  if (!podeAbrir(usuario)) return { motivo: "recusada", usuario };

  // On the current secret, the current becomes the accepted previous one; on the previous secret
  // (the device missed the last answer), the previous one stays and the unseen secret is dropped.
  const novoSegredo = crypto.randomBytes(32).toString("hex");
  const resultado = db.prepare(`
    UPDATE acessos_lembrados
    SET segredoHash = ?, segredoHashAnterior = ?, ultimoUso = datetime('now')
    WHERE id = ? AND revogadoEm IS NULL AND segredoHash = ?
  `).run(sha256(novoSegredo), atual ? linha.segredoHash : linha.segredoHashAnterior, linha.id, linha.segredoHash);
  if (resultado.changes !== 1) return { motivo: "concorrente" };
  return { usuario, credencial: `${linha.seletor}.${novoSegredo}`, acessoId: linha.id };
}

// Revokes the credential presented by the device itself (explicit logout). Possession of the
// current or previous secret is the authorization; anything else is ignored.
function revogar(credencial) {
  const partes = separar(credencial);
  if (!partes) return false;
  const linha = db.prepare(`SELECT * FROM acessos_lembrados WHERE seletor = ? AND revogadoEm IS NULL`).get(partes.seletor);
  if (!linha) return false;
  const hash = sha256(partes.segredo);
  if (!iguais(hash, linha.segredoHash) && !iguais(hash, linha.segredoHashAnterior)) return false;
  revogarPorId(linha.id);
  return true;
}

function revogarDoUsuario(usuarioId) {
  const ids = db.prepare(`SELECT id FROM acessos_lembrados WHERE usuarioId = ? AND revogadoEm IS NULL`).all(usuarioId);
  for (const { id } of ids) revogarPorId(id);
}

function apagarDoUsuario(usuarioId) {
  db.prepare(`DELETE FROM acessos_lembrados WHERE usuarioId = ?`).run(usuarioId);
}

// Selector of a well-formed credential, for per-device rate limiting; null otherwise.
function seletorDe(credencial) {
  const partes = separar(credencial);
  return partes ? partes.seletor : null;
}

// Deletes rows that can no longer be used: revoked, or past either limit.
function limparVencidos() {
  db.prepare(`
    DELETE FROM acessos_lembrados
    WHERE revogadoEm IS NOT NULL
       OR ultimoUso < datetime('now', ?)
       OR criadoEm < datetime('now', ?)
  `).run(`-${diasInatividade()} days`, `-${DIAS_MAXIMO} days`);
}

module.exports = {
  emitir,
  trocar,
  revogar,
  revogarDoUsuario,
  apagarDoUsuario,
  limparVencidos,
  seletorDe,
  diasInatividade,
  DIAS_MAXIMO,
};
