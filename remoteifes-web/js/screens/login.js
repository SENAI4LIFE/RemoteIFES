let tipoLoginSelecionado = "normal";

const TEXTOS_LOGIN = {
  normal: {
    titulo: "Entrar",
    hint: "Use o login do RemoteIFES.",
    usuarioLabel: "Usuário",
  },
  admin: {
    titulo: "Entrar como administrador",
    hint: "Acesso restrito à administração do sistema.",
    usuarioLabel: "Login de administrador",
  },
};

function aplicarTextoLogin(tipo) {
  const textos = TEXTOS_LOGIN[tipo];
  document.getElementById("loginTitulo").textContent = textos.titulo;
  document.getElementById("loginHint").textContent = textos.hint;
  document.getElementById("usernameLabel").textContent = textos.usuarioLabel;
  document.getElementById("loginForm").classList.toggle("login-form-admin", tipo === "admin");
}

function mostrarPortal() {
  mostrarTelaAcesso("screen-portal");
}

function mostrarLogin(tipo) {
  mostrarTelaAcesso("screen-login");
  document.getElementById("username").value = "";
  tipoLoginSelecionado = tipo;
  aplicarTextoLogin(tipo);
}

function definirTipoLoginSelecionado(tipo) {
  tipoLoginSelecionado = tipo;
  aplicarTextoLogin(tipo);
}

function aplicarDisponibilidadePortalNormal(manutencaoAtiva) {
  const opcaoNormal = document.querySelector('.portal-option[data-tipo="normal"]');
  const aviso = document.getElementById("portalManutencaoAviso");
  if (opcaoNormal) {
    opcaoNormal.classList.toggle("portal-option-disabled", manutencaoAtiva);
    opcaoNormal.setAttribute("aria-disabled", manutencaoAtiva ? "true" : "false");
    opcaoNormal.title = manutencaoAtiva ? "Indisponível durante a manutenção do sistema" : "";
  }
  if (aviso) aviso.classList.toggle("hidden", !manutencaoAtiva);
}

document.querySelectorAll(".portal-option").forEach((el) => {
  el.setAttribute("role", "button");
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");

  const ativar = () => {
    if (el.classList.contains("portal-option-disabled")) return;
    mostrarLogin(el.dataset.tipo);
  };

  el.addEventListener("click", ativar);
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    ativar();
  });
});

window.addEventListener("app:manutencao-estado", (e) => {
  aplicarDisponibilidadePortalNormal(!!(e.detail && e.detail.ativa));
});

if (typeof ServerStatus !== "undefined") {
  aplicarDisponibilidadePortalNormal(ServerStatus.emManutencao());
}

document.getElementById("loginVoltarBtn").addEventListener("click", mostrarPortal);

// Remembering the device is offered only in the packaged app, which is personal and keeps its
// storage private; on a browser, possibly shared, the session keeps its usual limits.
const LEMBRAR_APARELHO_DISPONIVEL = !!(window.RemoteIFESConfig && window.RemoteIFESConfig.empacotado);
document.getElementById("lembrarAparelhoLabel").classList.toggle("hidden", !LEMBRAR_APARELHO_DISPONIVEL);

function aplicarSessaoLogada(resp, { reconectarStatus = true } = {}) {
  state.usuario = resp.usuario;
  state.nome = resp.nome;
  state.isAdmin = resp.isAdmin;
  state.isSuperAdmin = resp.isSuperAdmin;
  state.nivel = resp.nivel;
  state.podeControlar = resp.podeControlar;
  state.temSalaComoProprietario = !!resp.temSalaComoProprietario;
  state.senhaPadraoAtiva = !!resp.senhaPadraoAtiva && !!resp.isSuperAdmin;

  document.getElementById("userTag").textContent = resp.isAdmin ? `${resp.nome} (admin)` : resp.nome;
  document.getElementById("adminTabBtn").classList.toggle("hidden", !resp.isAdmin);
  document.getElementById("agendaTabBtn").classList.toggle("hidden", !resp.isAdmin);
  document.getElementById("gradeTabBtn").classList.toggle("hidden", !resp.isAdmin);
  document.getElementById("propriedadeTabBtn").classList.toggle("hidden", resp.isAdmin || !resp.temSalaComoProprietario);
  document.getElementById("notifWrap").classList.toggle("hidden", !resp.isAdmin);
  document.querySelectorAll(".superadmin-only").forEach((el) => {
    el.classList.toggle("hidden", !resp.isSuperAdmin);
  });
  if (typeof AccountMenu !== "undefined") AccountMenu.atualizar();
  document.getElementById("defaultPasswordWarning").classList.toggle("hidden", !state.senhaPadraoAtiva);

  mostrarTelaAcesso("mainApp");

  if (resp.isAdmin) Notificacoes.iniciar();
  Relatos.aoLogar();

  IdleTimer.iniciar(resp.sessaoExpiraEm, resp.popupAvisoSegundos, resp.servidorAgora);
  RTStatus.conectar();
  if (reconectarStatus && typeof ServerStatus !== "undefined") ServerStatus.reconectarComTokenAtual();
}

async function restaurarSessaoSalva() {
  Api.enviarRevogacoesPendentes();
  if (state.usuario) return false;
  const abrirAjudaSemSessao = () => {
    if (typeof Router !== "undefined" && location.hash.startsWith("#/ajuda")) Router.restaurar();
  };
  if (Api.temTokenSalvo()) {
    const token = Api.obterToken();
    let espera = 1000;
    let resp = await Api.me();
    while (resp.semResposta && !state.usuario && Api.obterToken() === token) {
      await new Promise((resolve) => setTimeout(resolve, espera));
      if (state.usuario || (Api.temTokenSalvo() && Api.obterToken() !== token)) return false;
      // The WebSocket's 4001 cleared the token during the wait: go on to the remembered access.
      if (!Api.temTokenSalvo()) break;
      espera = Math.min(15000, espera * 2);
      if (ServerStatus.estaConectado()) resp = await Api.me();
    }
    if (state.usuario) return false;
    // A different token means a login happened meanwhile. A missing one means the server refused
    // the saved token (the 401 of /me or the WebSocket's 4001 cleared it): the remembered access
    // below still applies.
    if (Api.temTokenSalvo() && Api.obterToken() !== token) return false;
    if (Api.obterToken() === token && resp.ok) {
      aplicarSessaoLogada(resp, { reconectarStatus: false });
      await abrirTelaAposEntrar();
      return true;
    }
    if (Api.obterToken() === token && resp.manutencao) await Api.logout();
  }
  if (Api.temAcessoLembrado() && await entrarComAcessoLembrado()) return true;
  abrirAjudaSemSessao();
  return false;
}

async function abrirTelaAposEntrar() {
  if (typeof Router !== "undefined") await Router.restaurar();
  else switchTab("inicio");
}

// Opens a session from the remembered access, waiting out a missing network the same way the saved
// token does. Returns false when the device has to ask for the password.
async function entrarComAcessoLembrado() {
  let espera = 1000;
  let resp = await Api.renovarComAcessoLembrado();
  while ((resp.semResposta || resp.ocupado) && !state.usuario && Api.temAcessoLembrado()) {
    await new Promise((resolve) => setTimeout(resolve, espera));
    if (state.usuario || !Api.temAcessoLembrado()) return false;
    espera = Math.min(15000, espera * 2);
    if (ServerStatus.estaConectado()) resp = await Api.renovarComAcessoLembrado();
  }
  if (state.usuario || !resp.ok) return false;
  aplicarSessaoLogada(resp);
  await abrirTelaAposEntrar();
  return true;
}

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const usuario = document.getElementById("username").value;
  const senha = document.getElementById("password").value;

  const lembrar = LEMBRAR_APARELHO_DISPONIVEL && document.getElementById("lembrarAparelho").checked;

  const resp = await Api.login(usuario, senha, { lembrar });
  if (!resp.ok) {
    Toast.erro(resp.manutencao ? "Manutenção: só administradores podem entrar agora." : (resp.erro || "não foi possível entrar"));
    return;
  }

  if (tipoLoginSelecionado === "admin" && !resp.isAdmin) {
    Toast.erro("este usuário não tem privilégios de administrador");
    Api.logout({ esquecerAparelho: true });
    return;
  }

  aplicarSessaoLogada(resp);
  await abrirTelaAposEntrar();
});

function realizarLogout({ manterTela = false } = {}) {
  IdleTimer.parar();
  if (typeof pararAutoRefreshPanel === "function") pararAutoRefreshPanel();
  if (typeof pararAutoRefreshRooms === "function") pararAutoRefreshRooms();
  if (typeof SimpleWizard !== "undefined") SimpleWizard.pararAutoRefresh();
  if (typeof ScreenFloorplan !== "undefined") ScreenFloorplan.aoFechar();
  if (typeof Esp32Admin !== "undefined") Esp32Admin.aoFechar();
  if (typeof Admin !== "undefined" && Admin._ativosIntervalId) {
    clearInterval(Admin._ativosIntervalId);
    Admin._ativosIntervalId = null;
  }
  Notificacoes.pararPolling();
  Relatos.aoDeslogar();
  RTStatus.desconectar();
  if (typeof RoleDocumentation !== "undefined") RoleDocumentation.limpar();
  if (typeof Schedule !== "undefined") Schedule.limpar();
  if (typeof ServerStatus !== "undefined") ServerStatus.reconectarComTokenAtual();
  state.usuario = null;
  state.nome = null;
  state.isAdmin = false;
  state.isSuperAdmin = false;
  state.nivel = 1;
  state.podeControlar = false;
  state.temSalaComoProprietario = false;
  state.senhaPadraoAtiva = false;
  state.bloco = null;
  state.andar = null;
  state.salaAtual = null;

  document.getElementById("userTag").classList.add("hidden");
  document.getElementById("logoutBtn").classList.add("hidden");
  document.getElementById("adminTabBtn").classList.add("hidden");
  document.getElementById("agendaTabBtn").classList.add("hidden");
  document.getElementById("gradeTabBtn").classList.add("hidden");
  document.getElementById("propriedadeTabBtn").classList.add("hidden");
  document.querySelectorAll(".superadmin-only").forEach((el) => el.classList.add("hidden"));
  if (typeof PanelTecnico !== "undefined") PanelTecnico.limpar();
  document.getElementById("defaultPasswordWarning").classList.add("hidden");
  if (typeof AccountMenu !== "undefined") AccountMenu.atualizar();
  document.getElementById("mainApp").classList.add("hidden");
  document.getElementById("loginForm").reset();

  try {
    history.replaceState(null, "", location.pathname + location.search);
  } catch (erro) {}

  if (manterTela) {
    mostrarLogin(tipoLoginSelecionado);
  } else {
    mostrarPortal();
    tipoLoginSelecionado = "normal";
    aplicarTextoLogin("normal");
  }
}

// An explicit logout also forgets this device: the next opening asks for the password.
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await Api.logout({ esquecerAparelho: true });
  realizarLogout();
});

let renovandoSessaoExpirada = false;
let retomadaPendente = null;

// After an inactivity expiry the app does not reopen a session by itself: an untouched app would
// otherwise renew forever. It waits for the user (a touch, a key) or for the app coming back to the
// foreground, and then enters with the remembered access.
function aguardarRetomadaComAcessoLembrado() {
  if (retomadaPendente) return;
  const eventosDocumento = ["pointerdown", "keydown", "touchstart"];
  const retomar = async () => {
    if (document.visibilityState !== "visible") return;
    cancelarRetomada();
    if (state.usuario || !Api.temAcessoLembrado()) return;
    const entrou = await restaurarSessaoSalva();
    // A temporary refusal (maintenance, rate limit) keeps the access: wait for the next touch.
    if (!entrou && !state.usuario && Api.temAcessoLembrado()) aguardarRetomadaComAcessoLembrado();
  };
  const cancelarRetomada = () => {
    eventosDocumento.forEach((evento) => document.removeEventListener(evento, retomar, true));
    document.removeEventListener("resume", retomar);
    document.removeEventListener("visibilitychange", aoMudarVisibilidade);
    retomadaPendente = null;
  };
  let estavaOculta = document.visibilityState !== "visible";
  const aoMudarVisibilidade = () => {
    if (document.visibilityState !== "visible") {
      estavaOculta = true;
      return;
    }
    if (estavaOculta) retomar();
  };
  eventosDocumento.forEach((evento) => document.addEventListener(evento, retomar, true));
  document.addEventListener("resume", retomar);
  document.addEventListener("visibilitychange", aoMudarVisibilidade);
  retomadaPendente = cancelarRetomada;
}

// Without a manual exit, a device with remembered access opens a new session in place of one the
// server ended (restart, 12 h limit) and the user stays on the same screen. An inactivity expiry
// returns to the portal until the user comes back. Otherwise, or if the server refuses the
// remembered access, the login screen comes back.
window.addEventListener("app:sessao-expirada", async (evento) => {
  if (!state.usuario || renovandoSessaoExpirada) return;
  const manual = !!(evento.detail && evento.detail.manual);
  const inatividade = !!(evento.detail && evento.detail.inatividade);
  if (!manual && Api.temAcessoLembrado()) {
    if (inatividade) {
      Api.logout();
      realizarLogout();
      Toast.aviso("Sessão encerrada por inatividade. Toque na tela para continuar.");
      aguardarRetomadaComAcessoLembrado();
      return;
    }
    renovandoSessaoExpirada = true;
    const usuarioAtual = state.usuario;
    let resp;
    try {
      resp = await Api.renovarComAcessoLembrado();
    } finally {
      renovandoSessaoExpirada = false;
    }
    if (state.usuario !== usuarioAtual) return;
    if (resp.ok && resp.usuario === usuarioAtual) {
      IdleTimer.iniciar(resp.sessaoExpiraEm, resp.popupAvisoSegundos, resp.servidorAgora);
      if (typeof ServerStatus !== "undefined") ServerStatus.reconectarComTokenAtual();
      return;
    }
  }
  Api.logout({ esquecerAparelho: manual });
  realizarLogout({ manterTela: true });
  if (manual) return;
  // No network: the remembered access is kept, and the login comes back as soon as the server
  // answers again.
  if (Api.temAcessoLembrado()) {
    restaurarSessaoSalva();
    return;
  }
  Toast.erro("sua sessão expirou por inatividade: entre novamente");
});

document.getElementById("defaultPasswordChangeBtn").addEventListener("click", async () => {
  if (!state.isSuperAdmin || !state.senhaPadraoAtiva) return;
  const alterada = await Dialog.senha({
    titulo: "Alterar senha do superadministrador",
    descricao: "Defina uma senha com pelo menos 8 caracteres. As sessões atuais serão encerradas.",
    aoConfirmar: async (novaSenha) => {
      const resposta = await Api.trocarMinhaSenha(novaSenha);
      return resposta && resposta.ok ? { ok: true } : { ok: false, erro: resposta?.erro || "não foi possível trocar a senha" };
    },
  });
  if (!alterada) return;
  Api.limparSessaoLocal();
  realizarLogout({ manterTela: true });
  Toast.aviso("Senha atualizada. Entre novamente com a nova senha.");
});
