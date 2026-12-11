function escapeHtml(texto) {
  return String(texto == null ? "" : texto)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function textoBusca(texto) {
  return String(texto ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function compactoBusca(texto) {
  return textoBusca(texto).replace(/[^a-z0-9]/g, "");
}

const RoomsData = {
  rotulo(sala) {
    const valor = String(sala ?? "");
    const internaBlocoB2 = valor.match(/^B20(\d{1,2})$/);
    if (internaBlocoB2) return `B${internaBlocoB2[1].padStart(2, "0")}`;
    return valor;
  },

  // Free-text room matching: accents, case, hyphens and spaces are ignored, so "b308", "B 308",
  // "308" and "convivencia" all find B-308. Returns 0 for no match; higher is a better match.
  pontuarBusca(sala, consulta) {
    const termo = textoBusca(consulta).trim();
    if (!termo || !sala) return 0;
    const termoCompacto = compactoBusca(termo);
    const codigos = [compactoBusca(sala.sala), compactoBusca(this.rotulo(sala.sala))];
    // "B206" and "B-206" both compact to "b206": the code typed exactly as written ranks first.
    const termoLiteral = termo.replace(/\s+/g, "");
    if ([sala.sala, this.rotulo(sala.sala)].some((c) => textoBusca(c).replace(/\s+/g, "") === termoLiteral)) return 101;
    if (termoCompacto && codigos.includes(termoCompacto)) return 100;
    if (termoCompacto && codigos.some((c) => c.startsWith(termoCompacto))) return 80;
    if (/^\d+$/.test(termoCompacto) && codigos.some((c) => c.replace(/\D/g, "").startsWith(termoCompacto))) return 70;

    const nome = textoBusca(sala.nome);
    const palavras = nome.split(/[^a-z0-9]+/).filter(Boolean);
    const bloco = textoBusca(sala.bloco);
    const andar = String(sala.andar ?? "");
    const contexto = `${codigos.join(" ")} ${nome} bloco${bloco} ${andar} ${andar}andar andar${andar}`;
    const palavrasContexto = contexto.split(/[^a-z0-9]+/).filter(Boolean);
    const fragmentos = termo
      .replace(/\bbloco\s+([a-z])\b/g, "bloco$1")
      .replace(/\b(\d)\s*(?:o|º|°)?\s*andar\b/g, "$1andar")
      .replace(/\bandar\s+(\d)\b/g, "andar$1")
      .split(/\s+/)
      .map(compactoBusca)
      .filter(Boolean);
    const encontra = (f) => palavrasContexto.some((p) => p.startsWith(f)) || (f.length >= 3 && contexto.includes(f));
    if (!fragmentos.length || !fragmentos.every(encontra)) return 0;
    return fragmentos.every((f) => palavras.some((p) => p.startsWith(f))) ? 60 : 40;
  },

  buscar(salas, consulta, limite = 8) {
    return (Array.isArray(salas) ? salas : [])
      .map((sala) => ({ sala, pontos: this.pontuarBusca(sala, consulta) }))
      .filter((r) => r.pontos > 0)
      .sort((a, b) => b.pontos - a.pontos || String(a.sala.sala).localeCompare(String(b.sala.sala), "pt-BR", { numeric: true }))
      .slice(0, limite)
      .map((r) => r.sala);
  },
};
