function escapeHtmlAdmin(texto) {
  return escapeHtml(texto);
}

const ROTULOS_ORIGEM_COMANDO = { desligamento_diario: "desligamento diário" };

function rotuloOrigemComando(origem) {
  return ROTULOS_ORIGEM_COMANDO[origem] || origem;
}

function dataIsoParaBr(dataISO) {
  const [ano, mes, dia] = String(dataISO || "").split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : "—";
}

function textoSituacaoDesligamento(situacao) {
  if (!situacao || !situacao.configuracao) return "";
  if (!situacao.configuracao.ativo) return "Desligamento diário desativado.";
  const partes = [];
  if (situacao.proxima) partes.push(`Próximo desligamento: ${dataIsoParaBr(situacao.proxima.data)} às ${situacao.proxima.hora}.`);
  const ultima = situacao.ultima;
  if (ultima) {
    const c = ultima.contagens || {};
    partes.push(
      `Última execução (${dataIsoParaBr(ultima.data)} às ${ultima.hora}): ${c.desligado || 0} desligada(s), ` +
      `${c.ja_desligado || 0} já desligada(s), ${c.intencao_mais_nova || 0} mantida(s) por comando posterior, ` +
      `${c.agendamento_ativo || 0} mantida(s) por agendamento.`
    );
  }
  return partes.join(" ");
}

const Admin = {
  _auditPage: 1,
  _auditPages: 1,
  _connectPage: 1,
  _connectPages: 1,
  _detectadosSeq: 0,
  _macsPararWs: null,

  async aoAbrir() {
    document.getElementById("novoUsuarioAdminLabel").classList.toggle("hidden", !state.isSuperAdmin);
    const ativa = document.querySelector(".admin-subtab-btn.active:not(.hidden)");
    const sub = ativa ? ativa.dataset.sub : "usuarios";
    const aba = document.querySelector(`#adminSub-${sub} .admin-inner-tab-btn.active`);
    await abrirAdminSub(sub, aba ? aba.dataset.aba : undefined);
  },

  aoFechar() {
    encerrarAdminAtivo(null);
  },

  async carregarUsuarios() {
    const list = document.getElementById("usuariosList");
    list.innerHTML = "";
    const usuarios = await Api.listarUsuarios();

    usuarios.forEach((u) => {
      const souSuperAdmin = state.isSuperAdmin;
      const podeRebaixar = u.isAdmin && !u.isSuperAdmin && souSuperAdmin;
      const podePromover = !u.isAdmin && souSuperAdmin;
      const podeEditar = !u.isSuperAdmin && (!u.isAdmin || souSuperAdmin);
      const podeVerOuTrocarSenha = souSuperAdmin || !u.isAdmin;
      const podeGerenciarAtivoAdmin = u.isAdmin && !u.isSuperAdmin && souSuperAdmin;

      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtmlAdmin(u.nome)} ${u.isSuperAdmin ? "· superadmin" : u.isAdmin ? "· admin" : ""}</div>
          <div class="room-sub">
            @${escapeHtmlAdmin(u.usuario)}
            ${!u.ativo ? "· desativado" : ""}
            ${!u.isAdmin ? `· controlar: ${u.podeControlar ? "sim" : "não"}` : ""}
          </div>
        </div>
        <div class="agenda-actions">
          ${podeVerOuTrocarSenha ? `<button type="button" class="link-btn trocar-senha">trocar senha</button>` : ""}
          ${podeEditar ? `<button type="button" class="link-btn trocar-nome">trocar nome</button>` : ""}
          ${podeEditar ? `<button type="button" class="link-btn trocar-login">trocar login</button>` : ""}
          ${podePromover ? `<button type="button" class="link-btn conceder-admin">conceder admin</button>` : ""}
          ${podeRebaixar ? `<button type="button" class="link-btn danger revogar-admin">revogar admin</button>` : ""}
          ${podeGerenciarAtivoAdmin ? `<button type="button" class="link-btn toggle-ativo-admin">${u.ativo ? "desativar" : "reativar"}</button>` : ""}
          ${!u.isAdmin ? `
            <button type="button" class="link-btn toggle-controlar">${u.podeControlar ? "revogar controle" : "conceder controle"}</button>
            <button type="button" class="link-btn toggle-ativo">${u.ativo ? "desativar" : "reativar"}</button>
            <button type="button" class="link-btn danger remover-usuario">remover</button>
          ` : ""}
        </div>
      `;

      if (podeVerOuTrocarSenha) {
        li.querySelector(".trocar-senha").addEventListener("click", () => {
          Dialog.senha({
            titulo: "Trocar senha",
            alvoNome: u.nome,
            aoConfirmar: async (novaSenha) => {
              const resp = await Api.trocarSenhaUsuario(u.id, novaSenha);
              if (!resp || !resp.ok) {
                return { ok: false, erro: (resp && resp.erro) || "não foi possível trocar a senha" };
              }
              return { ok: true };
            },
          }).then((r) => {
            if (r) Toast.aviso(`Senha de ${u.nome} atualizada. As sessões abertas desse usuário foram encerradas.`);
          });
        });
      }

      if (podeEditar) {
        li.querySelector(".trocar-nome").addEventListener("click", () => {
          Dialog.texto({
            titulo: "Trocar nome de exibição",
            descricao: `Novo nome para o usuário @${u.usuario}.`,
            label: "Nome",
            valorInicial: u.nome,
            minLength: 1,
            maxLength: 120,
            aoConfirmar: async (valor) => {
              const resp = await Api.trocarNomeUsuario(u.id, valor.trim());
              if (!resp || !resp.ok) {
                return { ok: false, erro: (resp && resp.erro) || "não foi possível trocar o nome" };
              }
              return { ok: true };
            },
          }).then((valor) => {
            if (valor !== null) this.carregarUsuarios();
          });
        });

        li.querySelector(".trocar-login").addEventListener("click", () => {
          Dialog.texto({
            titulo: "Trocar login",
            descricao: `Novo login de acesso para ${u.nome}.`,
            label: "Login",
            valorInicial: u.usuario,
            minLength: 1,
            maxLength: 60,
            aoConfirmar: async (valor) => {
              const resp = await Api.trocarLoginUsuario(u.id, valor.trim());
              if (!resp || !resp.ok) {
                return { ok: false, erro: (resp && resp.erro) || "não foi possível trocar o login" };
              }
              return { ok: true };
            },
          }).then((valor) => {
            if (valor !== null) this.carregarUsuarios();
          });
        });
      }

      if (podePromover) {
        li.querySelector(".conceder-admin").addEventListener("click", async () => {
          const ok = await Dialog.confirmar({
            titulo: "Conceder administrador",
            mensagem: `Conceder permissão de administrador para ${u.nome}?`,
            confirmarTexto: "Conceder",
          });
          if (!ok) return;
          const resp = await Api.atualizarUsuario(u.id, { isAdmin: true });
          if (!resp.ok) Toast.erro(resp.erro || "não foi possível conceder admin");
          await this.carregarUsuarios();
        });
      }

      if (podeRebaixar) {
        li.querySelector(".revogar-admin").addEventListener("click", async () => {
          const ok = await Dialog.confirmar({
            titulo: "Revogar administrador",
            mensagem: `Remover a permissão de administrador de ${u.nome}?`,
            confirmarTexto: "Revogar",
            perigo: true,
          });
          if (!ok) return;
          const resp = await Api.atualizarUsuario(u.id, { isAdmin: false });
          if (!resp.ok) Toast.erro(resp.erro || "não foi possível revogar admin");
          await this.carregarUsuarios();
        });
      }

      if (podeGerenciarAtivoAdmin) {
        li.querySelector(".toggle-ativo-admin").addEventListener("click", async () => {
          const resp = await Api.atualizarUsuario(u.id, { ativo: !u.ativo });
          if (!resp.ok) Toast.erro(resp.erro || "não foi possível alterar o status do administrador");
          await this.carregarUsuarios();
        });
      }

      if (!u.isAdmin) {
        li.querySelector(".toggle-controlar").addEventListener("click", async () => {
          await Api.atualizarUsuario(u.id, { podeControlar: !u.podeControlar });
          await this.carregarUsuarios();
        });
        li.querySelector(".toggle-ativo").addEventListener("click", async () => {
          await Api.atualizarUsuario(u.id, { ativo: !u.ativo });
          await this.carregarUsuarios();
        });
        li.querySelector(".remover-usuario").addEventListener("click", async () => {
          const ok = await Dialog.confirmar({
            titulo: "Remover usuário",
            mensagem: `Remover o usuário ${u.nome}? Esta ação não pode ser desfeita.`,
            confirmarTexto: "Remover",
            perigo: true,
          });
          if (!ok) return;
          await Api.removerUsuario(u.id);
          await this.carregarUsuarios();
        });
      }

      list.appendChild(li);
    });
  },

  async carregarAtivos() {
    const list = document.getElementById("ativosList");
    const empty = document.getElementById("ativosEmpty");
    list.innerHTML = "";
    if (this._ativosIntervalId) clearInterval(this._ativosIntervalId);

    const usuarios = await Api.listarUsuariosAtivos();
    if (usuarios.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    usuarios.forEach((u) => {
      const li = document.createElement("li");
      const rotulo = { online: "online", inativo: "inativo", offline: "offline" }[u.status];
      li.innerHTML = `
        <div>
          <div class="room-name">
            ${escapeHtmlAdmin(u.nome)} ${u.isAdmin ? "· admin" : ""}
            ${u.sessaoLoginEm ? `<span class="session-timer" data-login="${escapeHtmlAdmin(u.sessaoLoginEm)}">00:00</span>` : ""}
          </div>
          <div class="room-sub">@${escapeHtmlAdmin(u.usuario)} · último acesso: ${Tempo.formatarDataHora(u.ultimoAcesso)}</div>
        </div>
        <span class="status-badge ${u.status === "online" ? "on" : u.status === "inativo" ? "inativo" : "off"}">${rotulo}</span>
      `;
      list.appendChild(li);
    });

    const atualizarTimers = () => {
      document.querySelectorAll("#ativosList .session-timer").forEach((el) => {
        const loginMs = Tempo.paraEpochMs(el.dataset.login);
        if (loginMs == null) return;
        el.textContent = Tempo.formatarDuracao((Date.now() - loginMs) / 1000);
      });
    };
    atualizarTimers();
    this._ativosIntervalId = setInterval(atualizarTimers, 1000);
  },

  async carregarSessoes(data) {
    const list = document.getElementById("sessoesList");
    list.innerHTML = "";
    const sessoes = await Api.listarHistoricoSessoes(data);
    sessoes.forEach((s) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">
            ${escapeHtmlAdmin(s.nome)} (@${escapeHtmlAdmin(s.usuario)})
            <span class="session-timer ${s.emAndamento ? "" : "encerrada"}">${Tempo.formatarDuracao(s.duracaoSegundos)}</span>
          </div>
          <div class="room-sub">
            login: ${Tempo.formatarDataHora(s.login)} ·
            logout: ${s.logout ? Tempo.formatarDataHora(s.logout) : "ainda conectado"}
          </div>
        </div>
      `;
      list.appendChild(li);
    });
  },

  async carregarLogs() {
    const salaSelect = document.getElementById("logsFiltroSala");
    const andarSelect = document.getElementById("logsFiltroAndar");

    if (salaSelect.dataset.carregado !== "1") {
      const salas = await Api.listarSalasAdmin();
      salaSelect.innerHTML =
        `<option value="">todas as salas</option>` +
        salas.map((s) => `<option value="${escapeHtmlAdmin(s.sala)}">${escapeHtmlAdmin(RoomsData.rotulo(s.sala))}: ${escapeHtmlAdmin(s.nome)}</option>`).join("");

      const andares = [...new Set(salas.map((s) => s.andar))].sort((a, b) => a - b);
      andarSelect.innerHTML =
        `<option value="">todos os andares</option>` +
        andares.map((a) => `<option value="${a}">${a}º andar</option>`).join("");

      salaSelect.dataset.carregado = "1";
    }

    const list = document.getElementById("logsList");
    list.innerHTML = "";
    const data = document.getElementById("logsFiltroData").value || undefined;
    const sala = salaSelect.value || undefined;
    const andar = andarSelect.value || undefined;
    const logs = await Api.listarLogs({ data, sala, andar });
    logs.forEach((l) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtmlAdmin(RoomsData.rotulo(l.sala))} · ${escapeHtmlAdmin(l.cmd)}${l.valor !== null ? ` (${escapeHtmlAdmin(l.valor)})` : ""}</div>
          <div class="room-sub">${escapeHtmlAdmin(l.usuario) || "sistema"} · ${escapeHtmlAdmin(rotuloOrigemComando(l.origem))} · ${Tempo.formatarDataHora(l.criadoEm)}</div>
        </div>
      `;
      list.appendChild(li);
    });
  },

  async carregarDispositivos(data) {
    const list = document.getElementById("dispositivosList");
    list.innerHTML = "";
    const eventos = await Api.listarDispositivos({ data });
    eventos.forEach((e) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtmlAdmin(RoomsData.rotulo(e.sala))}</div>
          <div class="room-sub">${e.status === "online" ? "ficou online" : "ficou offline"} · ${Tempo.formatarDataHora(e.criadoEm)}</div>
        </div>
        <span class="status-badge ${e.status === "online" ? "on" : "off"}">${e.status}</span>
      `;
      list.appendChild(li);
    });
  },

  async carregarAcessos(data) {
    const list = document.getElementById("acessosList");
    list.innerHTML = "";
    const acessos = await Api.listarAcessosEsp({ data });
    acessos.forEach((a) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div>
          <div class="room-name">${escapeHtmlAdmin(RoomsData.rotulo(a.sala))}</div>
          <div class="room-sub">${escapeHtmlAdmin(a.ip) || "IP desconhecido"} · ${Tempo.formatarDataHora(a.criadoEm)}</div>
        </div>
      `;
      list.appendChild(li);
    });
  },

  _relatosFiltro: "",

  atualizarBadgeRelatos(novos) {
    const badge = document.getElementById("adminRelatosSubBadge");
    if (!badge) return;
    if (novos > 0) {
      badge.textContent = novos > 99 ? "99+" : String(novos);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }
  },

  async carregarRelatos() {
    if (!state.isSuperAdmin) return;
    const filtros = document.getElementById("adminRelatosFiltros");
    const lista = document.getElementById("adminRelatosLista");
    const vazio = document.getElementById("adminRelatosVazio");
    if (!filtros || !lista || !vazio) return;

    const [contagem, relatos] = await Promise.all([
      Api.contarRelatos(),
      Api.listarRelatos(this._relatosFiltro || undefined),
    ]);

    const c = contagem && typeof contagem.novos === "number"
      ? contagem
      : { novos: 0, abertos: 0, emAnalise: 0, resolvidos: 0 };
    const chips = [
      { status: "", rotulo: "Todos", n: null },
      { status: "novo", rotulo: "Novos", n: c.novos },
      { status: "aberto", rotulo: "Abertos", n: c.abertos },
      { status: "em_analise", rotulo: "Em análise", n: c.emAnalise },
      { status: "resolvido", rotulo: "Resolvidos", n: c.resolvidos },
    ];
    filtros.innerHTML = chips
      .map((chip) =>
        `<button type="button" class="relato-chip${chip.status === this._relatosFiltro ? " is-active" : ""}" data-status="${chip.status}" aria-pressed="${chip.status === this._relatosFiltro}">${escapeHtmlAdmin(chip.rotulo)}${chip.n !== null ? ` <span class="relato-chip-n">${chip.n}</span>` : ""}</button>`
      )
      .join("");
    filtros.querySelectorAll(".relato-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._relatosFiltro = btn.dataset.status;
        this.carregarRelatos();
      });
    });

    this.atualizarBadgeRelatos(c.novos);

    lista.innerHTML = "";
    if (!Array.isArray(relatos) || relatos.length === 0) {
      vazio.classList.remove("hidden");
      return;
    }
    vazio.classList.add("hidden");
    relatos.forEach((r) => {
      const li = document.createElement("li");
      li.className = `relato-item${r.status === "novo" ? " relato-item-novo" : ""}`;
      li.setAttribute("role", "button");
      li.tabIndex = 0;
      li.innerHTML = `
        <div class="relato-item-title">
          <span></span>
          <span class="relato-status relato-status-${r.status}">${escapeHtmlAdmin(Relatos.STATUS_ROTULO[r.status] || r.status)}</span>
        </div>
        <div class="relato-item-meta"></div>`;
      li.querySelector(".relato-item-title span").textContent = r.titulo;
      const autor = r.autor && r.autor.nome ? r.autor.nome : "usuário";
      li.querySelector(".relato-item-meta").textContent =
        `${autor} · ${Relatos.rotuloCategoria(r.categoria)} · ${Relatos.formatarHora(r.criadoEm)}`;
      const abrir = async () => {
        await Relatos.abrirDetalhe(r.id);
        this.carregarRelatos();
      };
      li.addEventListener("click", abrir);
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          abrir();
        }
      });
      lista.appendChild(li);
    });
  },

  async carregarMapa() {
    const grid = document.getElementById("mapaGrid");
    grid.innerHTML = "";
    const salas = await Api.listarSalas();
    salas.forEach((s) => {
      const div = document.createElement("div");
      const estado = !s.online ? "offline" : (s.ligado ? "online-ligado" : "online-desligado");
      div.className = `mapa-cell mapa-${estado}${s.agendadaAgora ? " mapa-reservada" : ""}`;
      div.title = `${RoomsData.rotulo(s.sala)}: ${s.online ? (s.ligado ? "online, ligado" : "online, desligado") : "offline (comando enviado pode ainda não ter sido confirmado pelo dispositivo)"}${s.agendadaAgora ? " · reservada agora" : ""}`;
      const combinada = s.sala.match(/^([A-Za-z]+-\d+[a-z]?)-([A-Za-z]+-\d+[a-z]?)$/);
      if (combinada) {
        div.classList.add("mapa-cell-dupla");
        const l1 = document.createElement("span");
        l1.textContent = RoomsData.rotulo(combinada[1]);
        const l2 = document.createElement("span");
        l2.textContent = RoomsData.rotulo(combinada[2]);
        div.append(l1, l2);
      } else {
        div.textContent = RoomsData.rotulo(s.sala);
      }
      grid.appendChild(div);
    });
  },

  async carregarConfiguracoes() {
    if (!state.isSuperAdmin) return;
    const resp = await Api.obterConfiguracoes();
    if (!resp.ok) return;
    const cfg = resp.configuracoes;
    document.getElementById("cfgTimeoutInatividade").value = cfg.timeoutInatividadeMinutos;
    document.getElementById("cfgTimeoutInatividadeAdmin").value = cfg.timeoutInatividadeAdminMinutos;
    document.getElementById("cfgPopupAviso").value = cfg.popupAvisoSegundos;
    document.getElementById("cfgLimiarOnline").value = cfg.limiarOnlineMinutos;
    document.getElementById("cfgTemperaturaMinima").value = cfg.temperaturaMinima;
    document.getElementById("cfgTemperaturaMaxima").value = cfg.temperaturaMaxima;
    document.getElementById("cfgAutoLigar").checked = cfg.autoLigar !== false;
    document.getElementById("cfgAgendamentosSemanais").checked = cfg.agendamentosSemanais === true;
    // Network access is shown read-only: the Operations Console owns it and the server refuses
    // changes from the website.
    document.getElementById("cfgModoTesteValor").textContent = cfg.modoTeste ? "ligado" : "desligado";
    document.getElementById("cfgModoTesteAviso").classList.toggle("hidden", !cfg.modoTeste);
    document.getElementById("cfgRedesAutorizadasValor").textContent = (cfg.redesAutorizadas || []).join(", ") || "nenhuma";
    document.getElementById("cfgModoManutencao").checked = !!cfg.modoManutencao;
    document.getElementById("cfgEspCredenciaisObrigatorias").checked = !!cfg.espCredenciaisObrigatorias;
    document.getElementById("cfgEspApExigirCredencial").checked = !!cfg.espApExigirCredencial;
    document.getElementById("cfgRetencaoAuditoria").value = cfg.retencaoAuditoriaDias ?? 7;
    this._salasDesligamento = null;
    await this.carregarDesligamentoDiario(cfg.desligamentoDiario);
  },

  async carregarDesligamentoDiario(cfg) {
    const dd = cfg || { ativo: true, hora: "23:00", escopo: "todas", salas: [] };
    document.getElementById("cfgDesligamentoAtivo").checked = !!dd.ativo;
    document.getElementById("cfgDesligamentoHora").value = dd.hora || "23:00";
    document.getElementById("cfgDesligamentoEscopo").value = dd.escopo === "selecionadas" ? "selecionadas" : "todas";

    const lista = document.getElementById("cfgDesligamentoSalasLista");
    if (!this._salasDesligamento) {
      const salas = await Api.listarSalasAdmin();
      this._salasDesligamento = Array.isArray(salas) ? salas : [];
      lista.replaceChildren();
      let blocoAtual = null;
      for (const sala of [...this._salasDesligamento].sort((a, b) => String(a.sala).localeCompare(String(b.sala), "pt-BR"))) {
        if (sala.bloco !== blocoAtual) {
          blocoAtual = sala.bloco;
          const titulo = document.createElement("p");
          titulo.className = "desligamento-salas-bloco";
          titulo.textContent = `Bloco ${blocoAtual}`;
          lista.appendChild(titulo);
        }
        const rotulo = document.createElement("label");
        rotulo.className = "checkbox-label";
        const caixa = document.createElement("input");
        caixa.type = "checkbox";
        caixa.value = sala.sala;
        rotulo.appendChild(caixa);
        rotulo.appendChild(document.createTextNode(` ${RoomsData.rotulo(sala.sala)}${sala.nome && sala.nome !== sala.sala ? ` · ${sala.nome}` : ""}`));
        lista.appendChild(rotulo);
      }
    }
    const selecionadas = new Set(dd.salas || []);
    lista.querySelectorAll('input[type="checkbox"]').forEach((caixa) => { caixa.checked = selecionadas.has(caixa.value); });
    this.atualizarEscopoDesligamento();

    const situacao = await Api.obterDesligamentoDiario();
    document.getElementById("cfgDesligamentoSituacao").textContent = situacao && situacao.ok ? textoSituacaoDesligamento(situacao) : "";
  },

  atualizarEscopoDesligamento() {
    const selecionadas = document.getElementById("cfgDesligamentoEscopo").value === "selecionadas";
    document.getElementById("cfgDesligamentoSalas").classList.toggle("hidden", !selecionadas);
  },

  dadosDesligamentoDiario() {
    return {
      ativo: document.getElementById("cfgDesligamentoAtivo").checked,
      hora: document.getElementById("cfgDesligamentoHora").value,
      escopo: document.getElementById("cfgDesligamentoEscopo").value,
      salas: Array.from(document.querySelectorAll('#cfgDesligamentoSalasLista input[type="checkbox"]:checked')).map((caixa) => caixa.value),
    };
  },

  async carregarAuditoria() {
    if (!state.isSuperAdmin) return;
    const filtros = {
      pagina: this._auditPage,
      limite: 25,
      data: document.getElementById("auditFiltroData").value,
      tipo: document.getElementById("auditFiltroTipo").value,
      ator: document.getElementById("auditFiltroAtor").value.trim(),
      alvo: document.getElementById("auditFiltroAlvo").value.trim(),
    };
    const [resp, tiposResp, configResp] = await Promise.all([
      Api.listarAuditoria(filtros),
      Api.tiposAuditoria(),
      Api.obterConfiguracoes(),
    ]);
    if (!resp.ok) {
      Toast.erro(resp.erro || "não foi possível carregar a auditoria");
      return;
    }
    const lista = document.getElementById("auditList");
    lista.innerHTML = "";
    resp.itens.forEach((evento) => {
      const li = document.createElement("li");
      const bloco = document.createElement("div");
      const titulo = document.createElement("div");
      titulo.className = "room-name";
      titulo.innerHTML = `${Icones.markup("auditoria", "icone-inline tom-admin")} ${escapeHtml(evento.descricao)}`;
      const meta = document.createElement("div");
      meta.className = "room-sub";
      const ator = evento.atorLogin ? `@${evento.atorLogin}` : "sistema";
      const alvo = evento.alvoRotulo || evento.alvoId;
      meta.textContent = `${Tempo.formatarDataHora(evento.criadoEm)} · ${evento.tipo} · ${ator}${alvo ? ` · ${alvo}` : ""}${evento.camposAlterados ? ` · campos: ${evento.camposAlterados}` : ""}`;
      bloco.append(titulo, meta);
      li.appendChild(bloco);
      lista.appendChild(li);
    });
    document.getElementById("auditEmpty").classList.toggle("hidden", resp.itens.length > 0);
    this._auditPages = resp.paginas;
    document.getElementById("auditPageInfo").textContent = `Página ${resp.pagina} de ${resp.paginas} · ${resp.total} evento(s)`;
    document.getElementById("auditPrevBtn").disabled = resp.pagina <= 1;
    document.getElementById("auditNextBtn").disabled = resp.pagina >= resp.paginas;

    const seletor = document.getElementById("auditFiltroTipo");
    const selecionado = seletor.value;
    if (tiposResp.ok) {
      seletor.replaceChildren(new Option("Todos", ""));
      tiposResp.tipos.forEach((item) => seletor.add(new Option(`${item.tipo} (${item.total})`, item.tipo)));
      seletor.value = selecionado;
    }
    if (configResp.ok) {
      document.getElementById("auditRetentionCurrent").textContent = `${configResp.configuracoes.retencaoAuditoriaDias ?? 7} dias`;
    }
    await this.carregarConectividade();
  },

  async carregarConectividade() {
    if (!state.isSuperAdmin) return;
    const resp = await Api.listarConectividadeEsp32({
      pagina: this._connectPage,
      limite: 25,
      data: document.getElementById("connectFiltroData").value,
      sala: document.getElementById("connectFiltroSala").value.trim(),
    });
    if (!resp.ok) return;
    const lista = document.getElementById("connectList");
    lista.innerHTML = "";
    resp.itens.forEach((periodo) => {
      const li = document.createElement("li");
      const bloco = document.createElement("div");
      const titulo = document.createElement("div");
      titulo.className = "room-name";
      titulo.innerHTML = `${Icones.markup("dispositivo", "icone-inline tom-dispositivo")} ${escapeHtml(RoomsData.rotulo(periodo.sala))}`;
      const meta = document.createElement("div");
      meta.className = "room-sub";
      if (periodo.onlineEm) {
        meta.textContent = `offline ${Tempo.formatarDataHora(periodo.offlineEm)} → online ${Tempo.formatarDataHora(periodo.onlineEm)} · indisponível por ${Tempo.formatarDuracao(periodo.duracaoSegundos)}`;
      } else {
        meta.textContent = `offline desde ${Tempo.formatarDataHora(periodo.offlineEm)} · ainda indisponível`;
      }
      bloco.append(titulo, meta);
      li.appendChild(bloco);
      lista.appendChild(li);
    });
    document.getElementById("connectEmpty").classList.toggle("hidden", resp.itens.length > 0);
    this._connectPages = resp.paginas;
    document.getElementById("connectPageInfo").textContent = `Página ${resp.pagina} de ${resp.paginas} · ${resp.total} período(s)`;
    document.getElementById("connectPrevBtn").disabled = resp.pagina <= 1;
    document.getElementById("connectNextBtn").disabled = resp.pagina >= resp.paginas;
  },

  async carregarMacs() {
    const list = document.getElementById("macsList");
    const searchInput = document.getElementById("macsSearchInput");
    list.innerHTML = "";
    searchInput.value = "";
    document.getElementById("macsListEmpty").classList.add("hidden");
    const [salas, usuarios, configResp] = await Promise.all([
      Api.listarSalasAdmin(),
      Api.listarUsuarios(),
      Api.obterConfiguracoes(),
    ]);
    const limiteGlobalMin = configResp.configuracoes?.temperaturaMinima ?? 23;
    const limiteGlobalMax = configResp.configuracoes?.temperaturaMaxima ?? 25;
    const usuariosControlaveis = usuarios.filter((u) => !u.isAdmin);

    for (const s of salas) {
      const li = document.createElement("li");
      li.id = `macCard-${s.sala}`;
      li.innerHTML = `
        <div class="mac-row" style="width:100%">
          <div class="room-name">${escapeHtmlAdmin(RoomsData.rotulo(s.sala))}: ${escapeHtmlAdmin(s.nome)} <span class="status-badge mac-conexao-badge ${s.online ? "on" : "off"}">${s.online ? "online" : "offline"}</span> <span class="status-badge mac-cadastro-badge ${s.mac ? "on" : "off"}">${s.mac ? "ESP32 cadastrado" : "sem ESP32 cadastrado"}</span></div>
          <label>Endereço MAC do ESP32</label>
          <input type="text" class="mac-input" placeholder="AA:BB:CC:DD:EE:FF" value="${escapeHtmlAdmin(s.mac) || ""}" data-mac-salvo="${escapeHtmlAdmin(s.mac) || ""}" />
          <label>Limites de temperatura desta sala</label>
          <div class="two-col room-limit-row">
            <div>
              <label>Temperatura mínima (°C)</label>
              <input type="number" class="limite-min-input" min="16" max="30" placeholder="Global: ${limiteGlobalMin}" value="${s.temperaturaMinima ?? ""}" />
            </div>
            <div>
              <label>Temperatura máxima (°C)</label>
              <input type="number" class="limite-max-input" min="16" max="30" placeholder="Global: ${limiteGlobalMax}" value="${s.temperaturaMaxima ?? ""}" />
            </div>
          </div>
          <p class="hint">Deixe qualquer campo vazio para usar apenas o limite global correspondente.</p>
          <div class="two-col mac-actions">
            <button type="button" class="link-btn salvar-mac">salvar MAC</button>
            <button type="button" class="link-btn salvar-limites">salvar limites</button>
          </div>
          <p class="error hidden mac-error"></p>

          <label class="checkbox-label">
            <input type="checkbox" class="acesso-restrito-check" ${s.acessoRestrito ? "checked" : ""} /> Restringir controle desta sala a usuários específicos
          </label>
          <div class="acesso-usuarios-area ${s.acessoRestrito ? "" : "hidden"}">
            <label>Conceder acesso de controle a</label>
            <div class="two-col">
              <select class="acesso-usuario-select">
                ${usuariosControlaveis.map((u) => `<option value="${u.id}">${escapeHtmlAdmin(u.nome)} (@${escapeHtmlAdmin(u.usuario)})</option>`).join("")}
              </select>
              <button type="button" class="link-btn conceder-acesso-sala">conceder</button>
            </div>
            <ul class="room-list acesso-usuarios-list"></ul>
          </div>
        </div>
      `;

      li.querySelector(".salvar-mac").addEventListener("click", async () => {
        const errorEl = li.querySelector(".mac-error");
        errorEl.classList.add("hidden");
        const mac = li.querySelector(".mac-input").value.trim();
        const resp = await Api.cadastrarMac(s.sala, mac || null);
        if (!resp.ok) {
          errorEl.textContent = resp.erro || "não foi possível salvar o MAC";
          errorEl.classList.remove("hidden");
        }
      });

      li.querySelector(".salvar-limites").addEventListener("click", async () => {
        const errorEl = li.querySelector(".mac-error");
        errorEl.classList.add("hidden");
        const minimaTexto = li.querySelector(".limite-min-input").value.trim();
        const maximaTexto = li.querySelector(".limite-max-input").value.trim();
        const resp = await Api.definirLimitesTemperaturaSala(
          s.sala,
          minimaTexto === "" ? null : Number(minimaTexto),
          maximaTexto === "" ? null : Number(maximaTexto)
        );
        if (!resp.ok) {
          errorEl.textContent = resp.erro || "não foi possível salvar os limites de temperatura";
          errorEl.classList.remove("hidden");
          return;
        }
        Toast.aviso("limites da sala salvos");
      });

      const acessoArea = li.querySelector(".acesso-usuarios-area");
      const acessoLista = li.querySelector(".acesso-usuarios-list");

      const renderAcessoUsuarios = (usuariosComAcesso) => {
        acessoLista.innerHTML = "";
        if (usuariosComAcesso.length === 0) {
          const vazio = document.createElement("li");
          vazio.innerHTML = `<div class="room-sub">nenhum usuário com acesso concedido ainda</div>`;
          acessoLista.appendChild(vazio);
          return;
        }
        usuariosComAcesso.forEach((u) => {
          const item = document.createElement("li");
          item.innerHTML = `
            <div class="room-name">${escapeHtmlAdmin(u.nome)} <span class="room-sub">@${escapeHtmlAdmin(u.usuario)}</span></div>
            <button type="button" class="link-btn danger revogar-acesso-sala">revogar</button>
          `;
          item.querySelector(".revogar-acesso-sala").addEventListener("click", async () => {
            const resp = await Api.revogarAcessoSala(s.sala, u.id);
            if (resp.ok) renderAcessoUsuarios(resp.usuarios);
          });
          acessoLista.appendChild(item);
        });
      };

      if (s.acessoRestrito) {
        const usuariosComAcesso = await Api.listarAcessoSala(s.sala);
        renderAcessoUsuarios(usuariosComAcesso);
      }

      li.querySelector(".acesso-restrito-check").addEventListener("change", async (e) => {
        const restrito = e.target.checked;
        const resp = await Api.definirAcessoRestrito(s.sala, restrito);
        if (!resp.ok) {
          Toast.erro(resp.erro || "não foi possível alterar a restrição de acesso");
          e.target.checked = !restrito;
          return;
        }
        acessoArea.classList.toggle("hidden", !restrito);
        if (restrito) {
          const usuariosComAcesso = await Api.listarAcessoSala(s.sala);
          renderAcessoUsuarios(usuariosComAcesso);
        }
      });

      li.querySelector(".conceder-acesso-sala").addEventListener("click", async () => {
        const select = li.querySelector(".acesso-usuario-select");
        if (!select.value) return;
        const resp = await Api.concederAcessoSala(s.sala, Number(select.value));
        if (resp.ok) renderAcessoUsuarios(resp.usuarios);
      });

      list.appendChild(li);
    }

    await this.carregarDetectados();
    this.carregarMacsFloorplan();
    if (this._macsFpInstancia) {
      this._macsFpInstancia.aplicarStatus(
        salas.filter((s) => s.mac).map((s) => ({ sala: s.sala, online: s.online, ligado: s.ligado }))
      );
    }
  },

  aoAbrirMacs() {
    if (!this._macsPararWs && typeof ServerStatus !== "undefined") {
      this._macsPararWs = ServerStatus.aoMensagem((msg) => {
        if (msg && msg.tipo === "dispositivo_cadastro" && msg.cadastro) {
          this.aplicarCadastroDispositivo(msg.cadastro);
        }
      });
    }
    return this.carregarMacs();
  },

  aoFecharMacs() {
    if (!this._macsPararWs) return;
    this._macsPararWs();
    this._macsPararWs = null;
  },

  aplicarCadastroDispositivo(cadastro) {
    const li = document.getElementById(`macCard-${cadastro.sala}`);
    if (!li) return;
    const mac = cadastro.mac || "";

    const input = li.querySelector(".mac-input");
    if (input) {
      const salvoAnterior = input.dataset.macSalvo || "";
      if (document.activeElement !== input && input.value.trim() === salvoAnterior) input.value = mac;
      input.dataset.macSalvo = mac;
    }

    const conexao = li.querySelector(".mac-conexao-badge");
    if (conexao) {
      conexao.classList.toggle("on", !!cadastro.online);
      conexao.classList.toggle("off", !cadastro.online);
      conexao.textContent = cadastro.online ? "online" : "offline";
    }

    const cadastroBadge = li.querySelector(".mac-cadastro-badge");
    if (cadastroBadge) {
      cadastroBadge.classList.toggle("on", !!mac);
      cadastroBadge.classList.toggle("off", !mac);
      cadastroBadge.textContent = mac ? "ESP32 cadastrado" : "sem ESP32 cadastrado";
    }

    this.carregarDetectados();
  },

  filtrarMacsList(query) {
    const termo = textoBusca(query).trim();
    const termoCompacto = compactoBusca(termo);
    const fragmentos = termo.split(/\s+/).filter(Boolean);
    const itens = document.querySelectorAll("#macsList > li");
    let visiveis = 0;

    // Same tolerance as the room search: "b308" or "B 308" finds B-308, and every word typed must
    // appear somewhere in the row (code, name, MAC or status).
    itens.forEach((li) => {
      const texto = textoBusca(li.textContent);
      const compacto = compactoBusca(texto);
      const corresponde = termo === ""
        || texto.includes(termo)
        || (termoCompacto && compacto.includes(termoCompacto))
        || fragmentos.every((f) => texto.includes(f));
      li.classList.toggle("hidden", !corresponde);
      if (corresponde) visiveis++;
    });

    document.getElementById("macsListEmpty").classList.toggle("hidden", visiveis !== 0 || termo === "");
  },

  async carregarDetectados() {
    const list = document.getElementById("detectadosList");
    const empty = document.getElementById("detectadosEmpty");
    const seq = ++this._detectadosSeq;
    const detectados = await Api.listarDetectados();
    const salas = await Api.listarSalasAdmin();
    if (seq !== this._detectadosSeq) return;
    list.innerHTML = "";

    if (!Array.isArray(detectados) || detectados.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    detectados.forEach((d) => {
      const li = document.createElement("li");
      li.className = "detectado-card";
      li.innerHTML = `
        <div class="detectado-card-head">
          <span class="detectado-dot"></span>
          <span class="room-name">${escapeHtmlAdmin(d.mac)}</span>
        </div>
        <div class="room-sub">IP: ${escapeHtmlAdmin(d.ip) || "desconhecido"}</div>
        <div class="room-sub">Sala reportada: ${escapeHtmlAdmin(d.sala) || "—"}</div>
        <div class="room-sub">Visto por último: ${Tempo.formatarDataHora(d.ultimaDeteccao)}</div>
        <select class="vincular-sala-select">
          <option value="">selecionar sala para vincular</option>
          ${salas.map((s) => `<option value="${escapeHtmlAdmin(s.sala)}">${escapeHtmlAdmin(RoomsData.rotulo(s.sala))}: ${escapeHtmlAdmin(s.nome)}</option>`).join("")}
        </select>
        <div class="detectado-card-actions">
          <button type="button" class="link-btn vincular-detectado">vincular</button>
          <button type="button" class="link-btn danger remover-detectado">descartar</button>
        </div>
      `;

      li.querySelector(".vincular-detectado").addEventListener("click", async () => {
        const select = li.querySelector(".vincular-sala-select");
        if (!select.value) {
          Toast.aviso("selecione a sala de destino");
          return;
        }
        const resp = await Api.cadastrarMac(select.value, d.mac);
        if (!resp.ok) {
          Toast.erro(resp.erro || "não foi possível vincular o ESP32 à sala");
          return;
        }
        await Api.removerDetectado(d.mac);
        await Admin.carregarMacs();
      });

      li.querySelector(".remover-detectado").addEventListener("click", async () => {
        await Api.removerDetectado(d.mac);
        await Admin.carregarDetectados();
      });

      list.appendChild(li);
    });
  },

  _macsFpInstancia: null,

  carregarMacsFloorplan() {
    const container = document.getElementById("macsFpInner");
    const tabsContainer = document.getElementById("macsFpTabs");
    if (!container) return;
    if (container.dataset.montado === "1") {
      if (this._macsFpInstancia) this._macsFpInstancia.fitToWidth();
      return;
    }

    const origem = document.getElementById("fpScaleInner");
    if (!origem || !tabsContainer) return;

    container.innerHTML = origem.innerHTML;
    container.dataset.montado = "1";

    const origemTabs = document.querySelectorAll("#screen-floorplan .fp-tab-btn");
    tabsContainer.innerHTML = "";
    origemTabs.forEach((btn) => {
      const clone = document.createElement("button");
      clone.type = "button";
      clone.className = btn.className;
      clone.dataset.fpSection = btn.dataset.fpSection;
      clone.textContent = btn.textContent;
      tabsContainer.appendChild(clone);
    });

    this._macsFpInstancia = Floorplan.create(container, tabsContainer, {
      fitToWidth: true,
      enableZoom: true,
      onSelect: (sala) => {
        container.querySelectorAll(".room.selectable").forEach((el) => el.classList.remove("fp-admin-highlight"));
        const alvo = container.querySelector(`.room.selectable[data-sala="${sala}"]`);
        if (alvo) alvo.classList.add("fp-admin-highlight");
        const searchInput = document.getElementById("macsSearchInput");
        if (searchInput.value !== "") {
          searchInput.value = "";
          this.filtrarMacsList("");
        }
        const card = document.getElementById(`macCard-${sala}`);
        if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
      },
    });

    const zoomFocusBtn = document.getElementById("macsFpZoomFocusBtn");
    const zoomInBtn = document.getElementById("macsFpZoomInBtn");
    const zoomOutBtn = document.getElementById("macsFpZoomOutBtn");
    const zoomResetBtn = document.getElementById("macsFpZoomResetBtn");
    let zoomFocusArmed = false;

    const atualizarZoomFocus = () => {
      if (zoomFocusBtn) zoomFocusBtn.classList.toggle("is-active", zoomFocusArmed);
    };

    if (zoomFocusBtn) zoomFocusBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      zoomFocusArmed = !zoomFocusArmed;
      atualizarZoomFocus();
    });
    if (zoomInBtn) zoomInBtn.addEventListener("click", () => this._macsFpInstancia.zoomIn());
    if (zoomOutBtn) zoomOutBtn.addEventListener("click", () => this._macsFpInstancia.zoomOut());
    if (zoomResetBtn) zoomResetBtn.addEventListener("click", () => {
      zoomFocusArmed = false;
      atualizarZoomFocus();
      this._macsFpInstancia.resetZoom();
    });

    container.addEventListener("click", (event) => {
      if (!zoomFocusArmed) return;
      const wrap = event.target.closest(".plan-wrap");
      if (!wrap) return;
      event.preventDefault();
      event.stopPropagation();
      this._macsFpInstancia.zoomToPoint(event.clientX, event.clientY);
      zoomFocusArmed = false;
      atualizarZoomFocus();
    }, true);
  },

  async carregarProprietarios() {
    const select = document.getElementById("proprietariosSala");
    const salaAnterior = select.value;

    if (!this._proprietariosSalas) {
      this._proprietariosSalas = await Api.listarSalasAdmin();
      select.innerHTML = this._proprietariosSalas
        .map((s) => `<option value="${escapeHtmlAdmin(s.sala)}">${escapeHtmlAdmin(RoomsData.rotulo(s.sala))}: ${escapeHtmlAdmin(s.nome)}</option>`)
        .join("");
      if (salaAnterior && this._proprietariosSalas.some((s) => s.sala === salaAnterior)) {
        select.value = salaAnterior;
      }
    }

    if (!select.value) return;
    await this.carregarProprietariosDaSala(select.value);
  },

  async carregarProprietariosDaSala(sala) {
    const salas = await Api.listarSalasAdmin();
    const salaInfo = salas.find((s) => s.sala === sala);
    document.getElementById("proprietariosAcessoRestritoCheck").checked = !!(salaInfo && salaInfo.acessoRestrito);

    const usuarios = await Api.listarUsuarios();
    const usuariosControlaveis = usuarios.filter((u) => !u.isAdmin);

    const donos = await Api.listarDonosSala(sala);
    const idsDonos = new Set(donos.map((d) => d.id));

    const selectDono = document.getElementById("proprietariosDonoSelect");
    selectDono.innerHTML = usuariosControlaveis
      .filter((u) => !idsDonos.has(u.id))
      .map((u) => `<option value="${u.id}">${escapeHtmlAdmin(u.nome)} (@${escapeHtmlAdmin(u.usuario)})</option>`)
      .join("");

    this.renderDonos(sala, donos);

    const acesso = await Api.listarAcessoSala(sala);
    this.renderProprietariosAcesso(sala, acesso);
  },

  renderDonos(sala, donos) {
    const list = document.getElementById("proprietariosDonosList");
    const empty = document.getElementById("proprietariosDonosEmpty");
    list.innerHTML = "";

    if (donos.length === 0) {
      empty.classList.remove("hidden");
    } else {
      empty.classList.add("hidden");
      donos.forEach((d) => {
        const li = document.createElement("li");
        li.innerHTML = `
          <div class="room-name">${escapeHtmlAdmin(d.nome)} <span class="room-sub">@${escapeHtmlAdmin(d.usuario)}</span></div>
          <button type="button" class="link-btn danger revogar-dono">remover proprietário</button>
        `;
        li.querySelector(".revogar-dono").addEventListener("click", async () => {
          const resp = await Api.revogarDonoSala(sala, d.id);
          if (resp.ok) await Admin.carregarProprietariosDaSala(sala);
        });
        list.appendChild(li);
      });
    }
  },

  renderProprietariosAcesso(sala, usuarios) {
    const list = document.getElementById("proprietariosAcessoList");
    const empty = document.getElementById("proprietariosAcessoEmpty");
    list.innerHTML = "";

    if (usuarios.length === 0) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    usuarios.forEach((u) => {
      const li = document.createElement("li");
      li.innerHTML = `
        <div class="room-name">${escapeHtmlAdmin(u.nome)} <span class="room-sub">@${escapeHtmlAdmin(u.usuario)}</span></div>
        <button type="button" class="link-btn danger revogar-acesso-proprietarios">revogar</button>
      `;
      li.querySelector(".revogar-acesso-proprietarios").addEventListener("click", async () => {
        const resp = await Api.revogarAcessoSala(sala, u.id);
        if (resp.ok) this.renderProprietariosAcesso(sala, resp.usuarios);
      });
      list.appendChild(li);
    });
  },
};

document.getElementById("criarUsuarioBtn").addEventListener("click", async (e) => {
  const botao = e.currentTarget;
  if (botao.disabled) return;

  const dados = {
    usuario: document.getElementById("novoUsuarioLogin").value.trim(),
    nome: document.getElementById("novoUsuarioNome").value.trim(),
    senha: document.getElementById("novoUsuarioSenha").value,
    podeControlar: document.getElementById("novoUsuarioControlar").checked,
    isAdmin: state.isSuperAdmin && document.getElementById("novoUsuarioAdmin").checked,
  };

  if (!dados.usuario || !dados.nome || !dados.senha) {
    Toast.erro("preencha usuário, nome e senha");
    return;
  }

  botao.disabled = true;
  try {
    const resp = await Api.criarUsuario(dados);
    if (!resp.ok) {
      Toast.erro(resp.erro || "não foi possível criar o usuário");
      return;
    }

    document.getElementById("novoUsuarioLogin").value = "";
    document.getElementById("novoUsuarioNome").value = "";
    document.getElementById("novoUsuarioSenha").value = "";
    document.getElementById("novoUsuarioAdmin").checked = false;
    await Admin.carregarUsuarios();
  } finally {
    botao.disabled = false;
  }
});

const ADMIN_CARGA = {
  "usuarios:contas": () => Admin.carregarUsuarios(),
  "usuarios:proprietarios": () => Admin.carregarProprietarios(),
  "logs:comandos": () => Admin.carregarLogs(),
  "logs:acesso": () => Admin.carregarAcessos(document.getElementById("acessosFiltroData").value || undefined),
  "logs:dispositivos": () => Admin.carregarDispositivos(document.getElementById("dispositivosFiltroData").value || undefined),
  "logs:sessoes": () => Admin.carregarSessoes(document.getElementById("sessoesFiltroData").value || undefined),
  "logs:auditoria": () => Admin.carregarAuditoria(),
  "status:ativos": () => Admin.carregarAtivos(),
  "status:mapa": () => Admin.carregarMapa(),
  "status:topologia": () => Topologia.aoAbrir(),
  "status:sistema": async () => {
    await Monitoramento.aoAbrir();
    Heatmap.aoAbrir();
  },
  relatos: () => Admin.carregarRelatos(),
  macs: () => Admin.aoAbrirMacs(),
  esp32: () => Esp32Admin.aoAbrir(),
  protocolos: () => ProtocolosIrAdmin.aoAbrir(),
  notificacoes: () => Notificacoes.carregarAdmin(),
  config: () => Admin.carregarConfiguracoes(),
};

function abasAdmin(sub) {
  return Array.from(document.querySelectorAll(`#adminSub-${sub} .admin-inner-tab-btn`));
}

function selecionarAbaAdmin(sub, aba) {
  const botoes = abasAdmin(sub);
  const visiveis = botoes.filter((b) => !b.classList.contains("hidden"));
  if (!visiveis.length) return null;
  const alvo =
    visiveis.find((b) => b.dataset.aba === aba) ||
    visiveis.find((b) => b.classList.contains("active")) ||
    visiveis[0];
  botoes.forEach((b) => {
    const ativo = b === alvo;
    b.classList.toggle("active", ativo);
    b.setAttribute("aria-selected", ativo ? "true" : "false");
  });
  document.querySelectorAll(`#adminSub-${sub} .admin-inner-tab`).forEach((painel) => {
    painel.classList.toggle("hidden", painel.id !== `${sub}Aba-${alvo.dataset.aba}`);
  });
  return alvo.dataset.aba;
}

function revelarSubAdmin(btn) {
  const barra = btn.closest(".admin-subtabs");
  if (!barra) return;
  const alvo = btn.getBoundingClientRect();
  const area = barra.getBoundingClientRect();
  if (barra.scrollWidth > barra.clientWidth) {
    if (alvo.left < area.left) barra.scrollLeft += alvo.left - area.left - 8;
    else if (alvo.right > area.right) barra.scrollLeft += alvo.right - area.right + 8;
  }
  if (barra.scrollHeight > barra.clientHeight) {
    if (alvo.top < area.top) barra.scrollTop += alvo.top - area.top - 8;
    else if (alvo.bottom > area.bottom) barra.scrollTop += alvo.bottom - area.bottom + 8;
  }
}

function marcarSubAdminAtiva(btn) {
  document.querySelectorAll(".admin-subtab-btn").forEach((b) => {
    b.classList.remove("active");
    b.removeAttribute("aria-current");
  });
  btn.classList.add("active");
  btn.setAttribute("aria-current", "page");
  document.querySelectorAll(".admin-subtab-group").forEach((grupo) => {
    grupo.classList.toggle("is-active", grupo.contains(btn));
  });
  requestAnimationFrame(() => revelarSubAdmin(btn));
}

function encerrarAdminAtivo(chave) {
  if (chave !== "status:ativos" && Admin._ativosIntervalId) {
    clearInterval(Admin._ativosIntervalId);
    Admin._ativosIntervalId = null;
  }
  if (chave !== "status:sistema") {
    Monitoramento.aoFechar();
    Heatmap.aoFechar();
  }
  if (chave !== "status:topologia") Topologia.aoFechar();
  if (chave !== "macs") Admin.aoFecharMacs();
  if (chave !== "esp32") Esp32Admin.aoFechar();
  if (chave !== "protocolos") ProtocolosIrAdmin.aoFechar();
}

async function abrirAdminSub(sub, aba) {
  const painel = document.getElementById(`adminSub-${sub}`);
  if (!painel) return;
  if (painel.classList.contains("hidden")) {
    const btn = document.querySelector(`.admin-subtab-btn[data-sub="${sub}"]`);
    if (btn) marcarSubAdminAtiva(btn);
    document.querySelectorAll(".admin-sub").forEach((el) => el.classList.add("hidden"));
    painel.classList.remove("hidden");
  }
  const abaAtiva = selecionarAbaAdmin(sub, aba);
  const chave = abaAtiva ? `${sub}:${abaAtiva}` : sub;
  if (typeof Router !== "undefined") Router.sync();
  encerrarAdminAtivo(chave);
  const carregar = ADMIN_CARGA[chave];
  if (carregar) await carregar();
}

document.querySelectorAll(".admin-group-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const grupo = btn.closest(".admin-subtab-group");
    const alvo = grupo && grupo.querySelector(".admin-subtab-btn:not(.hidden)");
    if (!alvo) return;
    if (alvo.classList.contains("active")) revelarSubAdmin(alvo);
    else alvo.click();
  });
});

document.querySelectorAll(".admin-subtab-btn").forEach((btn) => {
  btn.addEventListener("click", () => abrirAdminSub(btn.dataset.sub));
});

document.querySelectorAll(".admin-inner-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const painel = btn.closest(".admin-sub");
    if (painel) abrirAdminSub(painel.id.replace("adminSub-", ""), btn.dataset.aba);
  });
});

document.getElementById("cfgDesligamentoEscopo").addEventListener("change", () => Admin.atualizarEscopoDesligamento());

document.getElementById("salvarConfigBtn").addEventListener("click", async () => {
  if (!state.isSuperAdmin) return;
  const savedEl = document.getElementById("configSavedHint");
  savedEl.classList.add("hidden");

  const dados = {
    timeoutInatividadeMinutos: Number(document.getElementById("cfgTimeoutInatividade").value),
    timeoutInatividadeAdminMinutos: Number(document.getElementById("cfgTimeoutInatividadeAdmin").value),
    popupAvisoSegundos: Number(document.getElementById("cfgPopupAviso").value),
    limiarOnlineMinutos: Number(document.getElementById("cfgLimiarOnline").value),
    temperaturaMinima: Number(document.getElementById("cfgTemperaturaMinima").value),
    temperaturaMaxima: Number(document.getElementById("cfgTemperaturaMaxima").value),
    autoLigar: document.getElementById("cfgAutoLigar").checked,
    agendamentosSemanais: document.getElementById("cfgAgendamentosSemanais").checked,
    modoManutencao: document.getElementById("cfgModoManutencao").checked,
    espCredenciaisObrigatorias: document.getElementById("cfgEspCredenciaisObrigatorias").checked,
    espApExigirCredencial: document.getElementById("cfgEspApExigirCredencial").checked,
    retencaoAuditoriaDias: Number(document.getElementById("cfgRetencaoAuditoria").value),
    desligamentoDiario: Admin.dadosDesligamentoDiario(),
  };

  const resp = await Api.atualizarConfiguracoes(dados);
  if (!resp.ok) {
    Toast.erro(resp.erro || "não foi possível salvar as configurações");
    return;
  }

  savedEl.classList.remove("hidden");
  Admin.carregarDesligamentoDiario(resp.configuracoes && resp.configuracoes.desligamentoDiario);

  const ping = await Api.ping();
  if (ping.ok) IdleTimer.sincronizar(ping);
});

document.getElementById("auditFiltrarBtn").addEventListener("click", () => {
  Admin._auditPage = 1;
  Admin.carregarAuditoria();
});
document.getElementById("auditPrevBtn").addEventListener("click", () => {
  if (Admin._auditPage > 1) Admin._auditPage -= 1;
  Admin.carregarAuditoria();
});
document.getElementById("auditNextBtn").addEventListener("click", () => {
  if (Admin._auditPage < Admin._auditPages) Admin._auditPage += 1;
  Admin.carregarAuditoria();
});
document.getElementById("connectFiltrarBtn").addEventListener("click", () => {
  Admin._connectPage = 1;
  Admin.carregarConectividade();
});
document.getElementById("connectPrevBtn").addEventListener("click", () => {
  if (Admin._connectPage > 1) Admin._connectPage -= 1;
  Admin.carregarConectividade();
});
document.getElementById("connectNextBtn").addEventListener("click", () => {
  if (Admin._connectPage < Admin._connectPages) Admin._connectPage += 1;
  Admin.carregarConectividade();
});

document.getElementById("sessoesFiltroData").addEventListener("change", (e) => {
  Admin.carregarSessoes(e.target.value || undefined);
});

document.getElementById("logsFiltroData").addEventListener("change", () => {
  Admin.carregarLogs();
});

document.getElementById("logsFiltroSala").addEventListener("change", () => {
  Admin.carregarLogs();
});

document.getElementById("logsFiltroAndar").addEventListener("change", () => {
  Admin.carregarLogs();
});

document.getElementById("logsApagarData").addEventListener("click", async () => {
  const data = document.getElementById("logsFiltroData").value;
  if (!data) {
    Toast.aviso("selecione uma data para apagar os logs daquele dia");
    return;
  }
  const ok = await Dialog.confirmar({
    titulo: "Apagar logs do dia",
    mensagem: `Apagar todos os logs do dia ${data}? Esta ação não pode ser desfeita.`,
    confirmarTexto: "Apagar",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarLogs(data);
  await Admin.carregarLogs();
});

document.getElementById("logsApagarTudo").addEventListener("click", async () => {
  const ok = await Dialog.confirmar({
    titulo: "Apagar todos os logs",
    mensagem: "Apagar TODOS os logs do banco de dados? Esta ação não pode ser desfeita.",
    confirmarTexto: "Apagar tudo",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarLogs();
  await Admin.carregarLogs();
});

document.getElementById("dispositivosFiltroData").addEventListener("change", (e) => {
  Admin.carregarDispositivos(e.target.value || undefined);
});

document.getElementById("acessosFiltroData").addEventListener("change", (e) => {
  Admin.carregarAcessos(e.target.value || undefined);
});

document.getElementById("acessosApagarData").addEventListener("click", async () => {
  const data = document.getElementById("acessosFiltroData").value;
  if (!data) {
    Toast.aviso("selecione uma data para apagar os acessos daquele dia");
    return;
  }
  const ok = await Dialog.confirmar({
    titulo: "Apagar acessos do dia",
    mensagem: `Apagar todos os acessos do dia ${data}? Esta ação não pode ser desfeita.`,
    confirmarTexto: "Apagar",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarAcessosEsp(data);
  await Admin.carregarAcessos(data);
});

document.getElementById("acessosApagarTudo").addEventListener("click", async () => {
  const ok = await Dialog.confirmar({
    titulo: "Apagar todos os acessos",
    mensagem: "Apagar TODOS os acessos ao webserver dos ESP32? Esta ação não pode ser desfeita.",
    confirmarTexto: "Apagar tudo",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarAcessosEsp();
  await Admin.carregarAcessos(document.getElementById("acessosFiltroData").value || undefined);
});

document.getElementById("sessoesApagarData").addEventListener("click", async () => {
  const data = document.getElementById("sessoesFiltroData").value;
  if (!data) {
    Toast.aviso("selecione uma data para apagar o histórico daquele dia");
    return;
  }
  const ok = await Dialog.confirmar({
    titulo: "Apagar histórico do dia",
    mensagem: `Apagar o histórico de sessões do dia ${data}? Esta ação não pode ser desfeita.`,
    confirmarTexto: "Apagar",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarHistoricoSessoes(data);
  await Admin.carregarSessoes(data);
});

document.getElementById("sessoesApagarTudo").addEventListener("click", async () => {
  const ok = await Dialog.confirmar({
    titulo: "Apagar todo o histórico",
    mensagem: "Apagar TODO o histórico de sessões? Esta ação não pode ser desfeita.",
    confirmarTexto: "Apagar tudo",
    perigo: true,
  });
  if (!ok) return;
  await Api.apagarHistoricoSessoes();
  await Admin.carregarSessoes(document.getElementById("sessoesFiltroData").value || undefined);
});

document.getElementById("macsSearchInput").addEventListener("input", (e) => {
  Admin.filtrarMacsList(e.target.value);
});

document.getElementById("proprietariosSala").addEventListener("change", (e) => {
  Admin.carregarProprietariosDaSala(e.target.value);
});

document.getElementById("proprietariosAcessoRestritoCheck").addEventListener("change", async (e) => {
  const sala = document.getElementById("proprietariosSala").value;
  if (!sala) return;
  const resp = await Api.definirAcessoRestrito(sala, e.target.checked);
  if (!resp.ok) {
    Toast.erro(resp.erro || "não foi possível alterar a restrição de acesso desta sala");
    e.target.checked = !e.target.checked;
  }
});

document.getElementById("proprietariosConcederDonoBtn").addEventListener("click", async () => {
  const sala = document.getElementById("proprietariosSala").value;
  const select = document.getElementById("proprietariosDonoSelect");
  if (!sala || !select.value) return;

  const resp = await Api.concederDonoSala(sala, Number(select.value));
  if (!resp.ok) {
    Toast.erro(resp.erro || "não foi possível conceder a propriedade da sala");
    return;
  }
  await Admin.carregarProprietariosDaSala(sala);
});

