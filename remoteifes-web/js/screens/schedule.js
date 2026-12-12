const MODO_NOME = {
  reserva: "apenas reserva",
  ligar_completo: "liga no período todo",
  ligar_intervalo: "liga em intervalo",
};

const agendaSalaSelect = document.getElementById("agendaSala");
const agendaIntervaloRow = document.getElementById("agendaIntervaloRow");

const agendaDataInput = document.getElementById("agendaData");
const agendaSemanalRow = document.getElementById("agendaSemanalRow");
const agendaCorteHint = document.getElementById("agendaCorteHint");
const agendaSugestoes = document.getElementById("agendaSugestoes");
const agendaSugestoesList = document.getElementById("agendaSugestoesList");

const NOMES_DIAS_AGENDA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const ORDEM_DIAS_AGENDA = [1, 2, 3, 4, 5, 6, 0];
const DIAS_SUGESTAO = ["aos domingos", "às segundas", "às terças", "às quartas", "às quintas", "às sextas", "aos sábados"];
const FORMATADOR_DIAS_SUGESTAO = new Intl.ListFormat("pt-BR");
let agendaOpcoes = { semanais: false, desligamentoDiario: null };
let agendaLeituraSugestoes = 0;

function textoDiasAgenda(dias) {
  return ORDEM_DIAS_AGENDA.filter((d) => dias.includes(d)).map((d) => NOMES_DIAS_AGENDA[d]).join(", ");
}

function atualizarLimitesDataAgenda(hoje = Tempo.dataAtualBrasiliaISO()) {
  agendaDataInput.min = hoje;
  agendaDataInput.max = `${hoje.slice(0, 4)}-12-31`;
}

// Each list read gets a sequence number, and a confirmed removal is tagged with the current read's
// number: a response issued before the removal still carries the deleted schedule and must not
// repaint it as if it still existed.
let agendaLeituraAtual = 0;
let agendaLeiturasPendentes = 0;
const agendaRemovidos = new Map();

const Schedule = {
  // On logout the next account must not see or submit what the previous one left in the form, and
  // replies still in flight are discarded by bumping the read counters.
  limpar() {
    agendaLeituraSugestoes++;
    agendaLeituraAtual++;
    agendaSugestoes.classList.add("hidden");
    agendaSugestoesList.replaceChildren();
    document.getElementById("agendaList").replaceChildren();
    agendaSalaSelect.replaceChildren();
    agendaSalaSelect.removeAttribute("data-carregado");
    agendaDataInput.value = "";
    ["agendaHoraInicio", "agendaHoraFim", "agendaTemperatura", "agendaLigarInicio", "agendaLigarFim"].forEach((id) => {
      const campo = document.getElementById(id);
      campo.value = campo.defaultValue;
    });
    document.querySelectorAll('input[name="agendaModo"], input[name="agendaDia"]').forEach((caixa) => {
      caixa.checked = caixa.defaultChecked;
    });
    const modo = document.querySelector('input[name="agendaModo"]:checked');
    agendaIntervaloRow.classList.toggle("hidden", modo?.value !== "ligar_intervalo");
  },

  async aoAbrir() {
    agendaLeituraSugestoes++;
    agendaSugestoes.classList.add("hidden");
    agendaSugestoesList.replaceChildren();
    const hoje = Tempo.dataAtualBrasiliaISO();
    atualizarLimitesDataAgenda(hoje);
    agendaDataInput.value = hoje;
    await this.carregarSalas();
    await this.carregarOpcoes();
    await this.atualizarLimitesTemperatura();
    await Promise.all([this.carregarAgendamentos(), this.carregarSugestoes()]);
  },

  async carregarSalas() {
    if (agendaSalaSelect.dataset.carregado === "1") return;

    const salas = await Api.listarSalas();
    agendaSalaSelect.innerHTML = salas
      .map((s) => `<option value="${escapeHtml(s.sala)}">${escapeHtml(RoomsData.rotulo(s.sala))}: ${escapeHtml(s.nome)}</option>`)
      .join("");
    agendaSalaSelect.dataset.carregado = "1";
  },

  async carregarOpcoes() {
    const resp = await Api.opcoesAgendamento();
    if (resp && resp.ok) agendaOpcoes = { semanais: resp.semanais === true, desligamentoDiario: resp.desligamentoDiario || null };
    agendaSemanalRow.classList.toggle("hidden", !agendaOpcoes.semanais);
    if (!agendaOpcoes.semanais) document.querySelectorAll('input[name="agendaDia"]').forEach((caixa) => { caixa.checked = false; });
    this.atualizarAvisoCorte();
  },

  atualizarAvisoCorte() {
    const dd = agendaOpcoes.desligamentoDiario;
    const vale = dd && dd.ativo && (dd.escopo === "todas" || (dd.salas || []).includes(agendaSalaSelect.value));
    agendaCorteHint.classList.toggle("hidden", !vale);
    agendaCorteHint.textContent = vale
      ? `O desligamento diário das ${dd.hora} tem prioridade: os ar-condicionados desta sala são desligados nesse horário, mesmo com agendamento.`
      : "";
  },

  async atualizarLimitesTemperatura() {
    const sala = agendaSalaSelect.value;
    if (!sala) return;
    const status = await Api.statusSala(sala);
    if (sala !== agendaSalaSelect.value) return;
    const minima = Number(status.temperaturaMinima);
    const maxima = Number(status.temperaturaMaxima);
    if (!Number.isFinite(minima) || !Number.isFinite(maxima)) return;
    const input = document.getElementById("agendaTemperatura");
    input.min = String(minima);
    input.max = String(maxima);
    const atual = Number(input.value);
    if (!Number.isFinite(atual) || atual < minima || atual > maxima) input.value = String(minima);
    document.getElementById("agendaTemperaturaLimites").textContent = `Limite efetivo desta sala: ${minima} °C a ${maxima} °C.`;
  },

  async carregarSugestoes() {
    const leitura = ++agendaLeituraSugestoes;
    const usuario = state.usuario;
    const data = agendaDataInput.value;
    agendaSugestoes.classList.add("hidden");
    agendaSugestoesList.replaceChildren();
    if (!agendaDataInput.checkValidity()) return;
    const resp = await Api.recomendacoesAgendamento(data);
    if (leitura !== agendaLeituraSugestoes || usuario !== state.usuario || data !== agendaDataInput.value) return;
    const sugestoes = resp?.ok && Array.isArray(resp.sugestoes) ? resp.sugestoes : [];
    const dia = new Date(`${data}T12:00:00Z`).getUTCDay();
    const motivos = {
      repetir_ultimo: "Repetir o último agendamento",
      padrao_dia_semana: `Você costuma reservar ${DIAS_SUGESTAO[dia]}`,
      padrao_frequente: "Horário frequente no seu histórico",
    };
    // A slot seen only once is history, not a habit.
    const motivoDe = ({ origem, ocorrencias }) => (origem === "padrao_frequente" && ocorrencias < 2 ? "Horário do seu histórico" : motivos[origem]);
    for (const sugestao of sugestoes) {
      const { sala, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, diasSemana = [] } = sugestao;
      const semanal = sugestao.origem === "semanal";
      const dados = { sala, data, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim };
      let titulo = RoomsData.rotulo(sala);
      let motivo = motivoDe(sugestao);
      if (semanal) {
        dados.data = sugestao.data;
        dados.diasSemana = diasSemana;
        titulo += ` · toda ${textoDiasAgenda(diasSemana)}`;
        const dias = ORDEM_DIAS_AGENDA.filter((d) => diasSemana.includes(d)).map((d) => DIAS_SUGESTAO[d]);
        motivo = `Você costuma reservar ${FORMATADOR_DIAS_SUGESTAO.format(dias)} toda semana`;
      }
      const detalheModo = modo === "ligar_intervalo"
        ? `${MODO_NOME[modo]} (${ligarInicio}–${ligarFim})`
        : MODO_NOME[modo];
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtml(titulo)} · ${escapeHtml(horaInicio)}–${escapeHtml(horaFim)}</div>
          <div class="room-sub">${escapeHtml(String(temperatura))}°C · ${escapeHtml(detalheModo)}</div>
          <div class="room-sub">${escapeHtml(motivo)}</div>
          ${sugestao.avisos.map((aviso) => `<div class="room-sub">${escapeHtml(aviso)}</div>`).join("")}
        </div>
        <div class="agenda-actions">
          <button type="button" class="link-btn agenda-usar">Usar</button>
          ${sugestao.podeCriar ? '<button type="button" class="link-btn agenda-agendar">Agendar</button>' : ""}
        </div>
      `;
      // A weekly suggestion still has future occurrences once today's window has elapsed.
      const expirada = async () => {
        if (agendaDataInput.value !== dados.data) return true;
        const agora = new Date();
        const hoje = Tempo.dataAtualBrasiliaISO(agora);
        if (dados.data > hoje || (dados.data === hoje && (semanal || horaFim > Tempo.horaAtualBrasilia(agora)))) return false;
        if (dados.data < hoje) {
          atualizarLimitesDataAgenda(hoje);
          agendaDataInput.value = hoje;
        }
        Toast.aviso("Esta sugestão não vale mais; as sugestões foram atualizadas.");
        await this.carregarSugestoes();
        return true;
      };
      li.querySelector(".agenda-usar").addEventListener("click", async () => {
        if (!(await expirada())) await this.usarSugestao(dados);
      });
      const agendar = li.querySelector(".agenda-agendar");
      agendar?.addEventListener("click", async () => {
        if (await expirada()) return;
        agendar.disabled = true;
        try {
          if (await this.criarAgendamento(dados) && agendaSalaSelect.value !== sala) {
            agendaSalaSelect.value = sala;
            agendaSalaSelect.dispatchEvent(new Event("change"));
          }
        } finally {
          agendar.disabled = false;
        }
      });
      agendaSugestoesList.appendChild(li);
    }
    agendaSugestoes.classList.toggle("hidden", !sugestoes.length);
  },

  async usarSugestao({ sala, data, horaInicio, horaFim, temperatura, modo, ligarInicio, ligarFim, diasSemana = [] }) {
    if (diasSemana.length && !agendaOpcoes.semanais) await this.carregarOpcoes();
    // Weekly schedules were turned off after the suggestion loaded: filling the form would book a one-off.
    if (diasSemana.length && !agendaOpcoes.semanais) {
      Toast.aviso("Os agendamentos semanais foram desativados; as sugestões foram atualizadas.");
      await this.carregarSugestoes();
      return;
    }
    if (agendaDataInput.value !== data) return;
    agendaSalaSelect.value = sala;
    if (!agendaSalaSelect.value) {
      agendaSalaSelect.removeAttribute("data-carregado");
      await this.carregarSalas();
      agendaSalaSelect.value = sala;
    }
    if (agendaDataInput.value !== data) return;
    document.getElementById("agendaHoraInicio").value = horaInicio;
    document.getElementById("agendaHoraFim").value = horaFim;
    document.getElementById("agendaTemperatura").value = temperatura;
    document.querySelectorAll('input[name="agendaModo"]').forEach((radio) => { radio.checked = radio.value === modo; });
    agendaIntervaloRow.classList.toggle("hidden", modo !== "ligar_intervalo");
    document.getElementById("agendaLigarInicio").value = ligarInicio || "";
    document.getElementById("agendaLigarFim").value = ligarFim || "";
    agendaSemanalRow.classList.toggle("hidden", !agendaOpcoes.semanais);
    document.querySelectorAll('input[name="agendaDia"]').forEach((caixa) => {
      caixa.checked = agendaOpcoes.semanais && diasSemana.includes(Number(caixa.value));
    });
    agendaSalaSelect.dispatchEvent(new Event("change"));
  },

  async criarAgendamento(dados) {
    const resp = await Api.criarAgendamento(dados);
    if (!resp.ok) {
      Toast.erro(resp.erro || "não foi possível criar o agendamento");
      return false;
    }
    await Promise.all([this.carregarAgendamentos(), this.carregarSugestoes()]);
    return true;
  },

  async carregarAgendamentos() {
    const sala = agendaSalaSelect.value;
    if (!sala) return;

    const list = document.getElementById("agendaList");
    const empty = document.getElementById("agendaEmpty");
    list.innerHTML = "";

    const leitura = (agendaLeituraAtual += 1);
    agendaLeiturasPendentes += 1;
    let agendamentos;
    try {
      agendamentos = await Api.listarAgendamentos(sala);
    } finally {
      agendaLeiturasPendentes -= 1;
    }
    if (leitura !== agendaLeituraAtual) return;
    for (const [id, marca] of agendaRemovidos) if (leitura > marca) agendaRemovidos.delete(id);
    const visiveis = agendamentos.filter((a) => !agendaRemovidos.has(a.id));

    if (visiveis.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    visiveis.forEach((a) => {
      const souDono = a.usuarioLogin === state.usuario;
      const podeGerenciar = souDono || state.isAdmin;
      const detalheModo = a.modo === "ligar_intervalo"
        ? `${MODO_NOME[a.modo]} (${escapeHtml(a.ligarInicio)}–${escapeHtml(a.ligarFim)})`
        : MODO_NOME[a.modo] || MODO_NOME.ligar_completo;
      const dias = Array.isArray(a.diasSemana) ? a.diasSemana : [];
      const dataFormatada = escapeHtml(String(a.data).split("-").reverse().join("/"));
      const quando = dias.length
        ? `toda ${escapeHtml(textoDiasAgenda(dias))}${agendaOpcoes.semanais ? "" : " (semanais desativados)"}`
        : dataFormatada;
      const inicioSemanal = dias.length ? ` · início em ${dataFormatada}` : "";

      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtml(RoomsData.rotulo(a.sala))} · ${quando} · ${escapeHtml(a.horaInicio)}–${escapeHtml(a.horaFim)}${inicioSemanal}</div>
          <div class="room-sub">${escapeHtml(String(a.temperatura))}°C · ${detalheModo} · por ${escapeHtml(a.usuarioNome)}${souDono ? " (você)" : ""}</div>
        </div>
        <div class="agenda-actions">
          ${podeGerenciar ? `<button type="button" class="link-btn agenda-toggle">${a.ativo ? "desativar" : "ativar"}</button>` : ""}
          ${podeGerenciar ? `<button type="button" class="link-btn agenda-remover">remover</button>` : `<span class="hint">somente leitura</span>`}
        </div>
      `;
      if (podeGerenciar) {
        li.querySelector(".agenda-toggle").addEventListener("click", async () => {
          const resp = await Api.alternarAgendamento(a.id, !a.ativo);
          if (!resp || resp.ok !== true) Toast.erro((resp && resp.erro) || "não foi possível alterar o agendamento");
          await Promise.all([this.carregarAgendamentos(), this.carregarSugestoes()]);
        });
        li.querySelector(".agenda-remover").addEventListener("click", async () => {
          const resp = await Api.removerAgendamento(a.id);
          if (!resp || resp.ok !== true) {
            Toast.erro((resp && resp.erro) || "não foi possível remover o agendamento");
            return;
          }
          // The row is removed immediately: waiting for a full re-read kept a schedule the server
          // had already deleted on screen, and could even bring it back.
          agendaRemovidos.set(a.id, agendaLeituraAtual);
          li.remove();
          if (!list.children.length && !agendaLeiturasPendentes) empty.classList.remove("hidden");
          await this.carregarSugestoes();
        });
      }
      list.appendChild(li);
    });
  },
};

agendaSalaSelect.addEventListener("change", async () => {
  if (typeof Router !== "undefined") Router.sync();
  Schedule.atualizarAvisoCorte();
  await Schedule.atualizarLimitesTemperatura();
  await Schedule.carregarAgendamentos();
});

document.querySelectorAll('input[name="agendaModo"]').forEach((radio) => {
  radio.addEventListener("change", () => {
    agendaIntervaloRow.classList.toggle("hidden", radio.value !== "ligar_intervalo" || !radio.checked);
  });
});

// The Agenda can stay open across midnight (and across New Year's Eve): renew the bounds before the
// picker opens, and move a selection that became past to today.
function renovarLimitesAoAbrirCalendario() {
  atualizarLimitesDataAgenda();
  if (agendaDataInput.value && agendaDataInput.value < agendaDataInput.min) {
    agendaDataInput.value = agendaDataInput.min;
    Schedule.carregarSugestoes();
  }
}
agendaDataInput.addEventListener("focus", renovarLimitesAoAbrirCalendario);
agendaDataInput.addEventListener("pointerdown", renovarLimitesAoAbrirCalendario);

agendaDataInput.addEventListener("change", () => {
  atualizarLimitesDataAgenda();
  Schedule.carregarSugestoes();
});

document.getElementById("criarAgendaBtn").addEventListener("click", async () => {
  atualizarLimitesDataAgenda();
  if (!agendaDataInput.reportValidity()) return;
  const modo = document.querySelector('input[name="agendaModo"]:checked').value;

  const dados = {
    sala: agendaSalaSelect.value,
    data: agendaDataInput.value,
    horaInicio: document.getElementById("agendaHoraInicio").value,
    horaFim: document.getElementById("agendaHoraFim").value,
    temperatura: Number(document.getElementById("agendaTemperatura").value),
    modo,
    ligarInicio: modo === "ligar_intervalo" ? document.getElementById("agendaLigarInicio").value : undefined,
    ligarFim: modo === "ligar_intervalo" ? document.getElementById("agendaLigarFim").value : undefined,
  };
  const dias = Array.from(document.querySelectorAll('input[name="agendaDia"]:checked')).map((caixa) => Number(caixa.value));
  if (agendaOpcoes.semanais && dias.length) dados.diasSemana = dias;

  await Schedule.criarAgendamento(dados);
});
