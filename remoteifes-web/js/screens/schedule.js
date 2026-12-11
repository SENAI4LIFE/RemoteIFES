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

const NOMES_DIAS_AGENDA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
let agendaOpcoes = { semanais: false, desligamentoDiario: null };

function textoDiasAgenda(dias) {
  const ordem = [1, 2, 3, 4, 5, 6, 0];
  return ordem.filter((d) => dias.includes(d)).map((d) => NOMES_DIAS_AGENDA[d]).join(", ");
}

// Each list read gets a sequence number, and a confirmed removal is tagged with the current read's
// number: a response issued before the removal still carries the deleted schedule and must not
// repaint it as if it still existed.
let agendaLeituraAtual = 0;
let agendaLeiturasPendentes = 0;
const agendaRemovidos = new Map();

const Schedule = {
  async aoAbrir() {
    agendaDataInput.value = Tempo.dataAtualBrasiliaISO().split("-").reverse().join("/");
    await this.carregarSalas();
    await this.carregarOpcoes();
    await this.atualizarLimitesTemperatura();
    await this.carregarAgendamentos();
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
    if (!agendaSalaSelect.value) return;
    const status = await Api.statusSala(agendaSalaSelect.value);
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
      const dataFormatada = dias.length
        ? `toda ${escapeHtml(textoDiasAgenda(dias))}${agendaOpcoes.semanais ? "" : " (semanais desativados)"}`
        : escapeHtml(String(a.data).split("-").reverse().join("/"));

      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtml(RoomsData.rotulo(a.sala))} · ${dataFormatada} · ${escapeHtml(a.horaInicio)}–${escapeHtml(a.horaFim)}</div>
          <div class="room-sub">${escapeHtml(String(a.temperatura))}°C · ${detalheModo} · por ${escapeHtml(a.usuarioNome)}${souDono ? " (você)" : ""}</div>
        </div>
        <div class="agenda-actions">
          ${podeGerenciar ? `<button type="button" class="link-btn agenda-toggle">${a.ativo ? "desativar" : "ativar"}</button>` : ""}
          ${podeGerenciar ? `<button type="button" class="link-btn agenda-remover">remover</button>` : `<span class="hint">somente leitura</span>`}
        </div>
      `;
      if (podeGerenciar) {
        li.querySelector(".agenda-toggle").addEventListener("click", async () => {
          await Api.alternarAgendamento(a.id, !a.ativo);
          await this.carregarAgendamentos();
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

document.getElementById("criarAgendaBtn").addEventListener("click", async () => {
  const modo = document.querySelector('input[name="agendaModo"]:checked').value;
  const data = Tempo.dataAtualBrasiliaISO();

  const dados = {
    sala: agendaSalaSelect.value,
    data,
    horaInicio: document.getElementById("agendaHoraInicio").value,
    horaFim: document.getElementById("agendaHoraFim").value,
    temperatura: Number(document.getElementById("agendaTemperatura").value),
    modo,
    ligarInicio: modo === "ligar_intervalo" ? document.getElementById("agendaLigarInicio").value : undefined,
    ligarFim: modo === "ligar_intervalo" ? document.getElementById("agendaLigarFim").value : undefined,
  };
  const dias = Array.from(document.querySelectorAll('input[name="agendaDia"]:checked')).map((caixa) => Number(caixa.value));
  if (agendaOpcoes.semanais && dias.length) dados.diasSemana = dias;

  const resp = await Api.criarAgendamento(dados);
  if (!resp.ok) {
    Toast.erro(resp.erro || "não foi possível criar o agendamento");
    return;
  }

  await Schedule.carregarAgendamentos();
});
