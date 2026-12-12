const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { AsyncLocalStorage } = require("node:async_hooks");

const RAIZ_SERVIDOR = path.join(__dirname, "..", "..", "remoteifes-server");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "remoteifes-e2e-"));

const RELEASE_DIR_E2E = path.join(TMP, "mobile-release");

process.env.REMOTEIFES_DB_PATH = path.join(TMP, "e2e.db");
process.env.NODE_ENV = "test";
process.env.BACKUP_AUTOMATICO = "false";
process.env.SENHA_ADMIN_INICIAL = "";
process.env.MOBILE_APP_RELEASE_DIR = RELEASE_DIR_E2E;
process.env.REMOTEIFES_FIRMWARE_DIR = path.join(TMP, "firmware");

const PORT = Number(process.env.E2E_API_PORT || 8791);

const app = require(path.join(RAIZ_SERVIDOR, "src", "app"));
const db = require(path.join(RAIZ_SERVIDOR, "src", "config", "database"));
const statusHub = require(path.join(RAIZ_SERVIDOR, "src", "services", "statusHub"));
const deviceHub = require(path.join(RAIZ_SERVIDOR, "src", "services", "deviceHub"));
const usuariosService = require(path.join(RAIZ_SERVIDOR, "src", "services", "usuariosService"));
const salasService = require(path.join(RAIZ_SERVIDOR, "src", "services", "salasService"));
const notificacoesService = require(path.join(RAIZ_SERVIDOR, "src", "services", "notificacoesService"));

const otaService = require(path.join(RAIZ_SERVIDOR, "src", "services", "otaService"));
const protocolosIrService = require(path.join(RAIZ_SERVIDOR, "src", "services", "protocolosIrService"));
const configuracoesService = require(path.join(RAIZ_SERVIDOR, "src", "services", "configuracoesService"));
const monitoramentoService = require(path.join(RAIZ_SERVIDOR, "src", "services", "monitoramentoService"));
const recomendacoesService = require(path.join(RAIZ_SERVIDOR, "src", "services", "recomendacoesAgendamentoService"));
const { dataAtualBrasiliaISO, deslocarDataISO } = require(path.join(RAIZ_SERVIDOR, "src", "utils", "tempo"));

const { iniciarFakeEsp32 } = require("./fake-esp32");

const SALA_COM_DISPOSITIVO = "A-108";
const MAC_DISPOSITIVO = "AA:BB:CC:E2:E2:01";

function semantear(fn) {
  try {
    fn();
  } catch (erro) {
    if (!/já existe/.test(erro.message)) throw erro;
  }
}

function popularUsuariosDeTeste() {
  const sup = { nivel: 3 };
  semantear(() =>
    usuariosService.criar(
      { usuario: "e2e_user", senha: "e2e-user-pass-123", nome: "Usuário E2E", podeControlar: true },
      sup
    )
  );
  semantear(() =>
    usuariosService.criar(
      { usuario: "e2e_readonly", senha: "e2e-readonly-123", nome: "Usuário Somente Leitura", podeControlar: false },
      sup
    )
  );
  semantear(() =>
    usuariosService.criar(
      { usuario: "e2e_admin", senha: "e2e-admin-pass-123", nome: "Admin E2E", isAdmin: true },
      sup
    )
  );
  semantear(() =>
    usuariosService.criar(
      { usuario: "e2e_password_target", senha: "e2e-password-old-123", nome: "Alvo de Senha E2E", podeControlar: true },
      sup
    )
  );
}

function prepararSalaComDispositivo() {
  try {
    salasService.cadastrarMac(SALA_COM_DISPOSITIVO, MAC_DISPOSITIVO);
  } catch (erro) {
    if (!/não corresponde|já está cadastrado/.test(erro.message)) throw erro;
  }
  salasService.definirProtocoloIR(SALA_COM_DISPOSITIVO, 15);
}

popularUsuariosDeTeste();
prepararSalaComDispositivo();
try {
  notificacoesService.criarEspOffline("A-201a", "Sala de Reunião E2E");
} catch (e) {}

const relogioSugestoes = new AsyncLocalStorage();
const server = http.createServer((req, res) => {
  const instante = Date.parse(req.headers["x-e2e-relogio-sugestoes"]);
  if (Number.isNaN(instante)) return app(req, res);
  relogioSugestoes.run(new Date(instante), () => app(req, res));
});
statusHub.iniciar(server);
deviceHub.iniciar(server);

app.post("/__e2e/fechar-status", (req, res) => {
  statusHub.fecharConexoes();
  res.json({ ok: true });
});

app.post("/__e2e/silenciar-dispositivo/:valor", (req, res) => {
  if (!fake) return res.status(503).json({ ok: false, erro: "fake ESP32 indisponível" });
  fake.silenciar(req.params.valor === "on");
  res.json({ ok: true });
});

// Board seen only through HTTP heartbeats (the firmware uses that path while the WebSocket is
// down):
// "on" drops the simulated ESP32 socket without reconnecting and marks presence; "off" reconnects
// it.
app.post("/__e2e/so-heartbeat/:valor", async (req, res) => {
  if (req.params.valor === "on") {
    if (fake) fake.parar();
    fake = null;
    for (let i = 0; i < 300 && deviceHub.estadoPublico(SALA_COM_DISPOSITIVO).conectado; i++) await new Promise((r) => setTimeout(r, 10));
    salasService.heartbeatDispositivo(SALA_COM_DISPOSITIVO, { temperatura: 23.5 }, MAC_DISPOSITIVO, "127.0.0.1");
  } else if (!fake) {
    fake = iniciarFakeEsp32({ url: `ws://127.0.0.1:${PORT}`, sala: SALA_COM_DISPOSITIVO, mac: MAC_DISPOSITIVO });
    for (let i = 0; i < 300 && !deviceHub.estadoPublico(SALA_COM_DISPOSITIVO).conectado; i++) await new Promise((r) => setTimeout(r, 10));
  }
  res.json({ ok: true, conectado: deviceHub.estadoPublico(SALA_COM_DISPOSITIVO).conectado });
});

app.post("/__e2e/resetar-dispositivo", (req, res) => {
  db.prepare("UPDATE salas SET ligado = 0, turboAtivo = 0 WHERE sala = ?").run(SALA_COM_DISPOSITIVO);
  if (fake) fake.resetar();
  res.json({ ok: true });
});

app.post("/__e2e/resetar-protocolos", (req, res) => {
  const anterior = protocolosIrService.obterClonador();
  if (anterior && deviceHub.dispositivoConectado(anterior.sala)) deviceHub.enviarComando(anterior.sala, { tipo: "exit_operation" });
  protocolosIrService.definirClonador(null);
  db.prepare("UPDATE salas SET irProtocoloRegistroId = NULL").run();
  db.prepare("DELETE FROM protocolos_ir").run();
  deviceHub.limparCapturas();
  if (deviceHub.dispositivoConectado(SALA_COM_DISPOSITIVO)) {
    deviceHub.sincronizarPapel(SALA_COM_DISPOSITIVO);
    deviceHub.enviarComando(SALA_COM_DISPOSITIVO, { tipo: "failsafe_raw_clear" });
  }
  if (fake) fake.resetarProtocolos();
  res.json({ ok: true });
});

app.post("/__e2e/capturar-ir", (req, res) => {
  if (!fake) return res.status(503).json({ ok: false, erro: "fake ESP32 indisponível" });
  res.json({ ok: fake.capturar(req.body || {}) });
});

app.get("/__e2e/esp32", (req, res) => {
  res.json({ ok: true, esp32: fake ? fake.estado() : null, servidor: deviceHub.estadoPublico(SALA_COM_DISPOSITIVO) });
});

app.post("/__e2e/auto-ligar/:valor", (req, res) => {
  configuracoesService.validarEAtualizar({ autoLigar: req.params.valor === "on" }, { id: 1, nivel: 3 });
  res.json({ ok: true, autoLigar: configuracoesService.obter().autoLigar });
});

// Keep the last same-day window available even if the suite starts at 23:59.
// Only requests from the test that supplies the clock use it.
const recomendar = recomendacoesService.recomendar;
recomendacoesService.recomendar = (usuarioId, agora, data) => recomendar(usuarioId, relogioSugestoes.getStore() ?? agora, data);

app.get("/__e2e/agendamentos-relogio", (req, res) => {
  const hoje = dataAtualBrasiliaISO();
  res.json({ hoje, instante: new Date(`${hoje}T23:58:00-03:00`) });
});

app.post("/__e2e/agendamentos-historico", (req, res) => {
  const { id } = usuariosService.buscarPorUsuario("e2e_admin");
  const hoje = dataAtualBrasiliaISO(relogioSugestoes.getStore());
  const dia = new Date(`${hoje}T12:00:00Z`).getUTCDay();
  const segunda = deslocarDataISO(hoje, -((dia + 6) % 7));
  const inserir = db.prepare(`
    INSERT INTO agendamentos (sala, usuarioId, data, horaInicio, horaFim, temperatura, modo, ativo, criadoEm)
    VALUES ('A-109', ?, ?, '00:00', '00:01', 24, 'reserva', 0, ?)
  `);
  for (const semana of [-21, -14, -7]) {
    for (const dias of [semana, semana + 3]) {
      const data = deslocarDataISO(segunda, dias);
      inserir.run(id, data, `${data} 12:00:00`);
    }
  }
  res.json({ ok: true, hoje });
});

function limparReleaseE2E() {
  if (!fs.existsSync(RELEASE_DIR_E2E)) return;
  for (const nome of fs.readdirSync(RELEASE_DIR_E2E)) {
    fs.rmSync(path.join(RELEASE_DIR_E2E, nome), { force: true });
  }
}

function gerarReleaseFixture(req) {
  fs.mkdirSync(RELEASE_DIR_E2E, { recursive: true });
  limparReleaseE2E();
  const bytes = Buffer.from(`RemoteIFES-e2e-fixture-1.0.0-10000-${"0".repeat(8192)}`, "utf8");
  const meta = {
    file: "RemoteIFES-1.0.0-10000.apk",
    version: "1.0.0",
    build: "10000",
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    certificateSha256: crypto.createHash("sha256").update("remoteifes-e2e-fixture-certificate").digest("hex"),
    serverOrigin: `${req.protocol}://${req.get("host")}`,
    releaseDate: "2026-09-01",
    notes: ["Correções de estabilidade no controle das salas."],
    artifactType: "release",
    signed: true,
    debuggable: false,
    minSdk: 24,
    targetSdk: 36,
    fonte: "harness-fixture",
  };
  fs.writeFileSync(path.join(RELEASE_DIR_E2E, meta.file), bytes);
  fs.writeFileSync(path.join(RELEASE_DIR_E2E, "release.json"), JSON.stringify(meta, null, 2));
  return { meta, tamanhoBytes: bytes.length };
}

app.post("/__e2e/publicar-apk", (req, res) => {
  try {
    const { meta, tamanhoBytes } = gerarReleaseFixture(req);
    res.json({
      ok: true,
      fonte: meta.fonte,
      version: meta.version,
      build: meta.build,
      sha256: meta.sha256,
      certificateSha256: meta.certificateSha256,
      releaseDate: meta.releaseDate,
      notes: meta.notes,
      minSdk: meta.minSdk,
      targetSdk: meta.targetSdk,
      tamanhoBytes,
    });
  } catch (erro) {
    res.status(500).json({ ok: false, erro: erro.message });
  }
});

app.post("/__e2e/despublicar-apk", (req, res) => {
  try {
    limparReleaseE2E();
    res.json({ ok: true });
  } catch (erro) {
    res.status(500).json({ ok: false, erro: erro.message });
  }
});

app.post("/__e2e/publicar-firmware", (req, res) => {
  try {
    const versao = typeof req.query.versao === "string" && req.query.versao ? req.query.versao : "4.1.0";
    const origem = path.join(TMP, "firmware-e2e.bin");
    const bytes = Buffer.alloc(128 * 1024, 3);
    bytes[0] = 0xe9;
    fs.writeFileSync(origem, bytes);
    res.json({ ok: true, manifesto: otaService.publicarFirmware({ origem, versao, notas: "fixture e2e" }) });
  } catch (erro) {
    res.status(500).json({ ok: false, erro: erro.message });
  }
});

app.post("/__e2e/comportamento-ota/:modo", (req, res) => {
  if (fake) fake.definirComportamentoOta(req.params.modo);
  res.json({ ok: true });
});

app.post("/__e2e/remover-firmware", (req, res) => {
  fs.rmSync(path.join(TMP, "firmware"), { recursive: true, force: true });
  if (fake) {
    fake.definirComportamentoOta("ok");
    fake.definirFirmware("4.0.0");
  }
  res.json({ ok: true });
});

function salaDoHistoricoSintetico() {
  return db.prepare("SELECT sala FROM salas WHERE sala <> ? AND mac IS NULL ORDER BY sala DESC LIMIT 1").get(SALA_COM_DISPOSITIVO).sala;
}

function limparHistoricoMonitoramento() {
  db.prepare("DELETE FROM monitoramento_amostras").run();
  db.prepare("DELETE FROM monitoramento_horas").run();
  db.prepare("DELETE FROM esp_eventos WHERE sala = ?").run(salaDoHistoricoSintetico());
  db.prepare("DELETE FROM comandos_log WHERE usuario = 'e2e-historico'").run();
  db.prepare("DELETE FROM notificacoes WHERE tipo IN ('esp32_ota_falha', 'esp32_ota_ok') AND mensagem LIKE 'e2e-historico%'").run();
  monitoramentoService.limparCacheHistorico();
}

function semearHistoricoMonitoramento(opcoes) {
  limparHistoricoMonitoramento();
  db.exec("BEGIN");
  try {
    inserirHistoricoMonitoramento(opcoes);
    db.exec("COMMIT");
  } catch (erro) {
    db.exec("ROLLBACK");
    throw erro;
  }
  monitoramentoService.consolidarHoras();
  monitoramentoService.limparCacheHistorico();
  return {
    amostras: db.prepare("SELECT COUNT(*) n FROM monitoramento_amostras").get().n,
    horas: db.prepare("SELECT COUNT(*) n FROM monitoramento_horas").get().n,
  };
}

function inserirHistoricoMonitoramento({ horas = 26, lacunaMinutos = 40, reinicioMinutos = 300 } = {}) {
  const minutosAtras = (min) => db.prepare("SELECT datetime('now', ?) d").get(`-${min} minutes`).d;
  const totalMinutos = Math.round(horas * 60);
  const bootA = minutosAtras(totalMinutos + 30);
  const bootB = minutosAtras(reinicioMinutos);
  for (let m = totalMinutos; m >= 1; m -= 1) {
    if (m > reinicioMinutos + 20 && m <= reinicioMinutos + 20 + lacunaMinutos) continue;
    if (m > reinicioMinutos && m <= reinicioMinutos + 3) continue;
    const fase = (totalMinutos - m) / totalMinutos;
    monitoramentoService.gravarAmostra({
      inicioProcesso: m > reinicioMinutos ? bootA : bootB,
      rssMB: m > reinicioMinutos ? 62 + fase * 30 + (m % 7) : 48 + (totalMinutos - m) * 0.01 + (m % 5),
      cpuPercent: 2 + (m % 11) + (m % 97 === 0 ? 35 : 0),
      carga1: 0.2,
      bancoMs: 0.3 + (m % 13) / 10 + (m % 211 === 0 ? 9 : 0),
      bancoBytes: 3_200_000 + (totalMinutos - m) * 120,
      walBytes: (m % 60) * 4096,
      discoLivreBytes: 21_000_000_000 - (totalMinutos - m) * 20_000,
      discoTotalBytes: 64_000_000_000,
      espComMac: 6,
      espOnline: m % 180 < 12 ? 4 : 6,
      espWs: m % 180 < 12 ? 4 : 6,
      telemetriaFalhas: m % 240 === 0 ? 1 : 0,
      credencialFalhas: m === 500 ? 2 : 0,
      schedulerFalhas: 0,
      bancoFalhas: 0,
    }, minutosAtras(m));
  }
  const sala = salaDoHistoricoSintetico();
  const evento = db.prepare("INSERT INTO esp_eventos (sala, status, criadoEm) VALUES (?, ?, ?)");
  for (const m of [1400, 1100, 720, 400, 90]) {
    evento.run(sala, "offline", minutosAtras(m + 2));
    evento.run(sala, "online", minutosAtras(m));
  }
  const comando = db.prepare("INSERT INTO comandos_log (usuario, sala, cmd, valor, origem, criadoEm) VALUES ('e2e-historico', ?, ?, ?, ?, ?)");
  for (let m = totalMinutos; m >= 1; m -= 47) {
    comando.run(sala, "ligar", null, m % 3 === 0 ? "agendamento" : "manual", minutosAtras(m));
    if (m % 5 === 0) comando.run(sala, "desligar", null, "esp32_local", minutosAtras(m));
  }
  const notificacao = db.prepare("INSERT INTO notificacoes (tipo, sala, mensagem, lida, criadoEm) VALUES (?, ?, ?, 1, ?)");
  notificacao.run("esp32_ota_falha", sala, "e2e-historico falha", minutosAtras(650));
  notificacao.run("esp32_ota_ok", sala, "e2e-historico ok", minutosAtras(600));
}

app.post("/__e2e/monitoramento-historico", (req, res) => {
  try {
    res.json({ ok: true, ...semearHistoricoMonitoramento(req.body || {}) });
  } catch (erro) {
    res.status(500).json({ ok: false, erro: erro.message });
  }
});

app.post("/__e2e/monitoramento-historico/limpar", (req, res) => {
  limparHistoricoMonitoramento();
  res.json({ ok: true });
});

app.post("/__e2e/encerrar", (req, res) => {
  res.json({ ok: true });
  setImmediate(encerrar);
});

let fake = null;

server.listen(PORT, "127.0.0.1", () => {
  fake = iniciarFakeEsp32({
    url: `ws://127.0.0.1:${PORT}`,
    sala: SALA_COM_DISPOSITIVO,
    mac: MAC_DISPOSITIVO,
  });
  console.log(`[e2e-api] ready at http://127.0.0.1:${PORT} (db ${process.env.REMOTEIFES_DB_PATH})`);
});

function encerrar() {
  try {
    if (fake) fake.parar();
  } catch {}
  try {
    statusHub.encerrar();
  } catch {}
  try {
    deviceHub.encerrar();
  } catch {}
  server.close(() => {
    try {
      db.close();
    } catch {}
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGTERM", encerrar);
process.on("SIGINT", encerrar);
