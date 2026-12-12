const db = require("../config/database");

function criarSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT NOT NULL UNIQUE,
      senhaHash TEXT NOT NULL,
      nome TEXT NOT NULL,
      isAdmin INTEGER NOT NULL DEFAULT 0,
      nivel INTEGER NOT NULL DEFAULT 1,
      podeControlar INTEGER NOT NULL DEFAULT 1,
      ativo INTEGER NOT NULL DEFAULT 1,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS salas (
      sala TEXT PRIMARY KEY,
      nome TEXT NOT NULL,
      bloco TEXT NOT NULL,
      andar INTEGER NOT NULL,
      online INTEGER NOT NULL DEFAULT 0,
      ligado INTEGER NOT NULL DEFAULT 0,
      temperatura REAL NOT NULL DEFAULT 24,
      temperaturaAlvo INTEGER NOT NULL DEFAULT 23,
      temperaturaMinima REAL,
      temperaturaMaxima REAL,
      turboAtivo INTEGER NOT NULL DEFAULT 0,
      estadoVersao INTEGER NOT NULL DEFAULT 0,
      irProtocolo INTEGER,
      irProtocoloRegistroId INTEGER,
      ipEsp32 TEXT,
      mac TEXT,
      latitude REAL,
      longitude REAL,
      acessoRestrito INTEGER NOT NULL DEFAULT 0,
      ultimoHeartbeat TEXT,
      atualizadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sala_acessos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL REFERENCES salas(sala),
      usuarioId INTEGER NOT NULL REFERENCES usuarios(id),
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(sala, usuarioId)
    );

    CREATE TABLE IF NOT EXISTS sala_donos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL REFERENCES salas(sala),
      usuarioId INTEGER NOT NULL REFERENCES usuarios(id),
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(sala, usuarioId)
    );

    CREATE TABLE IF NOT EXISTS esp_detectados (
      mac TEXT PRIMARY KEY,
      ip TEXT,
      sala TEXT,
      primeiraDeteccao TEXT NOT NULL DEFAULT (datetime('now')),
      ultimaDeteccao TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS esp_eventos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL REFERENCES salas(sala),
      status TEXT NOT NULL,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS esp_credenciais (
      sala TEXT PRIMARY KEY REFERENCES salas(sala) ON DELETE CASCADE,
      deviceId TEXT NOT NULL UNIQUE,
      segredoHash TEXT NOT NULL,
      segredoHashAnterior TEXT,
      anteriorExpiraEm TEXT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      rotacionadoEm TEXT,
      ultimoUsoEm TEXT,
      revogadoEm TEXT
    );

    CREATE TABLE IF NOT EXISTS agendamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL REFERENCES salas(sala),
      usuarioId INTEGER NOT NULL REFERENCES usuarios(id),
      data TEXT NOT NULL,
      horaInicio TEXT NOT NULL,
      horaFim TEXT NOT NULL,
      temperatura INTEGER NOT NULL,
      modo TEXT NOT NULL DEFAULT 'ligar_completo',
      ligarInicio TEXT,
      ligarFim TEXT,
      diasSemanais TEXT,
      ativo INTEGER NOT NULL DEFAULT 1,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agendamentos_execucoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agendamentoId INTEGER NOT NULL REFERENCES agendamentos(id),
      tipo TEXT NOT NULL,
      dataExecucao TEXT,
      executadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS comandos_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT,
      sala TEXT NOT NULL,
      cmd TEXT NOT NULL,
      valor TEXT,
      origem TEXT NOT NULL,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS esp_acessos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL REFERENCES salas(sala),
      ip TEXT,
      userAgent TEXT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL UNIQUE,
      usuarioId INTEGER NOT NULL REFERENCES usuarios(id),
      login TEXT NOT NULL DEFAULT (datetime('now')),
      logout TEXT,
      ultimoUso TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Remembered access of the mobile app: a revocable device credential that opens a new session
    -- without the password. Only hashes are stored (see acessoLembradoService).
    CREATE TABLE IF NOT EXISTS acessos_lembrados (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seletor TEXT NOT NULL UNIQUE,
      segredoHash TEXT NOT NULL,
      segredoHashAnterior TEXT,
      usuarioId INTEGER NOT NULL REFERENCES usuarios(id),
      carimboSenha TEXT NOT NULL,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      ultimoUso TEXT NOT NULL DEFAULT (datetime('now')),
      revogadoEm TEXT
    );

    CREATE TABLE IF NOT EXISTS configuracoes (
      chave TEXT PRIMARY KEY,
      valor TEXT
    );

    CREATE TABLE IF NOT EXISTS protocolos_ir (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL COLLATE NOCASE UNIQUE,
      isKnown INTEGER NOT NULL DEFAULT 0,
      protocolId INTEGER,
      protocol TEXT,
      hex TEXT,
      rawJson TEXT NOT NULL,
      carrierHz INTEGER NOT NULL DEFAULT 38000,
      failsafeRawJson TEXT,
      failsafeCarrierHz INTEGER,
      failsafeAtualizadoEm TEXT,
      origemSala TEXT REFERENCES salas(sala) ON DELETE SET NULL,
      origemMac TEXT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      atualizadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notificacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tipo TEXT NOT NULL,
      sala TEXT,
      mensagem TEXT NOT NULL,
      lida INTEGER NOT NULL DEFAULT 0,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS relatos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuarioId INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      usuarioNome TEXT,
      usuarioLogin TEXT,
      titulo TEXT NOT NULL,
      descricao TEXT NOT NULL,
      categoria TEXT NOT NULL DEFAULT 'outro',
      sala TEXT,
      pagina TEXT,
      contexto TEXT,
      status TEXT NOT NULL DEFAULT 'novo',
      resposta TEXT,
      revisadoPor INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
      revisadoEm TEXT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      atualizadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS auditoria_eventos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tipo TEXT NOT NULL,
      atorId INTEGER,
      atorLogin TEXT,
      alvoTipo TEXT,
      alvoId TEXT,
      alvoRotulo TEXT,
      descricao TEXT NOT NULL,
      camposAlterados TEXT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS esp_indisponibilidades (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sala TEXT NOT NULL,
      offlineEm TEXT NOT NULL DEFAULT (datetime('now')),
      onlineEm TEXT,
      duracaoSegundos INTEGER
    );

    -- Leftover tables from the energy estimate, which was removed from the system.
    -- No code reads or writes them; they remain only to avoid a destructive migration
    -- on existing databases.
    CREATE TABLE IF NOT EXISTS energia_configuracoes (
      sala TEXT PRIMARY KEY REFERENCES salas(sala) ON DELETE CASCADE,
      potenciaWatts INTEGER NOT NULL,
      tipo TEXT NOT NULL CHECK(tipo IN ('inverter', 'fixo')),
      atualizadoEm TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS energia_estados (
      sala TEXT PRIMARY KEY REFERENCES salas(sala) ON DELETE CASCADE,
      ligado INTEGER NOT NULL,
      temperaturaAlvo REAL NOT NULL,
      temperaturaAmbiente REAL,
      telemetriaEm TEXT,
      processadoAte TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS energia_resumos_diarios (
      sala TEXT NOT NULL REFERENCES salas(sala) ON DELETE CASCADE,
      data TEXT NOT NULL,
      segundosObservados REAL NOT NULL DEFAULT 0,
      segundosLigado REAL NOT NULL DEFAULT 0,
      segundosCargaInverter REAL NOT NULL DEFAULT 0,
      segundosTelemetriaLigado REAL NOT NULL DEFAULT 0,
      temperaturaAlvoPonderada REAL NOT NULL DEFAULT 0,
      temperaturaAmbientePonderada REAL NOT NULL DEFAULT 0,
      segundosTemperaturaAmbiente REAL NOT NULL DEFAULT 0,
      temperaturaAmbienteMin REAL,
      temperaturaAmbienteMax REAL,
      atualizadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (sala, data)
    );

    CREATE TABLE IF NOT EXISTS monitoramento_amostras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      criadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      inicioProcesso TEXT NOT NULL,
      rssMB REAL,
      cpuPercent REAL,
      carga1 REAL,
      bancoMs REAL,
      bancoBytes INTEGER,
      walBytes INTEGER,
      discoLivreBytes INTEGER,
      discoTotalBytes INTEGER,
      espComMac INTEGER,
      espOnline INTEGER,
      espWs INTEGER,
      telemetriaFalhas INTEGER NOT NULL DEFAULT 0,
      credencialFalhas INTEGER NOT NULL DEFAULT 0,
      schedulerFalhas INTEGER NOT NULL DEFAULT 0,
      bancoFalhas INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS monitoramento_horas (
      hora TEXT PRIMARY KEY,
      amostras INTEGER NOT NULL,
      reinicios INTEGER NOT NULL DEFAULT 0,
      rssMB REAL,
      rssMBMax REAL,
      cpuPercent REAL,
      cpuPercentMax REAL,
      carga1 REAL,
      bancoMs REAL,
      bancoMsMax REAL,
      bancoBytes REAL,
      walBytes REAL,
      walBytesMax INTEGER,
      discoLivreBytes REAL,
      discoLivreBytesMin INTEGER,
      discoTotalBytes REAL,
      espComMac REAL,
      espOnline REAL,
      espOnlineMin INTEGER,
      espWs REAL,
      telemetriaFalhas INTEGER NOT NULL DEFAULT 0,
      credencialFalhas INTEGER NOT NULL DEFAULT 0,
      schedulerFalhas INTEGER NOT NULL DEFAULT 0,
      bancoFalhas INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS desligamento_diario_execucoes (
      data TEXT NOT NULL,
      hora TEXT NOT NULL,
      sala TEXT NOT NULL,
      resultado TEXT NOT NULL CHECK (resultado IN ('desligado', 'ja_desligado', 'intencao_mais_nova', 'agendamento_ativo')),
      executadoEm TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (data, hora, sala)
    );
  `);

  migrarColunasUsuarios();
  migrarColunasAgendamentos();
  migrarColunasAgendamentosExecucoes();
  migrarColunasSalas();
  migrarColunasProtocolosIr();
  migrarColunasMonitoramentoHoras();
  migrarColunasEspCredenciais();
  migrarColunasSessoes();
  corrigirCodigoSalasCampus();
  removerTabelasObsoletas();
  criarIndices();
}

const MEDIDAS_MONITORAMENTO = [
  "rssMB", "cpuPercent", "carga1", "bancoMs", "bancoBytes", "walBytes",
  "discoLivreBytes", "discoTotalBytes", "espComMac", "espOnline", "espWs",
];

// Session opened from a remembered access (acessoLembradoService): revoking the access also ends
// the sessions it opened.
function migrarColunasSessoes() {
  const colunas = db.prepare(`PRAGMA table_info(sessoes)`).all().map((c) => c.name);
  if (!colunas.includes("acessoLembradoId")) db.exec(`ALTER TABLE sessoes ADD COLUMN acessoLembradoId INTEGER`);
}

function migrarColunasEspCredenciais() {
  const colunas = db.prepare(`PRAGMA table_info(esp_credenciais)`).all().map((c) => c.name);
  for (const [coluna, tipo] of [
    ["segredoHashPendente", "TEXT"],
    ["pendenteCriadoEm", "TEXT"],
    ["pendenteEntregueEm", "TEXT"],
    // Mesh session keys derived from each generation's secret (see esp32CredenciaisService).
    ["chaveMesh", "TEXT"],
    ["chaveMeshPendente", "TEXT"],
    ["chaveMeshAnterior", "TEXT"],
    ["provisionamentoPendenteAte", "TEXT"],
  ]) {
    if (!colunas.includes(coluna)) db.exec(`ALTER TABLE esp_credenciais ADD COLUMN ${coluna} ${tipo}`);
  }
}

function migrarColunasMonitoramentoHoras() {
  const colunas = db.prepare(`PRAGMA table_info(monitoramento_horas)`).all().map((c) => c.name);
  for (const medida of MEDIDAS_MONITORAMENTO) {
    const coluna = `${medida}Amostras`;
    if (!colunas.includes(coluna)) db.exec(`ALTER TABLE monitoramento_horas ADD COLUMN ${coluna} INTEGER`);
  }
}

function criarIndices() {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_relatos_status ON relatos(status);
    CREATE INDEX IF NOT EXISTS idx_relatos_usuario ON relatos(usuarioId);
    CREATE INDEX IF NOT EXISTS idx_relatos_criado ON relatos(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_relatos_status_atualizado ON relatos(status, atualizadoEm);

    CREATE INDEX IF NOT EXISTS idx_comandos_log_criado ON comandos_log(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_comandos_log_sala_criado ON comandos_log(sala, criadoEm);
    CREATE INDEX IF NOT EXISTS idx_esp_eventos_criado ON esp_eventos(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_esp_eventos_status_criado ON esp_eventos(status, criadoEm);
    CREATE INDEX IF NOT EXISTS idx_esp_acessos_criado ON esp_acessos(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_notificacoes_lida_criado ON notificacoes(lida, criadoEm);
    CREATE INDEX IF NOT EXISTS idx_notificacoes_criado ON notificacoes(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_notificacoes_tipo_sala_criado ON notificacoes(tipo, sala, criadoEm);
    CREATE INDEX IF NOT EXISTS idx_sessoes_login ON sessoes(login);
    CREATE INDEX IF NOT EXISTS idx_sessoes_logout ON sessoes(logout);
    CREATE INDEX IF NOT EXISTS idx_acessos_lembrados_usuario ON acessos_lembrados(usuarioId);
    CREATE INDEX IF NOT EXISTS idx_sessoes_acesso_lembrado ON sessoes(acessoLembradoId) WHERE acessoLembradoId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_ag_execucoes_executado ON agendamentos_execucoes(executadoEm);
    CREATE INDEX IF NOT EXISTS idx_ag_execucoes_ag_tipo_data ON agendamentos_execucoes(agendamentoId, tipo, dataExecucao);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_usuario_ativo ON agendamentos(usuarioId, ativo);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_usuario_recente ON agendamentos(usuarioId, criadoEm DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_sala_ativo_data ON agendamentos(sala, ativo, data);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_data ON agendamentos(data);
    CREATE INDEX IF NOT EXISTS idx_agendamentos_semanais_ativos ON agendamentos(data) WHERE ativo = 1 AND diasSemanais IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_esp_detectados_ultima ON esp_detectados(ultimaDeteccao);
    CREATE INDEX IF NOT EXISTS idx_auditoria_criado ON auditoria_eventos(criadoEm DESC);
    CREATE INDEX IF NOT EXISTS idx_auditoria_tipo_criado ON auditoria_eventos(tipo, criadoEm DESC);
    CREATE INDEX IF NOT EXISTS idx_auditoria_ator_criado ON auditoria_eventos(atorLogin, criadoEm DESC);
    CREATE INDEX IF NOT EXISTS idx_auditoria_alvo_criado ON auditoria_eventos(alvoRotulo, criadoEm DESC);
    CREATE INDEX IF NOT EXISTS idx_esp_indisp_sala_offline ON esp_indisponibilidades(sala, offlineEm DESC);
    CREATE INDEX IF NOT EXISTS idx_esp_indisp_offline ON esp_indisponibilidades(offlineEm DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_esp_indisp_aberta ON esp_indisponibilidades(sala) WHERE onlineEm IS NULL;
    CREATE INDEX IF NOT EXISTS idx_energia_resumos_data ON energia_resumos_diarios(data);
    CREATE INDEX IF NOT EXISTS idx_protocolos_ir_criado ON protocolos_ir(criadoEm DESC);
    CREATE INDEX IF NOT EXISTS idx_mon_amostras_criado ON monitoramento_amostras(criadoEm);
    CREATE INDEX IF NOT EXISTS idx_desligamento_diario_executado ON desligamento_diario_execucoes(executadoEm);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_salas_mac ON salas(mac) WHERE mac IS NOT NULL;
  `);
}

function migrarColunasUsuarios() {
  const colunas = db.prepare(`PRAGMA table_info(usuarios)`).all().map((c) => c.name);
  if (!colunas.includes("nivel")) {
    db.exec(`ALTER TABLE usuarios ADD COLUMN nivel INTEGER NOT NULL DEFAULT 1`);
    db.exec(`UPDATE usuarios SET nivel = 2 WHERE isAdmin = 1`);
    db.exec(`UPDATE usuarios SET nivel = 3 WHERE usuario = 'admin' AND isAdmin = 1`);
  }
  renomearContaPadraoSuperadmin();
  if (colunas.includes("senha")) {
    try {
      db.exec(`ALTER TABLE usuarios DROP COLUMN senha`);
    } catch (erro) {
      db.exec(`UPDATE usuarios SET senha = '' WHERE senha IS NOT NULL AND senha != ''`);
    }
  }
  if (colunas.includes("podeAgendar")) {
    try {
      db.exec(`ALTER TABLE usuarios DROP COLUMN podeAgendar`);
    } catch (erro) {}
  }
}

function renomearContaPadraoSuperadmin() {
  const antiga = db.prepare("SELECT id, nome FROM usuarios WHERE usuario = 'admin' AND nivel = 3").get();
  if (!antiga) return;
  const conflito = db.prepare("SELECT id FROM usuarios WHERE usuario = 'superadmin'").get();
  if (conflito) return;
  db.prepare("UPDATE usuarios SET usuario = 'superadmin' WHERE id = ?").run(antiga.id);
  if (antiga.nome === "Administrador") {
    db.prepare("UPDATE usuarios SET nome = 'Superadministrador' WHERE id = ?").run(antiga.id);
  }
}

function migrarColunasAgendamentos() {
  const colunas = db.prepare(`PRAGMA table_info(agendamentos)`).all().map((c) => c.name);
  if (!colunas.includes("data")) {
    db.exec(`ALTER TABLE agendamentos ADD COLUMN data TEXT`);
    if (colunas.includes("dataUnica")) {
      db.exec(`UPDATE agendamentos SET data = dataUnica WHERE dataUnica IS NOT NULL`);
    }
    db.exec(`DELETE FROM agendamentos_execucoes WHERE agendamentoId IN (SELECT id FROM agendamentos WHERE data IS NULL)`);
    db.exec(`DELETE FROM agendamentos WHERE data IS NULL`);
  }
  // Weekly schedules: comma-separated weekdays (0 = Sunday) repeating from `data` onwards.
  if (!colunas.includes("diasSemanais")) {
    db.exec(`ALTER TABLE agendamentos ADD COLUMN diasSemanais TEXT`);
  }
  for (const antiga of ["diasSemana", "repeticao", "dataUnica"]) {
    if (colunas.includes(antiga)) {
      try {
        db.exec(`ALTER TABLE agendamentos DROP COLUMN ${antiga}`);
      } catch (erro) {}
    }
  }
}

function migrarColunasAgendamentosExecucoes() {
  const colunas = db.prepare(`PRAGMA table_info(agendamentos_execucoes)`).all().map((c) => c.name);
  if (!colunas.includes("dataExecucao")) {
    db.exec(`ALTER TABLE agendamentos_execucoes ADD COLUMN dataExecucao TEXT`);
  }
}

function migrarColunasSalas() {
  let colunas = db.prepare(`PRAGMA table_info(salas)`).all().map((c) => c.name);
  if (!colunas.includes("mac")) {
    db.exec(`ALTER TABLE salas ADD COLUMN mac TEXT`);
  }
  if (!colunas.includes("latitude")) {
    db.exec(`ALTER TABLE salas ADD COLUMN latitude REAL`);
  }
  if (!colunas.includes("longitude")) {
    db.exec(`ALTER TABLE salas ADD COLUMN longitude REAL`);
  }
  if (!colunas.includes("acessoRestrito")) {
    db.exec(`ALTER TABLE salas ADD COLUMN acessoRestrito INTEGER NOT NULL DEFAULT 0`);
  }
  if (!colunas.includes("temperaturaMinima")) {
    db.exec(`ALTER TABLE salas ADD COLUMN temperaturaMinima REAL`);
  }
  if (!colunas.includes("temperaturaMaxima")) {
    db.exec(`ALTER TABLE salas ADD COLUMN temperaturaMaxima REAL`);
  }
  if (!colunas.includes("turboAtivo")) {
    db.exec(`ALTER TABLE salas ADD COLUMN turboAtivo INTEGER NOT NULL DEFAULT 0`);
  }
  if (!colunas.includes("irProtocolo")) {
    db.exec(`ALTER TABLE salas ADD COLUMN irProtocolo INTEGER`);
  }
  if (!colunas.includes("irProtocoloRegistroId")) {
    db.exec(`ALTER TABLE salas ADD COLUMN irProtocoloRegistroId INTEGER`);
  }
  if (!colunas.includes("fwVersao")) {
    db.exec(`ALTER TABLE salas ADD COLUMN fwVersao TEXT`);
  }
  if (!colunas.includes("umidade")) {
    db.exec(`ALTER TABLE salas ADD COLUMN umidade REAL`);
  }
  if (!colunas.includes("sensor")) {
    db.exec(`ALTER TABLE salas ADD COLUMN sensor TEXT`);
  }
  if (!colunas.includes("estadoVersao")) {
    db.exec(`ALTER TABLE salas ADD COLUMN estadoVersao INTEGER NOT NULL DEFAULT 0`);
  }
  colunas = db.prepare(`PRAGMA table_info(salas)`).all().map((c) => c.name);
  if (colunas.includes("presetId") || colunas.includes("funcoesEstado")) {
    recriarTabelaSalas();
  }
}

function recriarTabelaSalas() {
  db.exec(`PRAGMA foreign_keys = OFF`);
  try {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE salas_nova (
        sala TEXT PRIMARY KEY,
        nome TEXT NOT NULL,
        bloco TEXT NOT NULL,
        andar INTEGER NOT NULL,
        online INTEGER NOT NULL DEFAULT 0,
        ligado INTEGER NOT NULL DEFAULT 0,
        temperatura REAL NOT NULL DEFAULT 24,
        temperaturaAlvo INTEGER NOT NULL DEFAULT 23,
        temperaturaMinima REAL,
        temperaturaMaxima REAL,
        turboAtivo INTEGER NOT NULL DEFAULT 0,
        estadoVersao INTEGER NOT NULL DEFAULT 0,
        irProtocolo INTEGER,
        irProtocoloRegistroId INTEGER,
        fwVersao TEXT,
        umidade REAL,
        sensor TEXT,
        ipEsp32 TEXT,
        mac TEXT,
        latitude REAL,
        longitude REAL,
        acessoRestrito INTEGER NOT NULL DEFAULT 0,
        ultimoHeartbeat TEXT,
        atualizadoEm TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO salas_nova (
        sala, nome, bloco, andar, online, ligado, temperatura, temperaturaAlvo,
        temperaturaMinima, temperaturaMaxima, turboAtivo, estadoVersao, irProtocolo, irProtocoloRegistroId, ipEsp32,
        fwVersao, umidade, sensor, mac, latitude, longitude, acessoRestrito, ultimoHeartbeat, atualizadoEm
      )
      SELECT
        sala, nome, bloco, andar, online, ligado, temperatura, temperaturaAlvo,
        temperaturaMinima, temperaturaMaxima, turboAtivo, estadoVersao, irProtocolo, irProtocoloRegistroId, ipEsp32,
        fwVersao, umidade, sensor, mac, latitude, longitude, acessoRestrito, ultimoHeartbeat, atualizadoEm
      FROM salas;
      DROP TABLE salas;
      ALTER TABLE salas_nova RENAME TO salas;
      COMMIT;
    `);
  } catch (erro) {
    try {
      db.exec(`ROLLBACK`);
    } catch (rollbackErro) {}
    throw erro;
  } finally {
    db.exec(`PRAGMA foreign_keys = ON`);
  }

  const inconsistencias = db.prepare(`PRAGMA foreign_key_check`).all();
  if (inconsistencias.length > 0) {
    throw new Error("migração de salas deixou referências inválidas");
  }
}

// Rooms seeded under a code that names another floor. Each code is moved in every table that
// stores it, only while the old row is still on the original floor and the new code is free.
const CODIGOS_SALAS_CORRIGIDOS = [
  { antigo: "B-208", novo: "B-308", bloco: "B", andar: 3 },
];

function corrigirCodigoSalasCampus() {
  corrigirCodigoSalasEmTabelas();
  corrigirCodigoSalasEmConfiguracoes();
}

// Settings keep room codes inside JSON (the daily shutdown's selected rooms). A moved code is
// rewritten there too, also on databases whose rows were moved before this step existed.
function corrigirCodigoSalasEmConfiguracoes() {
  const existe = db.prepare("SELECT 1 FROM salas WHERE sala = ?");
  const trocas = CODIGOS_SALAS_CORRIGIDOS.filter((c) => !existe.get(c.antigo) && existe.get(c.novo));
  if (trocas.length === 0) return;
  for (const { chave, valor } of db.prepare("SELECT chave, valor FROM configuracoes").all()) {
    let dado;
    try {
      dado = JSON.parse(valor);
    } catch (erro) {
      continue;
    }
    if (!dado || typeof dado !== "object" || !Array.isArray(dado.salas)) continue;
    let mudou = false;
    const salas = dado.salas.map((sala) => {
      const troca = trocas.find((c) => c.antigo === sala);
      if (!troca) return sala;
      mudou = true;
      return troca.novo;
    });
    if (!mudou) continue;
    dado.salas = [...new Set(salas)].sort();
    db.prepare("UPDATE configuracoes SET valor = ? WHERE chave = ?").run(JSON.stringify(dado), chave);
  }
}

function corrigirCodigoSalasEmTabelas() {
  const pendentes = CODIGOS_SALAS_CORRIGIDOS.filter((c) => {
    const antiga = db.prepare("SELECT bloco, andar FROM salas WHERE sala = ?").get(c.antigo);
    if (!antiga || antiga.bloco !== c.bloco || Number(antiga.andar) !== c.andar) return false;
    return !db.prepare("SELECT 1 FROM salas WHERE sala = ?").get(c.novo);
  });
  if (pendentes.length === 0) return;

  const colunas = [];
  for (const { name: tabela } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    for (const { name: coluna } of db.prepare(`PRAGMA table_info("${tabela}")`).all()) {
      if (coluna === "sala" || coluna === "origemSala") colunas.push([tabela, coluna]);
    }
  }

  db.exec(`PRAGMA foreign_keys = OFF`);
  try {
    db.exec(`BEGIN IMMEDIATE`);
    for (const { antigo, novo } of pendentes) {
      for (const [tabela, coluna] of colunas) {
        db.prepare(`UPDATE "${tabela}" SET "${coluna}" = ? WHERE "${coluna}" = ?`).run(novo, antigo);
      }
    }
    if (db.prepare(`PRAGMA foreign_key_check`).all().length > 0) {
      throw new Error("correção de código de sala deixou referências inválidas");
    }
    db.exec(`COMMIT`);
  } catch (erro) {
    try {
      db.exec(`ROLLBACK`);
    } catch (rollbackErro) {}
    throw erro;
  } finally {
    db.exec(`PRAGMA foreign_keys = ON`);
  }
}

function migrarColunasProtocolosIr() {
  const colunas = db.prepare(`PRAGMA table_info(protocolos_ir)`).all().map((c) => c.name);
  for (const [coluna, tipo] of [
    ["failsafeRawJson", "TEXT"],
    ["failsafeCarrierHz", "INTEGER"],
    ["failsafeAtualizadoEm", "TEXT"],
    ["origemMac", "TEXT"],
  ]) {
    if (!colunas.includes(coluna)) db.exec(`ALTER TABLE protocolos_ir ADD COLUMN ${coluna} ${tipo}`);
  }
}

function removerTabelasObsoletas() {
  db.exec(`DROP TABLE IF EXISTS preset_funcoes`);
  db.exec(`DROP TABLE IF EXISTS presets`);
  db.exec(`DROP TABLE IF EXISTS dispositivo_tokens`);
}

module.exports = { criarSchema };
