// Room search box for the room-selection screens: type a code, number or part of the name and pick
// a suggestion (arrow keys and Enter, or a tap) to open the room's panel. Follows the WAI-ARIA
// combobox pattern with a listbox popup.
const RoomSearch = (() => {
  let salasCache = null;
  let leitura = null;
  let contador = 0;

  async function carregarSalas() {
    if (!leitura) {
      leitura = Api.listarSalas()
        .then((salas) => { if (Array.isArray(salas)) salasCache = salas; })
        .catch(() => {})
        .finally(() => { leitura = null; });
    }
    await leitura;
    return salasCache || [];
  }

  function montar(raiz) {
    const n = (contador += 1);
    const idEntrada = `roomSearchInput${n}`;
    const idLista = `roomSearchList${n}`;
    raiz.classList.add("room-search");
    raiz.innerHTML = `
      <label for="${idEntrada}" class="room-search-label">Buscar sala</label>
      <input type="search" id="${idEntrada}" class="room-search-input" placeholder="Nome ou número da sala (ex.: 308, laboratório)"
        autocomplete="off" spellcheck="false" enterkeyhint="go" role="combobox" aria-autocomplete="list"
        aria-expanded="false" aria-controls="${idLista}" />
      <ul id="${idLista}" class="room-search-list hidden" role="listbox" aria-label="Salas encontradas"></ul>
      <p class="room-search-vazio hint hidden" role="status"></p>
    `;
    const entrada = raiz.querySelector("input");
    const lista = raiz.querySelector("ul");
    const vazio = raiz.querySelector(".room-search-vazio");
    let resultados = [];
    let ativo = -1;
    let geracao = 0;

    function fechar() {
      lista.classList.add("hidden");
      lista.replaceChildren();
      entrada.setAttribute("aria-expanded", "false");
      entrada.removeAttribute("aria-activedescendant");
      resultados = [];
      ativo = -1;
    }

    function marcar(indice) {
      ativo = indice;
      lista.querySelectorAll("li").forEach((li, i) => li.setAttribute("aria-selected", i === indice ? "true" : "false"));
      const atual = lista.children[indice];
      if (atual) {
        entrada.setAttribute("aria-activedescendant", atual.id);
        atual.scrollIntoView({ block: "nearest" });
      } else {
        entrada.removeAttribute("aria-activedescendant");
      }
    }

    function escolher(indice) {
      const sala = resultados[indice];
      if (!sala) return;
      fechar();
      entrada.value = "";
      vazio.classList.add("hidden");
      openRoom(sala.sala, sala.nome);
    }

    async function atualizar() {
      const consulta = entrada.value;
      const minha = (geracao += 1);
      if (!consulta.trim()) {
        fechar();
        vazio.classList.add("hidden");
        return;
      }
      const salas = await carregarSalas();
      if (minha !== geracao) return;
      resultados = RoomsData.buscar(salas, consulta);
      lista.replaceChildren();
      resultados.forEach((sala, i) => {
        const li = document.createElement("li");
        li.id = `${idLista}-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");
        li.dataset.sala = sala.sala;
        const titulo = document.createElement("span");
        titulo.className = "room-search-titulo";
        titulo.textContent = sala.nome && sala.nome !== sala.sala ? `${RoomsData.rotulo(sala.sala)} · ${sala.nome}` : RoomsData.rotulo(sala.sala);
        const detalhe = document.createElement("span");
        detalhe.className = "room-search-detalhe";
        detalhe.textContent = `Bloco ${sala.bloco}, ${sala.andar}º andar · ${sala.online ? "online" : "offline"}`;
        li.append(titulo, detalhe);
        li.addEventListener("mousedown", (evento) => evento.preventDefault());
        li.addEventListener("click", () => escolher(i));
        lista.appendChild(li);
      });
      const temResultados = resultados.length > 0;
      lista.classList.toggle("hidden", !temResultados);
      entrada.setAttribute("aria-expanded", temResultados ? "true" : "false");
      vazio.textContent = temResultados ? "" : "Nenhuma sala encontrada.";
      vazio.classList.toggle("hidden", temResultados);
      marcar(temResultados ? 0 : -1);
    }

    entrada.addEventListener("input", atualizar);
    entrada.addEventListener("focus", () => {
      carregarSalas();
      if (entrada.value.trim()) atualizar();
    });
    entrada.addEventListener("blur", () => setTimeout(fechar, 0));
    entrada.addEventListener("keydown", (evento) => {
      if (evento.key === "ArrowDown" && resultados.length) {
        evento.preventDefault();
        marcar((ativo + 1) % resultados.length);
      } else if (evento.key === "ArrowUp" && resultados.length) {
        evento.preventDefault();
        marcar((ativo - 1 + resultados.length) % resultados.length);
      } else if (evento.key === "Enter") {
        if (resultados.length) {
          evento.preventDefault();
          escolher(ativo >= 0 ? ativo : 0);
        }
      } else if (evento.key === "Escape") {
        if (!lista.classList.contains("hidden")) {
          evento.preventDefault();
          fechar();
        }
      }
    });
  }

  function iniciar() {
    document.querySelectorAll("[data-room-search]").forEach(montar);
  }

  return { iniciar };
})();

RoomSearch.iniciar();
