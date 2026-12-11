// Superadministrator's technical view under the virtual remote: how the room's board reaches the
// server (direct Wi-Fi with its signal to the access point, or the mesh with its signal to the
// gateway), firmware, uptime, memory, reconnection counters, IR protocol and confirmation.
const PanelTecnico = (() => {
  const raiz = document.getElementById("panelTecnico");
  const lista = document.getElementById("panelTecnicoLista");
  const sinal = document.getElementById("panelTecnicoSinal");
  const sinalTexto = document.getElementById("panelTecnicoSinalTexto");
  const ROTULO_SENSOR = { aht10: "AHT10 (I2C)", dht11: "DHT11", nenhum: "nenhum respondendo" };
  let sala = null;
  let linha = null;
  let geracao = 0;

  // Usual Wi-Fi RSSI bands for a 2.4 GHz station; the ESP32 reports dBm to its access point.
  function qualidade(rssi) {
    if (rssi >= -55) return { barras: 4, texto: "excelente" };
    if (rssi >= -67) return { barras: 3, texto: "bom" };
    if (rssi >= -75) return { barras: 2, texto: "razoável" };
    if (rssi >= -85) return { barras: 1, texto: "fraco" };
    return { barras: 0, texto: "muito fraco" };
  }

  function dataHora(iso) {
    if (!iso) return "—";
    const data = new Date(iso);
    return Number.isNaN(data.getTime()) ? "—" : data.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  }

  function duracao(segundos) {
    if (!Number.isFinite(segundos) || segundos < 0) return "—";
    const d = Math.floor(segundos / 86400);
    const h = Math.floor((segundos % 86400) / 3600);
    const m = Math.floor((segundos % 3600) / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  }

  function bytes(n) {
    return Number.isFinite(n) ? `${(n / 1024).toFixed(1)} KiB` : "—";
  }

  function item(rotulo, valor) {
    const dt = document.createElement("dt");
    dt.textContent = rotulo;
    const dd = document.createElement("dd");
    dd.textContent = valor;
    lista.append(dt, dd);
  }

  function render() {
    lista.replaceChildren();
    if (!linha) {
      sinal.hidden = true;
      item("Situação", "carregando…");
      return;
    }
    const d = linha.dispositivo || {};
    const mesh = d.mesh || null;
    const rssi = mesh ? mesh.rssi : d.wifiRssi;
    if (d.conectado && Number.isFinite(rssi)) {
      const q = qualidade(rssi);
      sinal.hidden = false;
      sinal.dataset.barras = String(q.barras);
      sinalTexto.textContent = `${mesh ? "Sinal até o gateway" : "Sinal Wi-Fi até o ponto de acesso"}: ${rssi} dBm (${q.texto})`;
    } else {
      sinal.hidden = true;
    }

    item("Conexão com o servidor", !d.conectado
      ? "desconectado"
      : mesh
        ? `pela malha, via ${mesh.gateway || "gateway"} (${mesh.saltos ?? "?"} salto(s))`
        : "Wi-Fi direto");
    item("Presença (heartbeat)", linha.online ? "online" : "offline");
    if (d.conectado) {
      item("Conectado desde", dataHora(d.conectadoEm));
      item("Última atividade", dataHora(d.ultimaAtividadeEm));
    }
    item("Endereço IP", d.ip || linha.ipEsp32 || "—");
    item("MAC", d.mac || linha.mac || "—");
    item("Firmware", d.fwVersao || linha.fwVersao || "—");
    const diag = d.diagnostico;
    if (diag) {
      const desde = diag.recebidoEm ? (Date.now() - new Date(diag.recebidoEm).getTime()) / 1000 : 0;
      if (Number.isInteger(diag.uptimeS)) item("Ligada há", duracao(diag.uptimeS + Math.max(0, desde)));
      if (diag.reinicio) item("Motivo do último reinício", diag.reinicio);
      if (Number.isInteger(diag.heapLivre)) item("Memória livre (mínima)", `${bytes(diag.heapLivre)} (${bytes(diag.heapMinimo)})`);
      if (Number.isInteger(diag.quedasWifi) || Number.isInteger(diag.quedasWs)) {
        item("Quedas desde o boot", `Wi-Fi ${diag.quedasWifi ?? "—"} · servidor ${diag.quedasWs ?? "—"}`);
      }
    }
    const t = d.ultimaTelemetria;
    if (t) {
      const leitura = [
        Number.isFinite(t.temp) ? `${t.temp.toFixed(1)} °C` : null,
        Number.isFinite(t.hum) ? `${Math.round(t.hum)} %` : null,
      ].filter(Boolean).join(" · ") || "sem sensor";
      item("Última telemetria", `${dataHora(t.recebidoEm)} · ${leitura}`);
    }
    const sensor = (t && t.sensor) || linha.sensor;
    if (sensor) item("Sensor ambiente", ROTULO_SENSOR[sensor] || sensor);
    item("Protocolo IR", Number.isInteger(linha.irProtocolo)
      ? `${linha.irProtocolo}${linha.irProtocoloRegistroId ? ` · biblioteca #${linha.irProtocoloRegistroId}` : ""}`
      : "não definido");
    item("Papel da placa", d.role === "cloner" ? "clonador IR" : "transmissor IR");
    if (typeof d.estadoConfirmado === "boolean") {
      item("Estado desejado", d.estadoConfirmado ? "confirmado pela placa" : "ainda não confirmado pela placa");
    }
    const cred = linha.credencial;
    if (cred) item("Credencial", !cred.provisionado ? "não provisionada" : cred.revogado ? "revogada" : "ativa");
  }

  async function carregar() {
    if (!sala || !state.isSuperAdmin) return;
    const minha = (geracao += 1);
    const resp = await Api.estadoEsp32(sala);
    if (minha !== geracao) return;
    if (resp && resp.ok) linha = resp.dispositivo;
    render();
  }

  function observar() {
    if (sala && state.isSuperAdmin && raiz.open) ServerStatus.enviar({ tipo: "observar_dispositivo", sala });
  }

  function abrir(novaSala) {
    sala = novaSala;
    linha = null;
    if (!state.isSuperAdmin) return;
    render();
    if (raiz.open) {
      carregar();
      observar();
    }
  }

  raiz.addEventListener("toggle", () => {
    if (!raiz.open) return;
    carregar();
    observar();
  });

  ServerStatus.aoConectar(observar);
  ServerStatus.aoMensagem((msg) => {
    if (msg.tipo !== "dispositivo_status" || msg.sala !== sala || !linha || !raiz.open) return;
    linha.dispositivo = msg.estado;
    render();
  });

  // On logout the board's addresses must not stay in the hidden DOM for the next account.
  function limpar() {
    geracao += 1;
    sala = null;
    linha = null;
    raiz.open = false;
    sinal.hidden = true;
    sinalTexto.textContent = "";
    lista.replaceChildren();
  }

  return { abrir, limpar, qualidade };
})();
