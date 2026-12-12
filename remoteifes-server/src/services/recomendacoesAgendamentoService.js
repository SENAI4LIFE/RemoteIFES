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

function ativosPorSala(salas, filtroData, data) {
  // Keep the capped set of rooms on the outer side of the join.
  const ativos = db.prepare(`
    SELECT a.sala, a.usuarioId, a.data, a.horaInicio, a.horaFim, a.diasSemanais
    FROM json_each(?) s
    CROSS JOIN agendamentos a
    WHERE a.sala = s.value AND a.ativo = 1 AND ${filtroData}
    ORDER BY a.id
  `).all(JSON.stringify(salas), ...data);
  const porSala = new Map();
  for (const ag of ativos) {
    if (!porSala.has(ag.sala)) porSala.set(ag.sala, []);
    porSala.get(ag.sala).push(ag);
  }
  return porSala;
}

function selecionarSemanal(historico, usuarioId, data) {
  const grupos = new Map();
  for (const [ordem, ag] of historico.entries()) {
    if (diasDoAgendamento(ag).length) continue;
    const dia = agendamentos.diaDaSemana(ag.data);
    if (!Number.isInteger(dia)) continue;
    const chave = JSON.stringify([ag.sala, ag.horaInicio, ag.horaFim]);
    if (!grupos.has(chave)) grupos.set(chave, new Map());
    const dias = grupos.get(chave);
    if (!dias.has(dia)) dias.set(dia, { recente: ag, ordem, semanas: new Set() });
    // The Monday's date identifies an ISO week even across calendar years.
    dias.get(dia).semanas.add(deslocarDataISO(ag.data, -((dia + 6) % 7)));
  }

  const padroes = [...grupos.values()]
    .map((dias) => [...dias].filter(([, padrao]) => padrao.semanas.size >= 3))
    .filter((dias) => dias.length);
  if (!padroes.length) return null;
  const recentes = padroes.map((dias) => dias[0][1].recente);
  const salas = [...new Set(recentes.map(({ sala }) => sala))];
  // Only bookings overlapping some pattern's hours can conflict with it or already cover it, so a busy
  // room's whole future calendar is never loaded.
  const inicio = recentes.reduce((menor, { horaInicio }) => (horaInicio < menor ? horaInicio : menor), "24:00");
  const fim = recentes.reduce((maior, { horaFim }) => (horaFim > maior ? horaFim : maior), "00:00");
  const ativos = ativosPorSala(salas,
    "(a.data >= ? OR (a.diasSemanais IS NOT NULL AND a.diasSemanais != '')) AND a.horaInicio < ? AND a.horaFim > ?",
    [data, fim, inicio]);
  const diaInicio = agendamentos.diaDaSemana(data);
  let melhor = null;
  for (const padrao of padroes) {
    const { sala, horaInicio, horaFim } = padrao[0][1].recente;
    const agendados = ativos.get(sala) || [];
    const proprios = agendados.filter((ag) => ag.usuarioId === usuarioId && ag.horaInicio <= horaInicio && ag.horaFim >= horaFim);
    const dias = padrao.filter(([dia]) => {
      const primeiraOcorrencia = deslocarDataISO(data, (dia - diaInicio + 7) % 7);
      return !proprios.some((ag) => ag.data <= primeiraOcorrencia && diasDoAgendamento(ag).includes(dia));
    });
    if (!dias.length) continue;
    const ocorrencias = new Set(dias.flatMap(([, { semanas }]) => [...semanas])).size;
    const { recente, ordem } = dias.reduce((maisRecente, [, dia]) => dia.ordem < maisRecente.ordem ? dia : maisRecente, dias[0][1]);
    if (!melhor || ocorrencias > melhor.ocorrencias || (ocorrencias === melhor.ocorrencias && ordem < melhor.ordem)) {
      const diasSemana = dias.map(([dia]) => dia).sort((a, b) => a - b);
      melhor = { recente, ordem, ocorrencias, diasSemana, agendados };
    }
  }
  return melhor;
}

function avaliar(grupo, origem, usuarioId, data, ativos, cfg, erroLimite) {
  const { sala, horaInicio, horaFim } = grupo.recente;
  const { diasSemana } = grupo;
  const proposta = { data, horaInicio, horaFim, diasSemanais: diasSemana?.join(",") };
  const conflitos = ativos.filter((ag) => agendamentos.agendamentosConflitam(proposta, ag, cfg.agendamentosSemanais));
  const temAvulso = (ag) => ativos.some((a) => a.data === data && !a.diasSemanais
    && agendamentos.agendamentosConflitam(ag, a, true));
  if (!diasSemana && conflitos.some((ag) => ag.usuarioId === usuarioId && ag.horaInicio <= horaInicio && ag.horaFim >= horaFim
    && agendamentoOcorreHoje(ag, data, cfg, temAvulso))) return null;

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
  const horarioConflito = conflito && (diasSemana
    ? agendamentos.descreverHorarioAgendado(conflito, diasSemana)
    : `(${conflito.horaInicio}–${conflito.horaFim})`);
  const erroConflito = conflito && `Horário em conflito com outro agendamento ${horarioConflito}.`;
  const avisos = [erroLimite, erroIntervalo, erroCorte, erroConflito].filter(Boolean);
  const podeCriar = avisos.length === 0;
  if (temperatura !== original) avisos.push(`Temperatura ajustada para ${temperatura} °C conforme o limite atual da sala.`);

  return {
    sala, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, origem, ocorrencias: grupo.ocorrencias, avisos, podeCriar,
    ...(diasSemana ? { data, diasSemana } : {}),
  };
}

function recomendar(usuarioId, agora = new Date(), data) {
  const hoje = dataAtualBrasiliaISO(agora);
  data ??= hoje;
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

  const { grupos, historicoDia } = agrupar(historico, agendamentos.diaDaSemana(data));
  const base = historicoDia.length ? historicoDia : historico;
  const [ultimo, ...padroes] = grupos;
  // Groups already follow recency, which breaks ties in the weekday-weighted ranking.
  padroes.sort((a, b) => (b.ocorrencias + b.noDia) - (a.ocorrencias + a.noDia));
  const candidatos = [ultimo, ...padroes].filter(({ recente }) => data !== hoje || recente.horaFim > hora);
  const cfg = configuracoes.obter();
  const semanal = cfg.agendamentosSemanais === true ? selecionarSemanal(historico, usuarioId, data) : null;
  const sugestoes = [];
  if (candidatos.length || semanal) {
    const filtroData = cfg.agendamentosSemanais
      ? "a.data <= ? AND (a.data = ? OR (a.diasSemanais IS NOT NULL AND a.diasSemanais != ''))"
      : "a.data = ?";
    const salas = [...new Set(candidatos.map(({ recente }) => recente.sala))];
    const ativos = salas.length ? ativosPorSala(salas, filtroData, cfg.agendamentosSemanais ? [data, data] : [data]) : new Map();
    const erroLimite = agendamentos.erroLimiteAtivos(usuarioId);
    const limiteAvulsas = semanal ? MAX_SUGESTOES - 1 : MAX_SUGESTOES;
    for (const grupo of candidatos) {
      const origem = grupo === ultimo ? "repetir_ultimo" : grupo.noDia ? "padrao_dia_semana" : "padrao_frequente";
      const sugestao = avaliar(grupo, origem, usuarioId, data, ativos.get(grupo.recente.sala) || [], cfg, erroLimite);
      if (sugestao) sugestoes.push(sugestao);
      if (sugestoes.length === limiteAvulsas) break;
    }
    if (semanal) {
      const posicao = sugestoes[0]?.origem === "repetir_ultimo" ? 1 : 0;
      sugestoes.splice(posicao, 0, avaliar(semanal, "semanal", usuarioId, data, semanal.agendados, cfg, erroLimite));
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
