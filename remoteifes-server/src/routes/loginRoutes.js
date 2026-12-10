const express = require("express");
const usuariosService = require("../services/usuariosService");
const salasService = require("../services/salasService");
const configuracoesService = require("../services/configuracoesService");
const { gerarToken, validarToken, removerToken } = require("../services/tokenService");
const { exigirLogin } = require("../middlewares/auth");
const { limitarLogin, loginOcupado, criarLimitador } = require("../utils/rateLimiter");
const logger = require("../utils/logger");
const senhas = require("../utils/senhas");
const acessoLembrado = require("../services/acessoLembradoService");

const router = express.Router();

const HASH_COMPARACAO_INVALIDA = senhas.gerarHash("credencial-invalida-para-comparacao");

router.post("/login", limitarLogin({ janelaMs: 15 * 60 * 1000, maxTentativas: 20 }, autenticar));

async function autenticar(req, res) {
  const { usuario, senha } = req.body || {};

  if (typeof usuario !== "string" || typeof senha !== "string" || !usuario.trim() || !senha) {
    return res.status(400).json({ ok: false, erro: "usuário e senha são obrigatórios" });
  }
  const excedeuLimite = usuario.length > usuariosService.LOGIN_MAX || senha.length > usuariosService.SENHA_MAX;
  const conta = excedeuLimite ? null : usuariosService.buscarPorUsuario(usuario);
  const verificacao = senhas.conferirLogin(excedeuLimite ? "credencial-invalida" : senha, conta ? conta.senhaHash : HASH_COMPARACAO_INVALIDA);
  if (!verificacao) return loginOcupado(res);
  const senhaValida = await verificacao;
  if (res.destroyed) {
    if (!conta?.ativo || !senhaValida) res.status(401);
    return;
  }
  if (excedeuLimite) return res.status(401).json({ ok: false, erro: "usuario ou senha invalidos" });

  const registro = conta && senhaValida && usuariosService.buscarPorUsuario(usuario);
  if (!registro || !registro.ativo || registro.id !== conta.id || registro.senhaHash !== conta.senhaHash) {
    logger.warn("login-falhou", { requestId: req.id });
    return res.status(401).json({ ok: false, erro: "usuário ou senha inválidos" });
  }

  const isAdmin = registro.nivel >= usuariosService.NIVEL_ADMIN;
  if (!isAdmin && configuracoesService.modoManutencaoAtivo()) {
    return res.status(503).json({ ok: false, erro: "sistema em manutenção: apenas administradores podem entrar no momento", manutencao: true });
  }

  const resposta = respostaDeSessao(registro);
  if (req.body.lembrar === true) resposta.acessoLembrado = acessoLembrado.emitir(registro);
  res.set("Cache-Control", "no-store");
  res.json(resposta);
}

function respostaDeSessao(registro, { acessoLembradoId = null } = {}) {
  const isAdmin = registro.nivel >= usuariosService.NIVEL_ADMIN;
  const token = gerarToken(registro.id, { acessoLembradoId });
  const sessao = validarToken(token, { atualizarUso: false });
  const config = configuracoesService.obter();
  return {
    ok: true,
    token,
    nome: registro.nome,
    usuario: registro.usuario,
    nivel: registro.nivel,
    isAdmin,
    isSuperAdmin: registro.nivel === usuariosService.NIVEL_SUPERADMIN,
    senhaPadraoAtiva: usuariosService.senhaPadraoAtiva(registro),
    podeControlar: !!registro.podeControlar,
    temSalaComoProprietario: salasService.usuarioEhDonoDeAlgumaSala(registro.id),

    timeoutInatividadeMinutos: configuracoesService.timeoutEfetivoParaUsuario(isAdmin),
    popupAvisoSegundos: config.popupAvisoSegundos,
    sessaoExpiraEm: sessao.sessaoExpiraEm,
    servidorAgora: sessao.servidorAgora,
  };
}

// Opens a new session from a remembered access of the mobile app, without the password. The same
// per-address limiter as /login counts every refusal, so the endpoint cannot be used to guess
// credentials faster than passwords; a per-device budget also bounds accepted exchanges (each one
// opens a session), with a wider per-address ceiling for devices sharing a campus NAT.
const limitarAcessoLembrado = criarLimitador({
  janelaMs: 15 * 60 * 1000,
  maxTentativas: 30,
  chave: (req) => acessoLembrado.seletorDe(req.body && req.body.acessoLembrado),
});
router.post("/login/lembrado", limitarAcessoLembrado, limitarLogin({ janelaMs: 15 * 60 * 1000, maxTentativas: 20 }, entrarComAcessoLembrado));

async function entrarComAcessoLembrado(req, res) {
  res.set("Cache-Control", "no-store");
  const credencial = req.body && req.body.acessoLembrado;
  if (typeof credencial !== "string" || !credencial) {
    return res.status(400).json({ ok: false, erro: "acesso lembrado ausente" });
  }
  // Maintenance is checked before rotating: the device keeps its credential untouched.
  const troca = acessoLembrado.trocar(credencial, {
    podeAbrir: (usuario) => usuario.nivel >= usuariosService.NIVEL_ADMIN || !configuracoesService.modoManutencaoAtivo(),
  });
  if (troca.motivo === "concorrente") {
    res.set("Retry-After", "1");
    return res.status(503).json({ ok: false, erro: "tente novamente" });
  }
  if (troca.motivo === "recusada") {
    return res.status(503).json({ ok: false, erro: "sistema em manutenção: apenas administradores podem entrar no momento", manutencao: true });
  }
  if (!troca.usuario) {
    return res.status(401).json({ ok: false, erro: "acesso lembrado inválido ou expirado: entre com usuário e senha", acessoLembradoInvalido: true });
  }
  return res.json({ ...respostaDeSessao(troca.usuario, { acessoLembradoId: troca.acessoId }), acessoLembrado: troca.credencial });
}

// Explicit logout in the app: forgets the remembered access even when the session already
// expired, so it does not require a valid session token.
const limitarRevogacao = criarLimitador({ janelaMs: 15 * 60 * 1000, maxTentativas: 60 });
router.post("/login/lembrado/revogar", limitarRevogacao, (req, res) => {
  const credencial = req.body && req.body.acessoLembrado;
  if (typeof credencial === "string") acessoLembrado.revogar(credencial);
  res.set("Cache-Control", "no-store");
  res.json({ ok: true });
});

router.get("/me", exigirLogin, (req, res) => {
  const usuario = req.usuario;
  const isAdmin = usuario.nivel >= usuariosService.NIVEL_ADMIN;
  const config = configuracoesService.obter();

  res.json({
    ok: true,
    nome: usuario.nome,
    usuario: usuario.usuario,
    nivel: usuario.nivel,
    isAdmin,
    isSuperAdmin: usuario.nivel === usuariosService.NIVEL_SUPERADMIN,
    senhaPadraoAtiva: usuariosService.senhaPadraoAtiva(usuario),
    podeControlar: !!usuario.podeControlar,
    temSalaComoProprietario: salasService.usuarioEhDonoDeAlgumaSala(usuario.id),
    timeoutInatividadeMinutos: configuracoesService.timeoutEfetivoParaUsuario(isAdmin),
    popupAvisoSegundos: config.popupAvisoSegundos,
    sessaoExpiraEm: usuario.sessaoExpiraEm,
    servidorAgora: usuario.servidorAgora,
  });
});

router.patch("/me/senha", exigirLogin, (req, res) => {
  if (!usuariosService.senhaPadraoAtiva(req.usuario)) {
    return res.status(403).json({ ok: false, erro: "a credencial padrao nao esta ativa" });
  }
  try {
    usuariosService.trocarSenha(req.usuario.id, req.body && req.body.novaSenha, req.usuario);
    try {
      require("../services/auditoriaService").registrar({
        tipo: "conta_senha_alterada",
        ator: req.usuario,
        alvoTipo: "usuario",
        alvoId: req.usuario.id,
        alvoRotulo: req.usuario.usuario,
        descricao: `Senha da conta ${req.usuario.usuario} alterada`,
        camposAlterados: ["senha"],
      });
    } catch (erroAuditoria) {
      logger.warn("auditoria-registro-falhou", { tipo: "conta_senha_alterada", mensagem: erroAuditoria.message });
    }
    res.set("Cache-Control", "no-store");
    return res.json({ ok: true });
  } catch (erro) {
    return res.status(400).json({ ok: false, erro: erro.message });
  }
});

router.post("/logout", exigirLogin, (req, res) => {
  removerToken(req.token);
  res.json({ ok: true });
});

router.post("/ping", exigirLogin, (req, res) => {
  res.json({ ok: true, sessaoExpiraEm: req.usuario.sessaoExpiraEm, servidorAgora: req.usuario.servidorAgora });
});

module.exports = router;
