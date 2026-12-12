const db = require("../config/database");
const { buscar: buscarSala, agendamentoOcorreHoje, diasDoAgendamento } = require("./salasService");
const { dataAtualBrasiliaISO, dataISOValida, horaAtualBrasilia } = require("../utils/tempo");

const MODOS_VALIDOS = ["reserva", "ligar_completo", "ligar_intervalo"];
const HORA_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalizarInteiro(valor, padrao, min, max) {
  if (valor === undefined || valor === null || valor === "") return padrao;
  if (!/^\d+$/.test(String(valor).trim())) return padrao;
  const n = Number(valor);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : padrao;
}

const MAX_ATIVOS_POR_USUARIO = normalizarInteiro(process.env.AGENDAMENTOS_MAX_ATIVOS_POR_USUARIO, 300, 1, 100000);

function horaValida(valor) {
  return typeof valor === "string" && HORA_REGEX.test(valor);
}

function erroHorarioAgendamento(horaInicio, horaFim) {
  if (!horaValida(horaInicio) || !horaValida(horaFim)) {
    return "horário inválido: use o formato HH:MM (00:00–23:59)";
  }
  if (horaInicio >= horaFim) return "horário inválido: início deve ser antes do fim";
  return null;
}

function normalizarModo(modo) {
  return MODOS_VALIDOS.includes(modo) ? modo : "ligar_completo";
}

function erroIntervaloLigar(horaInicio, horaFim, ligarInicio, ligarFim) {
  if (!horaValida(ligarInicio) || !horaValida(ligarFim) || ligarInicio >= ligarFim) {
    return "intervalo para ligar o ar-condicionado inválido";
  }
  if (ligarInicio < horaInicio || ligarFim > horaFim) {
    return "o intervalo para ligar deve estar dentro do período reservado";
  }
  return null;
}

function paraSaida(a) {
  return {
    id: a.id,
    sala: a.sala,
    usuarioNome: a.usuarioNome,
    usuarioLogin: a.usuarioLogin,
    data: a.data,
    horaInicio: a.horaInicio,
    horaFim: a.horaFim,
    temperatura: a.temperatura,
    modo: a.modo,
    ligarInicio: a.ligarInicio,
    ligarFim: a.ligarFim,
    diasSemana: diasDoAgendamento(a),
    ativo: !!a.ativo,
  };
}

function semanaisAtivos() {
  return require("./configuracoesService").obter().agendamentosSemanais === true;
}

function dataMaximaAgendamento(hoje) {
  return `${hoje.slice(0, 4)}-12-31`;
}

function erroDataAgendamento(data, hoje = dataAtualBrasiliaISO()) {
  if (!dataISOValida(data)) return "informe uma data válida (AAAA-MM-DD) para o agendamento";
  const maxima = dataMaximaAgendamento(hoje);
  if (data < hoje || data > maxima) {
    return `o agendamento deve ser para hoje ou uma data até 31/12/${maxima.slice(0, 4)}`;
  }
  return null;
}

function opcoes() {
  const cfg = require("./configuracoesService").obter();
  const dd = cfg.desligamentoDiario;
  return {
    dataMaxima: dataMaximaAgendamento(dataAtualBrasiliaISO()),
    semanais: cfg.agendamentosSemanais === true,
    desligamentoDiario: { ativo: require("./desligamentoDiarioService").emVigor(dd), hora: dd.hora, escopo: dd.escopo, salas: dd.escopo === "selecionadas" ? dd.salas : [] },
  };
}

function normalizarDiasSemana(valor) {
  if (valor === undefined || valor === null) return [];
  if (!Array.isArray(valor) || !valor.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
    throw new Error("dias da semana inválidos: use números de 0 (domingo) a 6 (sábado)");
  }
  return [...new Set(valor)].sort((a, b) => a - b);
}

// Candidates for `dataISO`: single schedules of that date and weekly ones started on or before it.
// Callers keep only those for which agendamentoOcorreHoje() holds.
const FILTRO_DATA = "(a.data = ? OR (a.diasSemanais IS NOT NULL AND a.data <= ?))";

function listar({ sala, usuarioId } = {}) {
  let query = `
    SELECT a.*, u.nome AS usuarioNome, u.usuario AS usuarioLogin
    FROM agendamentos a
    JOIN usuarios u ON u.id = a.usuarioId
    WHERE 1=1
  `;
  const params = [];
  if (sala) {
    query += " AND a.sala = ?";
    params.push(sala);
  }
  if (usuarioId) {
    query += " AND a.usuarioId = ?";
    params.push(usuarioId);
  }
  query += " ORDER BY a.data, a.horaInicio, a.id";

  return db.prepare(query).all(...params).map(paraSaida);
}

function salasComAgendamentoAtivo() {
  const agora = new Date();
  const hora = horaAtualBrasilia(agora);
  const hoje = dataAtualBrasiliaISO(agora);
  const reservas = db.prepare(`
    SELECT a.*, u.nome AS usuarioNome, u.usuario AS usuarioLogin
    FROM agendamentos a
    JOIN usuarios u ON u.id = a.usuarioId
    WHERE a.ativo = 1 AND ${FILTRO_DATA} AND a.horaInicio <= ? AND a.horaFim > ?
  `).all(hoje, hoje, hora, hora);
  // Sorting the few matching rows here keeps the lowest id per room; ORDER BY in SQL would make
  // SQLite walk the whole table by rowid instead of using the date indexes.
  reservas.sort((a, b) => a.id - b.id);
  // Settings only matter for weekly rows: read them once, and only if one is found.
  let cfg = null;
  const resultado = {};
  for (const ag of reservas) {
    if (Object.hasOwn(resultado, ag.sala)) continue;
    if (diasDoAgendamento(ag).length) cfg ??= require("./configuracoesService").obter();
    if (!agendamentoOcorreHoje(ag, hoje, cfg)) continue;
    resultado[ag.sala] = {
      agendamentoId: ag.id,
      usuarioId: ag.usuarioId,
      usuarioNome: ag.usuarioNome,
      usuarioLogin: ag.usuarioLogin,
      horaInicio: ag.horaInicio,
      horaFim: ag.horaFim,
    };
  }
  return resultado;
}

function compartilhamDia(a, b) {
  const diasA = diasDoAgendamento(a);
  const diasB = diasDoAgendamento(b);
  if (!diasA.length && !diasB.length) return a.data === b.data;
  if (diasA.length && diasB.length) return diasA.some((d) => diasB.includes(d));
  const [unico, semanal, dias] = diasA.length ? [b, a, diasA] : [a, b, diasB];
  return unico.data >= semanal.data && dias.includes(diaDaSemana(unico.data));
}

function diaDaSemana(dataISO) {
  return new Date(`${dataISO}T12:00:00Z`).getUTCDay();
}

const NOMES_DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

function descreverHorarioAgendado(ag, diasPropostos = null) {
  const dias = diasDoAgendamento(ag).filter((d) => !diasPropostos || diasPropostos.includes(d));
  const quando = dias.length ? `toda ${dias.map((d) => NOMES_DIAS[d]).join(", ")}` : `em ${ag.data}`;
  return `${quando} (${ag.horaInicio}–${ag.horaFim})`;
}

function agendamentosConflitam(novoAg, existente, semanais) {
  // Paused weekly schedules never run, so they do not block one-off bookings; on reactivation the
  // one-off booking wins over the weekly occurrence it overlaps (see agendamentoOcorreHoje).
  return novoAg.horaInicio < existente.horaFim && novoAg.horaFim > existente.horaInicio
    && (semanais || !diasDoAgendamento(existente).length) && compartilhamDia(novoAg, existente);
}

function validarConflito(sala, novoAg, ignorarId = null) {
  const existentes = db.prepare(`
    SELECT * FROM agendamentos WHERE sala = ? AND ativo = 1 ${ignorarId ? "AND id != ?" : ""}
      AND horaInicio < ? AND horaFim > ?
    ORDER BY id
  `).iterate(...(ignorarId ? [sala, ignorarId] : [sala]), novoAg.horaFim, novoAg.horaInicio);

  // While weekly schedules are paused, a weekly one being reactivated is still checked against the
  // other weekly ones (they would both run once the option returns), but one-off bookings keep their
  // priority over it instead of blocking it.
  const semanais = semanaisAtivos();
  const pausadoSemanal = !semanais && diasDoAgendamento(novoAg).length > 0;
  for (const ag of existentes) {
    const conflita = pausadoSemanal
      ? diasDoAgendamento(ag).length > 0 && agendamentosConflitam(novoAg, ag, true)
      : agendamentosConflitam(novoAg, ag, semanais);
    if (conflita) {
      throw new Error(`conflito com outro agendamento já existente nesta sala ${descreverHorarioAgendado(ag)}`);
    }
  }
}

function erroLimiteAtivos(usuarioId) {
  const { n } = db.prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT 1 FROM agendamentos WHERE usuarioId = ? AND ativo = 1 LIMIT ?
    )
  `).get(usuarioId, MAX_ATIVOS_POR_USUARIO);
  return n >= MAX_ATIVOS_POR_USUARIO
    ? `limite de ${MAX_ATIVOS_POR_USUARIO} agendamentos ativos por usuário atingido; remova ou desative agendamentos antigos`
    : null;
}

function criar({ sala, usuarioId, data, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, diasSemana }) {
  if (typeof sala !== "string") throw new Error("sala inválida");
  const salaRow = buscarSala(sala);
  if (!salaRow) throw new Error("sala não encontrada");

  const erroData = erroDataAgendamento(data);
  if (erroData) throw new Error(erroData);
  const dias = normalizarDiasSemana(diasSemana);
  if (dias.length && !semanaisAtivos()) {
    throw new Error("os agendamentos semanais estão desativados pela administração");
  }

  const erroHorario = erroHorarioAgendamento(horaInicio, horaFim);
  if (erroHorario) throw new Error(erroHorario);

  const configuracoesService = require("./configuracoesService");
  const { minima, maxima } = configuracoesService.limitesEfetivosDaSala(salaRow);
  const temp = Number(temperatura);
  if (Number.isNaN(temp) || temp < minima || temp > maxima) {
    throw new Error(`temperatura deve estar entre ${minima} e ${maxima}`);
  }

  const erroLimite = erroLimiteAtivos(usuarioId);
  if (erroLimite) throw new Error(erroLimite);

  const modoFinal = normalizarModo(modo);
  let ligarInicioFinal = null;
  let ligarFimFinal = null;

  if (modoFinal === "ligar_intervalo") {
    const erroIntervalo = erroIntervaloLigar(horaInicio, horaFim, ligarInicio, ligarFim);
    if (erroIntervalo) throw new Error(erroIntervalo);
    ligarInicioFinal = ligarInicio;
    ligarFimFinal = ligarFim;
  }
  if (modoFinal !== "reserva") {
    require("./desligamentoDiarioService").validarJanelaLigar(
      sala,
      ligarInicioFinal || horaInicio,
      ligarFimFinal || horaFim
    );
  }

  const diasSemanais = dias.length ? dias.join(",") : null;
  validarConflito(sala, { data, horaInicio, horaFim, diasSemanais });

  const info = db.prepare(`
    INSERT INTO agendamentos (sala, usuarioId, data, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, diasSemanais, ativo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(sala, usuarioId, data, horaInicio, horaFim, temp, modoFinal, ligarInicioFinal, ligarFimFinal, diasSemanais);

  return db.prepare("SELECT * FROM agendamentos WHERE id = ?").get(info.lastInsertRowid);
}

function buscarPorId(id) {
  return db.prepare("SELECT * FROM agendamentos WHERE id = ?").get(id);
}

function alternar(id, ativo, requisitante) {
  const ag = buscarPorId(id);
  if (!ag) throw new Error("agendamento não encontrado");
  if (ag.usuarioId !== requisitante.id && !requisitante.isAdmin) {
    throw new Error("apenas o autor ou um administrador pode alterar este agendamento");
  }
  if (ativo && !ag.ativo) {
    // Reactivating counts against the owner's cap like a new booking (the row itself is not yet active).
    const erroLimite = erroLimiteAtivos(ag.usuarioId);
    if (erroLimite) throw new Error(erroLimite);
  }
  if (ativo) validarConflito(ag.sala, ag, ag.id);
  db.prepare("UPDATE agendamentos SET ativo = ? WHERE id = ?").run(ativo ? 1 : 0, id);
  return buscarPorId(id);
}

function remover(id, requisitante) {
  const ag = buscarPorId(id);
  if (!ag) throw new Error("agendamento não encontrado");
  if (ag.usuarioId !== requisitante.id && !requisitante.isAdmin) {
    throw new Error("apenas o autor ou um administrador pode remover este agendamento");
  }
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM agendamentos_execucoes WHERE agendamentoId = ?").run(id);
    db.prepare("DELETE FROM agendamentos WHERE id = ?").run(id);
    db.exec("COMMIT");
  } catch (erro) {
    db.exec("ROLLBACK");
    throw erro;
  }
}

function registrarExecucao(agendamentoId, tipo, dataISO = dataAtualBrasiliaISO()) {
  db.prepare(`
    INSERT INTO agendamentos_execucoes (agendamentoId, tipo, dataExecucao) VALUES (?, ?, ?)
  `).run(agendamentoId, tipo, dataISO);
}

function jaExecutadoHoje(agendamentoId, tipo, dataISO) {
  const linha = db.prepare(`
    SELECT 1 FROM agendamentos_execucoes
    WHERE agendamentoId = ? AND tipo = ?
      AND (dataExecucao = ? OR (dataExecucao IS NULL AND date(executadoEm, '-3 hours') = ?))
    LIMIT 1
  `).get(agendamentoId, tipo, dataISO, dataISO);
  return !!linha;
}

// Schedules that turned a room on yesterday and never turned it off (server down at the end time).
// For a weekly schedule, yesterday's occurrence is the one checked.
function listarDesligamentosPendentesDeOntem(dataISO = dataAtualBrasiliaISO()) {
  const ontem = db.prepare("SELECT date(?, '-1 day') AS d").get(dataISO).d;
  const execucao = (tipo) => `
    SELECT 1 FROM agendamentos_execucoes e
    WHERE e.agendamentoId = a.id AND e.tipo = '${tipo}'
      AND (e.dataExecucao = ? OR (e.dataExecucao IS NULL AND date(e.executadoEm, '-3 hours') = ?))`;
  return db.prepare(`
    SELECT a.*
    FROM agendamentos a
    WHERE a.ativo = 1 AND a.modo != 'reserva' AND ${FILTRO_DATA}
      AND EXISTS (${execucao("ligar")})
      AND NOT EXISTS (${execucao("desligar")})
    ORDER BY a.horaInicio, a.id
  `).all(ontem, ontem, ontem, ontem, ontem, ontem)
    .filter((a) => agendamentoOcorreHoje(a, ontem))
    .map((a) => ({ ...a, data: ontem }));
}

function listarAtivosParaAgendador(dataISO = dataAtualBrasiliaISO()) {
  const linhas = db.prepare(`
    SELECT a.*, u.usuario AS usuarioLogin
    FROM agendamentos a
    JOIN usuarios u ON u.id = a.usuarioId
    WHERE a.ativo = 1 AND ${FILTRO_DATA}
    ORDER BY a.horaInicio, a.id
  `).all(dataISO, dataISO);
  let cfg = null;
  return linhas.filter((a) => {
    if (diasDoAgendamento(a).length) cfg ??= require("./configuracoesService").obter();
    return agendamentoOcorreHoje(a, dataISO, cfg);
  });
}

module.exports = {
  agendamentosConflitam,
  descreverHorarioAgendado,
  diaDaSemana,
  erroDataAgendamento,
  erroHorarioAgendamento,
  erroIntervaloLigar,
  erroLimiteAtivos,
  normalizarModo,
  listar,
  opcoes,
  salasComAgendamentoAtivo,
  criar,
  buscarPorId,
  alternar,
  remover,
  registrarExecucao,
  jaExecutadoHoje,
  listarAtivosParaAgendador,
  listarDesligamentosPendentesDeOntem,
};
