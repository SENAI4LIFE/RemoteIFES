const SERVER_URL = (window.RemoteIFESConfig && window.RemoteIFESConfig.serverUrl) || window.location.origin;
const CHAVE_TOKEN = "remoteifes_token";

function lerTokenArmazenado() {
  try {
    return localStorage.getItem(CHAVE_TOKEN) || null;
  } catch (err) {
    return null;
  }
}
function gravarTokenArmazenado(valor) {
  try {
    if (valor) localStorage.setItem(CHAVE_TOKEN, valor);
    else localStorage.removeItem(CHAVE_TOKEN);
  } catch (err) {}
}

let authToken = lerTokenArmazenado();

// Remembered access of the packaged app ("Manter conectado neste aparelho"): a revocable device
// credential that the server exchanges for a new session when the previous one expired. It lives in
// the app's private WebView storage, is rotated on every use and is dropped on an explicit logout.
const CHAVE_ACESSO_LEMBRADO = "remoteifes_acesso_lembrado";

function lerAcessoLembrado() {
  try {
    return localStorage.getItem(CHAVE_ACESSO_LEMBRADO) || null;
  } catch (err) {
    return null;
  }
}
function gravarAcessoLembrado(valor) {
  try {
    if (valor) localStorage.setItem(CHAVE_ACESSO_LEMBRADO, valor);
    else localStorage.removeItem(CHAVE_ACESSO_LEMBRADO);
  } catch (err) {}
}

let renovacaoEmCurso = null;

window.addEventListener("storage", (evento) => {
  if (evento.key !== CHAVE_TOKEN || evento.newValue || !authToken) return;
  authToken = null;
  window.dispatchEvent(new CustomEvent("app:sessao-expirada", { detail: { outraAba: true } }));
});

function headersComToken(extra = {}) {
  return authToken ? { ...extra, Authorization: `Bearer ${authToken}` } : extra;
}

// Deadline for each call, from sending until the response body is read. Without it, a connection
// that goes silent (mobile network drop, hung server) leaves the screen stuck in "sending" forever.
const TEMPO_LIMITE_MS = 15000;
const TEMPO_LIMITE_DOWNLOAD_MS = 120000;

function ehMutacao(options) {
  return !!options.method && options.method.toUpperCase() !== "GET";
}

// A mutation without a response has an unknown outcome: the server may have applied it. The caller
// must check the state (the panel queries again) instead of retrying or treating it as not done.
function semResposta(options, tempoEsgotado) {
  const mutacao = ehMutacao(options);
  let erro;
  if (tempoEsgotado) {
    erro = mutacao
      ? `o servidor não respondeu em ${TEMPO_LIMITE_MS / 1000} s; o pedido pode ter sido aplicado — confira o estado antes de repetir`
      : `o servidor não respondeu em ${TEMPO_LIMITE_MS / 1000} s`;
  } else {
    erro = mutacao
      ? `a conexão com o servidor em ${SERVER_URL} falhou antes da resposta; o pedido pode ter sido aplicado — confira o estado antes de repetir`
      : `não foi possível conectar ao servidor em ${SERVER_URL} (verifique se ele está rodando e acessível)`;
  }
  return { ok: false, erro, semResposta: true, tempoEsgotado: !!tempoEsgotado, desfechoDesconhecido: mutacao };
}

// Headers arrived but the body was lost (connection dropped midway) or is not JSON. A mutation the
// server accepted (2xx) or an intermediary rejected (5xx) may have been applied: the outcome stays
// unknown and does not become "not done"; a 4xx is a refusal by the server itself.
function respostaInutilizavel(options, status) {
  const desconhecido = ehMutacao(options) && !(status >= 400 && status < 500);
  return {
    ok: false,
    erro: desconhecido
      ? `a resposta do servidor chegou incompleta (status ${status}); o pedido pode ter sido aplicado — confira o estado antes de repetir`
      : `resposta inválida do servidor (status ${status})`,
    respostaIncompleta: true,
    desfechoDesconhecido: desconhecido,
  };
}

async function chamar(path, options = {}) {
  const { tempoLimiteMs = TEMPO_LIMITE_MS, ...opcoesFetch } = options;
  const controle = new AbortController();
  let tempoEsgotado = false;
  const prazo = setTimeout(() => {
    tempoEsgotado = true;
    controle.abort();
  }, tempoLimiteMs);
  let res;
  let data;
  try {
    try {
      res = await fetch(`${SERVER_URL}${path}`, { ...opcoesFetch, signal: controle.signal });
    } catch (err) {
      return semResposta(opcoesFetch, tempoEsgotado);
    }
    if (res.status === 401 && authToken && opcoesFetch.headers?.Authorization === `Bearer ${authToken}`) {
      if (lerTokenArmazenado() === authToken) gravarTokenArmazenado(null);
      authToken = null;
      window.dispatchEvent(new CustomEvent("app:sessao-expirada"));
    }
    try {
      data = await res.json();
    } catch (err) {
      if (tempoEsgotado || (err && err.name === "AbortError")) return semResposta(opcoesFetch, tempoEsgotado);
      return respostaInutilizavel(opcoesFetch, res.status);
    }
  } finally {
    clearTimeout(prazo);
  }
  if (res.status === 503 && data && data.manutencao) {
    window.dispatchEvent(new CustomEvent("app:manutencao-ativa"));
  } else if (res.status === 503 && data && typeof data === "object") {
    const segundos = Number(res.headers && typeof res.headers.get === "function" ? res.headers.get("Retry-After") : NaN);
    data.ocupado = true;
    data.tentarAposMs = Number.isFinite(segundos) && segundos > 0 ? Math.min(segundos, 5) * 1000 : 1000;
  }
  return data;
}

// Revocations the server has not confirmed yet (no network at logout). The device already forgot
// the access; the pending list only lets the server forget it too, on the next attempts.
const CHAVE_REVOGACOES_PENDENTES = "remoteifes_acesso_lembrado_revogar";

function lerRevogacoesPendentes() {
  try {
    const lista = JSON.parse(localStorage.getItem(CHAVE_REVOGACOES_PENDENTES) || "[]");
    return Array.isArray(lista) ? lista.filter((c) => typeof c === "string") : [];
  } catch (err) {
    return [];
  }
}
function gravarRevogacoesPendentes(lista) {
  try {
    if (lista.length) localStorage.setItem(CHAVE_REVOGACOES_PENDENTES, JSON.stringify(lista.slice(-5)));
    else localStorage.removeItem(CHAVE_REVOGACOES_PENDENTES);
  } catch (err) {}
}

async function revogarAcessoNoServidor(credencial) {
  if (credencial && !lerRevogacoesPendentes().includes(credencial)) {
    gravarRevogacoesPendentes([...lerRevogacoesPendentes(), credencial]);
  }
  for (const pendente of lerRevogacoesPendentes()) {
    let resp;
    try {
      resp = await chamar("/login/lembrado/revogar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acessoLembrado: pendente }),
      });
    } catch (err) {
      return;
    }
    if (!resp || !resp.ok) return;
    gravarRevogacoesPendentes(lerRevogacoesPendentes().filter((c) => c !== pendente));
  }
}

const Api = {
  temTokenSalvo() {
    return !!authToken;
  },

  obterToken() {
    return authToken;
  },

  limparSessaoLocal() {
    authToken = null;
    gravarTokenArmazenado(null);
  },

  async me() {
    return chamar("/me", { headers: headersComToken() });
  },

  async mobileAppInfo() {
    return chamar("/mobile-app/info", { headers: headersComToken() });
  },

  async documentacao() {
    return chamar("/documentation", { headers: headersComToken() });
  },

  async baixarMobileApk() {
    const controle = new AbortController();
    let tempoEsgotado = false;
    const prazo = setTimeout(() => {
      tempoEsgotado = true;
      controle.abort();
    }, TEMPO_LIMITE_DOWNLOAD_MS);
    try {
      let res;
      try {
        res = await fetch(`${SERVER_URL}/mobile-app/android`, { headers: headersComToken(), signal: controle.signal });
      } catch (err) {
        return semResposta({}, tempoEsgotado);
      }
      if (!res.ok) {
        let erro = "APK indisponível";
        try { erro = (await res.json()).erro || erro; } catch (err) {}
        return { ok: false, erro };
      }
      try {
        return { ok: true, blob: await res.blob(), nome: "RemoteIFES.apk" };
      } catch (err) {
        return tempoEsgotado
          ? { ok: false, erro: `o download não terminou em ${TEMPO_LIMITE_DOWNLOAD_MS / 1000} s`, semResposta: true, tempoEsgotado: true }
          : semResposta({}, false);
      }
    } finally {
      clearTimeout(prazo);
    }
  },

  temAcessoLembrado() {
    return !!lerAcessoLembrado();
  },

  enviarRevogacoesPendentes() {
    if (lerRevogacoesPendentes().length) revogarAcessoNoServidor(null);
  },

  async login(usuario, senha, { lembrar = false } = {}) {
    const corpo = { usuario, senha };
    if (lembrar) corpo.lembrar = true;
    const pedir = () => chamar("/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    });
    let data = await pedir();
    for (let repeticao = 0; repeticao < 2 && data.ocupado; repeticao += 1) {
      await new Promise((resolve) => setTimeout(resolve, data.tentarAposMs));
      data = await pedir();
    }
    if (data.ok) {
      authToken = data.token;
      gravarTokenArmazenado(data.token);
      const anterior = lerAcessoLembrado();
      gravarAcessoLembrado(data.acessoLembrado || null);
      if (anterior && anterior !== data.acessoLembrado) revogarAcessoNoServidor(anterior);
    }
    return data;
  },

  // Exchanges the remembered access for a new session. One exchange at a time: the 401 of a
  // request, the WebSocket refusal and the idle timer can all ask at once, and two exchanges with
  // the same secret would look like a copied credential to the server.
  renovarComAcessoLembrado() {
    if (renovacaoEmCurso) return renovacaoEmCurso;
    renovacaoEmCurso = (async () => {
      const credencial = lerAcessoLembrado();
      if (!credencial) return { ok: false, erro: "sem acesso lembrado", semAcessoLembrado: true };
      const pedir = () => chamar("/login/lembrado", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acessoLembrado: credencial }),
      });
      let data = await pedir();
      for (let repeticao = 0; repeticao < 2 && data.ocupado; repeticao += 1) {
        await new Promise((resolve) => setTimeout(resolve, data.tentarAposMs));
        data = await pedir();
      }
      // A logout during the exchange already forgot this device: do not bring it back.
      if (lerAcessoLembrado() !== credencial) return { ok: false, erro: "acesso lembrado descartado", semAcessoLembrado: true };
      if (typeof data.acessoLembrado === "string") gravarAcessoLembrado(data.acessoLembrado);
      if (data.ok) {
        authToken = data.token;
        gravarTokenArmazenado(data.token);
      } else if (data.acessoLembradoInvalido) {
        // Only the server's explicit refusal drops it; no network, a busy server, maintenance or
        // the rate limit keep it for the next attempt.
        gravarAcessoLembrado(null);
      }
      return data;
    })();
    renovacaoEmCurso.finally(() => { renovacaoEmCurso = null; }).catch(() => {});
    return renovacaoEmCurso;
  },

  // esquecerAparelho: explicit logout by the user. Drops the remembered access here and on the
  // server, so the next opening asks for the password. Expiry and other automatic exits keep it.
  async logout({ esquecerAparelho = false } = {}) {
    const lembrado = esquecerAparelho ? lerAcessoLembrado() : null;
    if (esquecerAparelho) gravarAcessoLembrado(null);
    if (lembrado) revogarAcessoNoServidor(lembrado);
    if (!authToken) return;
    const headers = headersComToken();
    authToken = null;
    gravarTokenArmazenado(null);
    try {
      await chamar("/logout", { method: "POST", headers });
    } catch (err) {}
  },

  async trocarMinhaSenha(novaSenha) {
    return chamar("/me/senha", {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ novaSenha }),
    });
  },

  async listarSalas({ bloco, andar } = {}) {
    const params = new URLSearchParams();
    if (bloco) params.set("bloco", bloco);
    if (andar) params.set("andar", andar);
    const query = params.toString();
    return chamar(`/salas${query ? `?${query}` : ""}`, { headers: headersComToken() });
  },

  async statusSala(sala) {
    return chamar(`/status?sala=${encodeURIComponent(sala)}`, { headers: headersComToken() });
  },

  async enviarComando(sala, cmd, valor) {
    return chamar("/comando", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ sala, cmd, ...(valor !== undefined ? { valor } : {}) }),
    });
  },

  async listarAgendamentos(sala) {
    const query = sala ? `?sala=${encodeURIComponent(sala)}` : "";
    return chamar(`/agendamentos${query}`, { headers: headersComToken() });
  },

  async opcoesAgendamento() {
    return chamar("/agendamentos/opcoes", { headers: headersComToken() });
  },

  async recomendacoesAgendamento(data) {
    return chamar(`/agendamentos/recomendacoes?data=${encodeURIComponent(data)}`, { headers: headersComToken() });
  },

  async criarAgendamento(dados) {
    return chamar("/agendamentos", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async alternarAgendamento(id, ativo) {
    return chamar(`/agendamentos/${id}`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ativo }),
    });
  },

  async removerAgendamento(id) {
    return chamar(`/agendamentos/${id}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async listarUsuarios() {
    return chamar("/admin/usuarios", { headers: headersComToken() });
  },

  async criarUsuario(dados) {
    return chamar("/admin/usuarios", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async atualizarUsuario(id, dados) {
    return chamar(`/admin/usuarios/${id}`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async trocarNomeUsuario(id, novoNome) {
    return chamar(`/admin/usuarios/${id}/nome`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ novoNome }),
    });
  },

  async trocarLoginUsuario(id, novoLogin) {
    return chamar(`/admin/usuarios/${id}/login`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ novoLogin }),
    });
  },

  async removerUsuario(id) {
    return chamar(`/admin/usuarios/${id}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async trocarSenhaUsuario(id, novaSenha) {
    return chamar(`/admin/usuarios/${id}/senha`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ novaSenha }),
    });
  },

  async listarLogs({ data, sala, andar } = {}) {
    const params = new URLSearchParams();
    if (data) params.set("data", data);
    if (sala) params.set("sala", sala);
    if (andar) params.set("andar", andar);
    const query = params.toString();
    return chamar(`/admin/logs${query ? `?${query}` : ""}`, { headers: headersComToken() });
  },

  async apagarLogs(data) {
    const query = data ? `?data=${encodeURIComponent(data)}` : "";
    return chamar(`/admin/logs${query}`, { method: "DELETE", headers: headersComToken() });
  },

  async listarUsuariosAtivos() {
    return chamar("/admin/sessoes", { headers: headersComToken() });
  },

  async listarHistoricoSessoes(data) {
    const query = data ? `?data=${encodeURIComponent(data)}` : "";
    return chamar(`/admin/sessoes/historico${query}`, { headers: headersComToken() });
  },

  async apagarHistoricoSessoes(data) {
    const query = data ? `?data=${encodeURIComponent(data)}` : "";
    return chamar(`/admin/sessoes/historico${query}`, { method: "DELETE", headers: headersComToken() });
  },

  async listarDispositivos({ sala, data } = {}) {
    const params = new URLSearchParams();
    if (sala) params.set("sala", sala);
    if (data) params.set("data", data);
    const query = params.toString();
    return chamar(`/admin/dispositivos${query ? `?${query}` : ""}`, { headers: headersComToken() });
  },

  async listarAcessosEsp({ sala, data } = {}) {
    const params = new URLSearchParams();
    if (sala) params.set("sala", sala);
    if (data) params.set("data", data);
    const query = params.toString();
    return chamar(`/admin/acessos${query ? `?${query}` : ""}`, { headers: headersComToken() });
  },

  async apagarAcessosEsp(data) {
    const query = data ? `?data=${encodeURIComponent(data)}` : "";
    return chamar(`/admin/acessos${query}`, { method: "DELETE", headers: headersComToken() });
  },

  async ping() {
    return chamar("/ping", { method: "POST", headers: headersComToken() });
  },

  async obterConfiguracoes() {
    return chamar("/admin/configuracoes", { headers: headersComToken() });
  },

  async obterTopologia() {
    return chamar("/admin/topologia", { headers: headersComToken() });
  },

  async obterDesligamentoDiario() {
    return chamar("/admin/desligamento-diario", { headers: headersComToken() });
  },

  async atualizarConfiguracoes(dados) {
    return chamar("/admin/configuracoes", {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async listarSalasAdmin() {
    return chamar("/admin/salas", { headers: headersComToken() });
  },

  async cadastrarMac(sala, mac) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/mac`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ mac }),
    });
  },

  async definirLimitesTemperaturaSala(sala, minima, maxima) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/limites-temperatura`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ minima, maxima }),
    });
  },

  async listarDetectados() {
    return chamar("/admin/esp32/detectados", { headers: headersComToken() });
  },

  async removerDetectado(mac) {
    return chamar(`/admin/esp32/detectados/${encodeURIComponent(mac)}`, { method: "DELETE", headers: headersComToken() });
  },

  async definirAcessoRestrito(sala, restrito) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/acesso-restrito`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ restrito }),
    });
  },

  async listarAcessoSala(sala) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/acesso`, { headers: headersComToken() });
  },

  async concederAcessoSala(sala, usuarioId) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/acesso/${usuarioId}`, {
      method: "POST",
      headers: headersComToken(),
    });
  },

  async revogarAcessoSala(sala, usuarioId) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/acesso/${usuarioId}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async listarDonosSala(sala) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/donos`, { headers: headersComToken() });
  },

  async concederDonoSala(sala, usuarioId) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/donos/${usuarioId}`, {
      method: "POST",
      headers: headersComToken(),
    });
  },

  async revogarDonoSala(sala, usuarioId) {
    return chamar(`/admin/salas/${encodeURIComponent(sala)}/donos/${usuarioId}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async minhasSalasPropriedade() {
    return chamar("/minhas-salas-propriedade", { headers: headersComToken() });
  },

  async listarCandidatosPropriedade(sala) {
    return chamar(`/salas/${encodeURIComponent(sala)}/proprietario/candidatos`, { headers: headersComToken() });
  },

  async listarAcessoPropriedade(sala) {
    return chamar(`/salas/${encodeURIComponent(sala)}/proprietario/acesso`, { headers: headersComToken() });
  },

  async concederAcessoPropriedade(sala, usuarioId) {
    return chamar(`/salas/${encodeURIComponent(sala)}/proprietario/acesso/${usuarioId}`, {
      method: "POST",
      headers: headersComToken(),
    });
  },

  async revogarAcessoPropriedade(sala, usuarioId) {
    return chamar(`/salas/${encodeURIComponent(sala)}/proprietario/acesso/${usuarioId}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async criarRelato(dados) {
    return chamar("/relatos", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async meusRelatos() {
    return chamar("/relatos/meus", { headers: headersComToken() });
  },

  async listarRelatos(status) {
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    return chamar(`/superadmin/relatos${query}`, { headers: headersComToken() });
  },

  async contarRelatos() {
    return chamar("/superadmin/relatos/contagem", { headers: headersComToken() });
  },

  async obterRelato(id) {
    return chamar(`/superadmin/relatos/${id}`, { headers: headersComToken() });
  },

  async atualizarRelato(id, dados) {
    return chamar(`/superadmin/relatos/${id}`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async excluirRelato(id) {
    return chamar(`/superadmin/relatos/${id}`, {
      method: "DELETE",
      headers: headersComToken(),
    });
  },

  async listarNotificacoes() {
    return chamar("/admin/notificacoes", { headers: headersComToken() });
  },

  async contarNotificacoesNaoLidas() {
    return chamar("/admin/notificacoes/contagem", { headers: headersComToken() });
  },

  async marcarNotificacaoLida(id) {
    return chamar(`/admin/notificacoes/${id}/lida`, { method: "POST", headers: headersComToken() });
  },

  async marcarTodasNotificacoesLidas() {
    return chamar("/admin/notificacoes/marcar-todas-lidas", { method: "POST", headers: headersComToken() });
  },

  async listarDispositivosEsp32() {
    return chamar("/admin/esp32/dispositivos", { headers: headersComToken() });
  },

  async listarProtocolosIr() {
    return chamar("/admin/protocolos-ir", { headers: headersComToken() });
  },

  async definirClonadorIr(sala) {
    return chamar("/admin/protocolos-ir/clonador", {
      method: "PUT",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ sala: sala || null }),
    });
  },

  async definirModoCloneIr(ativo) {
    return chamar("/admin/protocolos-ir/clonador/modo-clone", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ativo: !!ativo }),
    });
  },

  async salvarProtocoloIr(label, capturaId) {
    return chamar("/admin/protocolos-ir", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ label, capturaId }),
    });
  },

  async definirFailsafeProtocoloIr(id, capturaId) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}/failsafe`, {
      method: "PUT",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ capturaId }),
    });
  },

  async removerFailsafeProtocoloIr(id) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}/failsafe`, { method: "DELETE", headers: headersComToken() });
  },

  async renomearProtocoloIr(id, label) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ label }),
    });
  },

  async excluirProtocoloIr(id) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}`, { method: "DELETE", headers: headersComToken() });
  },

  async transmitirProtocoloIr(id, sala) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}/transmitir`, {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ sala }),
    });
  },

  async aplicarProtocoloIr(id, sala) {
    return chamar(`/admin/protocolos-ir/${encodeURIComponent(id)}/aplicar/${encodeURIComponent(sala)}`, {
      method: "POST",
      headers: headersComToken(),
    });
  },

  async testarRawEsp32(sala, raw, carrierHz) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/teste/raw`, {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify({ raw, carrierHz }),
    });
  },

  async resetarWifiEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/reset-wifi`, { method: "POST", headers: headersComToken() });
  },

  async firmwareEsp32() {
    return chamar("/admin/esp32/firmware", { headers: headersComToken() });
  },

  async estadoEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/estado`, { headers: headersComToken() });
  },

  async atualizarFirmwareEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/ota`, { method: "POST", headers: headersComToken() });
  },

  async rolloutEsp32() {
    return chamar("/admin/esp32/rollout", { headers: headersComToken() });
  },

  async iniciarRolloutEsp32(dados) {
    return chamar("/admin/esp32/rollout", {
      method: "POST",
      headers: headersComToken({ "Content-Type": "application/json" }),
      body: JSON.stringify(dados),
    });
  },

  async comandarRolloutEsp32(acao) {
    return chamar(`/admin/esp32/rollout/${encodeURIComponent(acao)}`, { method: "POST", headers: headersComToken() });
  },

  async obterMonitoramento() {
    return chamar("/admin/monitoramento", { headers: headersComToken() });
  },

  async obterMonitoramentoHistorico(faixa) {
    const q = new URLSearchParams({ faixa }).toString();
    return chamar(`/admin/monitoramento/historico?${q}`, { headers: headersComToken() });
  },

  async obterHeatmap(metrica, periodo) {
    const q = new URLSearchParams({ metrica, periodo }).toString();
    return chamar(`/admin/heatmap?${q}`, { headers: headersComToken() });
  },

  async listarAuditoria(filtros = {}) {
    const params = new URLSearchParams();
    Object.entries(filtros).forEach(([chave, valor]) => {
      if (valor !== undefined && valor !== null && valor !== "") params.set(chave, valor);
    });
    return chamar(`/admin/auditoria?${params}`, { headers: headersComToken() });
  },

  async tiposAuditoria() {
    return chamar("/admin/auditoria/tipos", { headers: headersComToken() });
  },

  async listarConectividadeEsp32(filtros = {}) {
    const params = new URLSearchParams();
    Object.entries(filtros).forEach(([chave, valor]) => {
      if (valor !== undefined && valor !== null && valor !== "") params.set(chave, valor);
    });
    return chamar(`/admin/auditoria/conectividade?${params}`, { headers: headersComToken() });
  },

  async provisionarCredencialEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/credencial`, { method: "POST", headers: headersComToken() });
  },

  async rotacionarCredencialEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/credencial/rotacionar`, { method: "POST", headers: headersComToken() });
  },

  async substituirCredencialEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/credencial/substituir`, { method: "POST", headers: headersComToken() });
  },

  async revogarCredencialEsp32(sala) {
    return chamar(`/admin/esp32/${encodeURIComponent(sala)}/credencial`, { method: "DELETE", headers: headersComToken() });
  },
};
