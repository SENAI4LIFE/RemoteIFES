const db = require("../config/database");
const agendamentos = require("./agendamentosService");
const configuracoes = require("./configuracoesService");
const { erroJanelaLigar } = require("./desligamentoDiarioService");
const { DIAS_AGENDAMENTOS } = require("./retencaoService");
const { agendamentoOcorreHoje, diasDoAgendamento } = require("./salasService");
const { dataAtualBrasiliaISO, horaAtualBrasilia, deslocarDataISO } = require("../utils/tempo");

const MAX_HISTORICO = 200;
const MAX_SUGESTOES = 3;

function minutos(hora) {
  const [h, m] = hora.split(":").map(Number);
  return h * 60 + m;
}

function medianaDuracao(historico) {
  const duracoes = historico.map((ag) => minutos(ag.horaFim) - minutos(ag.horaInicio)).sort((a, b) => a - b);
  const meio = Math.floor(duracoes.length / 2);
  return duracoes.length % 2 ? duracoes[meio] : (duracoes[meio - 1] + duracoes[meio]) / 2;
}

function maisFrequente(historico, campo) {
  const contagens = new Map();
  for (const ag of historico) contagens.set(ag[campo], (contagens.get(ag[campo]) || 0) + 1);
  let valor;
  let maximo = 0;
  for (const [chave, total] of contagens) {
    if (total > maximo) {
      valor = chave;
      maximo = total;
    }
  }
  return valor;
}

function agrupar(historico, dia) {
  const grupos = new Map();
  const historicoDia = [];
  for (const ag of historico) {
    const chave = JSON.stringify([ag.sala, ag.horaInicio, ag.horaFim]);
    if (!grupos.has(chave)) grupos.set(chave, { recente: ag, ocorrencias: 0, noDia: 0 });
    const grupo = grupos.get(chave);
    grupo.ocorrencias++;
    const dias = diasDoAgendamento(ag);
    if (dias.length ? dias.includes(dia) : agendamentos.diaDaSemana(ag.data) === dia) {
      grupo.noDia++;
      historicoDia.push(ag);
    }
  }
  return { grupos: [...grupos.values()], historicoDia };
}

function ativosPorSala(salas, hoje, semanais) {
  const filtroData = semanais
    ? "a.data <= ? AND (a.data = ? OR (a.diasSemanais IS NOT NULL AND a.diasSemanais != ''))"
    : "a.data = ?";
  // Keep the capped set of rooms on the outer side of the join.
  const ativos = db.prepare(`
    SELECT a.sala, a.usuarioId, a.data, a.horaInicio, a.horaFim, a.diasSemanais
    FROM json_each(?) s
    CROSS JOIN agendamentos a
    WHERE a.sala = s.value AND a.ativo = 1 AND ${filtroData}
    ORDER BY a.id
  `).all(JSON.stringify(salas), ...(semanais ? [hoje, hoje] : [hoje]));
  const porSala = new Map();
  for (const ag of ativos) {
    if (!porSala.has(ag.sala)) porSala.set(ag.sala, []);
    porSala.get(ag.sala).push(ag);
  }
  return porSala;
}

function avaliar(grupo, origem, usuarioId, hoje, ativos, cfg, erroLimite) {
  const { sala, horaInicio, horaFim } = grupo.recente;
  const proposta = { data: hoje, horaInicio, horaFim };
  const conflitos = ativos.filter((ag) => agendamentos.agendamentosConflitam(proposta, ag, cfg.agendamentosSemanais));
  const temAvulso = (ag) => ativos.some((a) => a.data === hoje && !a.diasSemanais
    && agendamentos.agendamentosConflitam(ag, a, true));
  if (conflitos.some((ag) => ag.usuarioId === usuarioId && ag.horaInicio <= horaInicio && ag.horaFim >= horaFim
    && agendamentoOcorreHoje(ag, hoje, cfg, temAvulso))) return null;

  const { minima, maxima } = configuracoes.limitesEfetivosDaSala(grupo.recente, cfg);
  const original = grupo.recente.temperatura;
  const temperatura = Math.min(maxima, Math.max(minima, original));
  const modo = agendamentos.normalizarModo(grupo.recente.modo);
  const ligarInicio = modo === "ligar_intervalo" ? grupo.recente.ligarInicio : null;
  const ligarFim = modo === "ligar_intervalo" ? grupo.recente.ligarFim : null;
  const erroIntervalo = modo === "ligar_intervalo" && agendamentos.erroIntervaloLigar(horaInicio, horaFim, ligarInicio, ligarFim);
  const erroCorte = modo !== "reserva" && !erroIntervalo
    && erroJanelaLigar(sala, ligarInicio || horaInicio, ligarFim || horaFim, cfg.desligamentoDiario);
  const conflito = conflitos.find((ag) => ag.usuarioId !== usuarioId) || conflitos[0];
  const erroConflito = conflito && `Horário em conflito com outro agendamento (${conflito.horaInicio}–${conflito.horaFim}).`;
  const avisos = [erroLimite, erroIntervalo, erroCorte, erroConflito].filter(Boolean);
  const podeCriar = avisos.length === 0;
  if (temperatura !== original) avisos.push(`Temperatura ajustada para ${temperatura} °C conforme o limite atual da sala.`);

  return { sala, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, origem, ocorrencias: grupo.ocorrencias, avisos, podeCriar };
}

function recomendar(usuarioId, agora = new Date()) {
  const hoje = dataAtualBrasiliaISO(agora);
  const hora = horaAtualBrasilia(agora);
  const historico = db.prepare(`
    SELECT a.sala, a.data, a.horaInicio, a.horaFim, a.temperatura, a.modo, a.ligarInicio, a.ligarFim,
      a.diasSemanais, s.temperaturaMinima, s.temperaturaMaxima
    FROM agendamentos a
    JOIN salas s ON s.sala = a.sala
    WHERE a.usuarioId = ? AND a.data <= ? AND (a.data >= ? OR a.diasSemanais IS NOT NULL)
    ORDER BY a.criadoEm DESC, a.id DESC
    LIMIT ?
  `).all(usuarioId, hoje, deslocarDataISO(hoje, -DIAS_AGENDAMENTOS), MAX_HISTORICO)
    .filter((ag) => !agendamentos.erroHorarioAgendamento(ag.horaInicio, ag.horaFim));
  if (!historico.length) return { historico: 0, sugestoes: [] };

  const { grupos, historicoDia } = agrupar(historico, agendamentos.diaDaSemana(hoje));
  const base = historicoDia.length ? historicoDia : historico;
  const [ultimo, ...padroes] = grupos;
  // Groups already follow recency, which breaks ties in the weekday-weighted ranking.
  padroes.sort((a, b) => (b.ocorrencias + b.noDia) - (a.ocorrencias + a.noDia));
  const candidatos = [ultimo, ...padroes].filter(({ recente }) => recente.horaFim > hora);
  const sugestoes = [];
  if (candidatos.length) {
    const cfg = configuracoes.obter();
    const salas = [...new Set(candidatos.map(({ recente }) => recente.sala))];
    const ativos = ativosPorSala(salas, hoje, cfg.agendamentosSemanais);
    const erroLimite = agendamentos.erroLimiteAtivos(usuarioId);
    for (const grupo of candidatos) {
      const origem = grupo === ultimo ? "repetir_ultimo" : grupo.noDia ? "padrao_dia_semana" : "padrao_frequente";
      const sugestao = avaliar(grupo, origem, usuarioId, hoje, ativos.get(grupo.recente.sala) || [], cfg, erroLimite);
      if (sugestao) sugestoes.push(sugestao);
      if (sugestoes.length === MAX_SUGESTOES) break;
    }
  }
  return {
    historico: historico.length,
    salaFrequente: maisFrequente(base, "sala"),
    duracaoTipicaMin: medianaDuracao(base),
    horaInicioFrequente: maisFrequente(base, "horaInicio"),
    sugestoes,
  };
}

module.exports = { recomendar };
