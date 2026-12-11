const express = require("express");
const { exigirLogin, exigirAdmin, exigirSuperAdmin } = require("../middlewares/auth");
const salasService = require("../services/salasService");
const deviceHub = require("../services/deviceHub");
const otaService = require("../services/otaService");
const otaRolloutService = require("../services/otaRolloutService");
const credenciaisService = require("../services/esp32CredenciaisService");
const auditoriaService = require("../services/auditoriaService");
const logger = require("../utils/logger");

const router = express.Router();
router.use("/admin/esp32", exigirLogin, exigirAdmin, exigirSuperAdmin);

const MODOS_VALIDOS = ["idle", "clone"];
const FAN_VALIDOS = ["low", "medio", "alto", "max"];

function auditar(dados) {
  try { auditoriaService.registrar(dados); } catch (erro) { logger.warn("auditoria-registro-falhou", { tipo: dados.tipo, mensagem: erro.message }); }
}

function montarLinhaDispositivo(salaRow) {
  return {
    sala: salaRow.sala,
    nome: salaRow.nome,
    bloco: salaRow.bloco,
    andar: salaRow.andar,
    mac: salaRow.mac,
    ipEsp32: salaRow.ipEsp32,
    online: !!salaRow.online,
    irProtocolo: Number.isInteger(salaRow.irProtocolo) ? salaRow.irProtocolo : null,
    irProtocoloRegistroId: Number.isInteger(salaRow.irProtocoloRegistroId) ? salaRow.irProtocoloRegistroId : null,
    fwVersao: salaRow.fwVersao || null,
    sensor: salaRow.sensor || null,
    credencial: credenciaisService.estado(salaRow.sala),
    dispositivo: deviceHub.estadoPublico(salaRow.sala),
  };
}

function exigirSalaCadastrada(req, res, next) {
  const salaRow = salasService.buscar(req.params.sala);
  if (!salaRow) return res.status(404).json({ ok: false, erro: "sala não encontrada" });
  req.salaRow = salaRow;
  next();
}

function exigirDispositivoConectado(req, res, next) {
  if (!deviceHub.dispositivoConectado(req.params.sala)) {
    return res.status(409).json({ ok: false, erro: "dispositivo não está conectado no momento" });
  }
  next();
}

function exigirClonadorAutorizado(req, res, next) {
  if (deviceHub.estadoPublico(req.params.sala).role !== "cloner") {
    return res.status(403).json({ ok: false, erro: "somente o ESP32 definido como clonador em Dispositivos > Protocolos IR pode capturar sinais" });
  }
  next();
}

function enviarOuFalhar(res, sala, payload, enviar = deviceHub.enviarComando) {
  const enviado = enviar(sala, payload);
  if (!enviado) {
    return res.status(409).json({ ok: false, erro: "dispositivo não está conectado no momento" });
  }
  res.json({ ok: true });
}

router.get("/admin/esp32/dispositivos", (req, res) => {
  const salas = salasService.listar();
  res.json(salas.filter((s) => s.mac).map(montarLinhaDispositivo));
});

router.get("/admin/esp32/firmware", (req, res) => {
  res.json({ ok: true, manifesto: otaService.lerManifesto() });
});

function responderRollout(req, res, executar, tipo, descrever) {
  try {
    const rollout = executar();
    auditar({ tipo, ator: req.usuario, alvoTipo: "esp32", alvoId: rollout.id, alvoRotulo: rollout.versao, descricao: descrever(rollout) });
    res.json({ ok: true, rollout });
  } catch (err) {
    res.status(err.conflito ? 409 : 400).json({ ok: false, erro: err.message });
  }
}

router.get("/admin/esp32/rollout", (req, res) => {
  const manifesto = otaService.lerManifesto();
  res.json({
    ok: true,
    manifesto,
    rollout: otaRolloutService.atual(),
    limites: {
      loteMin: otaRolloutService.LOTE_MIN,
      loteMax: otaRolloutService.LOTE_MAX,
      lotePadrao: otaRolloutService.LOTE_PADRAO,
      maxDispositivos: otaRolloutService.MAX_DISPOSITIVOS,
      maxSimultaneos: otaService.MAX_SIMULTANEOS,
    },
    elegiveis: salasService.listar().filter((s) => s.mac).map((s) => otaRolloutService.elegibilidade(s, manifesto)),
  });
});

router.post("/admin/esp32/rollout", (req, res) => {
  const { salas, canario, tamanhoLote } = req.body || {};
  responderRollout(
    req,
    res,
    () => otaRolloutService.iniciar({ salas, canario, tamanhoLote, ator: req.usuario }),
    "esp32_rollout_iniciado",
    (r) => `Distribuicao do firmware ${r.versao} iniciada em ${r.dispositivos.length} dispositivo(s)`
  );
});

router.post("/admin/esp32/rollout/pausar", (req, res) => {
  responderRollout(req, res, () => otaRolloutService.pausar(), "esp32_rollout_pausado", (r) => `Distribuicao do firmware ${r.versao} pausada`);
});

router.post("/admin/esp32/rollout/retomar", (req, res) => {
  responderRollout(req, res, () => otaRolloutService.retomar(), "esp32_rollout_retomado", (r) => `Distribuicao do firmware ${r.versao} retomada`);
});

router.post("/admin/esp32/rollout/cancelar", (req, res) => {
  responderRollout(req, res, () => otaRolloutService.cancelar(), "esp32_rollout_cancelado", (r) => `Distribuicao do firmware ${r.versao} cancelada`);
});

router.post("/admin/esp32/:sala/ota", exigirSalaCadastrada, (req, res) => {
  try {
    const estado = otaService.ofertar(req.params.sala);
    auditar({ tipo: "esp32_ota_iniciada", ator: req.usuario, alvoTipo: "esp32", alvoId: req.params.sala, alvoRotulo: req.params.sala, descricao: `Atualizacao OTA iniciada para ${req.params.sala}` });
    res.json({ ok: true, ota: estado });
  } catch (err) {
    res.status(err.conflito ? 409 : 400).json({ ok: false, erro: err.message });
  }
});

function responderCredencial(req, res, fn, tipo, descricao) {
  try {
    const resultado = fn();
    auditar({ tipo, ator: req.usuario, alvoTipo: "esp32", alvoId: req.params.sala, alvoRotulo: req.params.sala, descricao });
    res.json({ ok: true, ...resultado, aviso: "copie o segredo agora — ele não será exibido novamente" });
  } catch (err) {
    res.status(err.conflito ? 409 : 400).json({ ok: false, erro: err.message });
  }
}

router.post("/admin/esp32/:sala/credencial", exigirSalaCadastrada, (req, res) => {
  responderCredencial(req, res, () => credenciaisService.provisionar(req.params.sala), "esp32_credencial_provisionada", `Credencial provisionada para ${req.params.sala}`);
});

router.post("/admin/esp32/:sala/credencial/rotacionar", exigirSalaCadastrada, (req, res) => {
  responderCredencial(req, res, () => credenciaisService.rotacionar(req.params.sala), "esp32_credencial_rotacionada", `Credencial rotacionada para ${req.params.sala}`);
});

router.post("/admin/esp32/:sala/credencial/substituir", exigirSalaCadastrada, (req, res) => {
  responderCredencial(req, res, () => credenciaisService.substituir(req.params.sala), "esp32_credencial_substituida", `Credencial substituida para ${req.params.sala}`);
});

router.delete("/admin/esp32/:sala/credencial", exigirSalaCadastrada, (req, res) => {
  try {
    const resultado = credenciaisService.revogar(req.params.sala);
    auditar({ tipo: "esp32_credencial_revogada", ator: req.usuario, alvoTipo: "esp32", alvoId: req.params.sala, alvoRotulo: req.params.sala, descricao: `Credencial revogada para ${req.params.sala}` });
    res.json({ ok: true, ...resultado });
  } catch (err) {
    res.status(400).json({ ok: false, erro: err.message });
  }
});

router.get("/admin/esp32/migracao", (req, res) => {
  res.json({ ok: true, migracao: credenciaisService.resumoMigracao() });
});

router.get("/admin/esp32/:sala/estado", exigirSalaCadastrada, (req, res) => {
  res.json({ ok: true, dispositivo: montarLinhaDispositivo(req.salaRow) });
});

router.post("/admin/esp32/:sala/entrar-config", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "enter_config" });
});

router.post("/admin/esp32/:sala/sair-operacao", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "exit_operation" });
});

router.post("/admin/esp32/:sala/modo", exigirSalaCadastrada, exigirDispositivoConectado, (req, res, next) => {
  const { modo } = req.body || {};
  if (!MODOS_VALIDOS.includes(modo)) {
    return res.status(400).json({ ok: false, erro: `modo deve ser um de: ${MODOS_VALIDOS.join(", ")}` });
  }
  if (modo === "clone") return exigirClonadorAutorizado(req, res, next);
  enviarOuFalhar(res, req.params.sala, { tipo: "set_mode", modo });
}, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "set_mode", modo: "clone" });
});

router.post("/admin/esp32/:sala/captura/iniciar", exigirSalaCadastrada, exigirDispositivoConectado, exigirClonadorAutorizado, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "start_capture" });
});

router.post("/admin/esp32/:sala/captura/parar", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "stop_capture" });
});

router.post("/admin/esp32/:sala/teste/raw", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  const { raw, carrierHz } = req.body || {};
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 1024) {
    return res.status(400).json({ ok: false, erro: "raw deve ser um array de 1 a 1024 números" });
  }
  if (!raw.every((n) => Number.isInteger(n) && n >= 0 && n <= 65535)) {
    return res.status(400).json({ ok: false, erro: "raw deve conter apenas inteiros entre 0 e 65535" });
  }
  try {
    require("../services/protocolosIrService").validarRaw(raw);
  } catch (err) {
    return res.status(400).json({ ok: false, erro: err.message });
  }
  const hz = carrierHz === undefined ? 38000 : Number(carrierHz);
  if (!Number.isFinite(hz) || hz < 20000 || hz > 60000) {
    return res.status(400).json({ ok: false, erro: "carrierHz inválido" });
  }
  enviarOuFalhar(res, req.params.sala, { tipo: "send_raw", raw, carrierHz: hz }, deviceHub.enviarTesteIR);
});

router.post("/admin/esp32/:sala/teste/estado", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  const { protocol, temp, power, turbo, fan, swing } = req.body || {};
  if (!Number.isInteger(protocol)) {
    return res.status(400).json({ ok: false, erro: "protocol inválido" });
  }
  if (!require("../services/protocolosIrService").protocoloNativoSuportado(protocol)) {
    return res.status(400).json({ ok: false, erro: `protocol ${protocol} não é suportado pelo firmware ESP32` });
  }
  const limites = require("../services/configuracoesService").limitesEfetivosDaSala(req.salaRow);
  if (typeof temp !== "number" || !Number.isFinite(temp) || temp < limites.minima || temp > limites.maxima) {
    return res.status(400).json({ ok: false, erro: `temp deve estar entre ${limites.minima} e ${limites.maxima}` });
  }
  if (fan !== undefined && !FAN_VALIDOS.includes(fan)) {
    return res.status(400).json({ ok: false, erro: `fan deve ser um de: ${FAN_VALIDOS.join(", ")}` });
  }
  enviarOuFalhar(res, req.params.sala, {
    tipo: "send_known_state",
    protocol,
    temp,
    power: !!power,
    turbo: !!turbo,
    fan: fan || "",
    swing: !!swing,
  }, deviceHub.enviarTesteIR);
});

router.post("/admin/esp32/:sala/protocolo-ir", exigirSalaCadastrada, (req, res) => {
  try {
    const sala = salasService.definirProtocoloIR(req.params.sala, req.body?.protocolo);
    auditar({ tipo: "esp32_protocolo_alterado", ator: req.usuario, alvoTipo: "esp32", alvoId: sala.sala, alvoRotulo: sala.sala, descricao: `Protocolo infravermelho de ${sala.sala} alterado`, camposAlterados: ["irProtocolo"] });
    res.json({ ok: true, sala });
  } catch (err) {
    res.status(400).json({ ok: false, erro: err.message });
  }
});

router.post("/admin/esp32/:sala/reset-wifi", exigirSalaCadastrada, exigirDispositivoConectado, (req, res) => {
  enviarOuFalhar(res, req.params.sala, { tipo: "reset_wifi" });
});

module.exports = router;
