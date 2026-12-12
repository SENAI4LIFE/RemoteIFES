const { test: base, expect, API_URL, injetarSessao, sessaoIsolada, tokenDe } = require("../harness/fixtures");
const { deslocarDataISO } = require("../../remoteifes-server/src/utils/tempo");

const SALA = "A-109";
const JANELA = {
  sala: SALA, horaInicio: "00:00", horaFim: "23:59", temperatura: 24,
  modo: "ligar_intervalo", ligarInicio: "07:00", ligarFim: "09:00",
};

const test = base.extend({
  calendario: async ({ request }, use) => {
    const resposta = await request.get(`${API_URL}/__e2e/agendamentos-relogio`);
    expect(resposta.ok()).toBe(true);
    const { hoje, instante } = await resposta.json();
    const antesDaMeiaNoite = new Date(instante);
    const depoisDaMeiaNoite = new Date(antesDaMeiaNoite.getTime() + 150_000);
    const amanha = deslocarDataISO(hoje, 1);
    const fimDoAno = hoje.endsWith("-12-31");
    const headers = { "x-e2e-relogio-sugestoes": antesDaMeiaNoite.toISOString() };
    await use({ hoje, amanha, fimDoAno, antesDaMeiaNoite, depoisDaMeiaNoite, headers });
  },
});

function autenticar(papel) {
  return { Authorization: `Bearer ${tokenDe(papel)}` };
}

async function semanais(request, ativo) {
  const resp = await request.patch(`${API_URL}/admin/configuracoes`, {
    headers: autenticar("superadmin"), data: { agendamentosSemanais: ativo },
  });
  expect((await resp.json()).ok).toBe(true);
}

async function abrirAgenda(page, context, { antesDaMeiaNoite, instante = antesDaMeiaNoite, headers }, sala = "") {
  if (headers) {
    await page.route(`${API_URL}/agendamentos/recomendacoes?*`, (rota) => rota.continue({
      headers: { ...rota.request().headers(), ...headers },
    }));
  }
  await page.clock.setFixedTime(instante);
  await sessaoIsolada(context, "admin");
  await page.goto(sala ? `/#/agenda/${sala}` : "/#/agenda");
}

async function agendamentosDaSala(request) {
  const resposta = await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") });
  expect(resposta.ok()).toBe(true);
  return resposta.json();
}

async function agendarAposMeiaNoite(page, sugestao, calendario) {
  const { amanha, fimDoAno, depoisDaMeiaNoite } = calendario;
  await page.clock.setFixedTime(depoisDaMeiaNoite);
  const leitura = page.waitForResponse((resp) => {
    const url = new URL(resp.url());
    return url.pathname === "/agendamentos/recomendacoes" && url.searchParams.get("data") === amanha;
  });
  await sugestao.getByRole("button", { name: "Agendar", exact: true }).click();
  const resposta = await leitura;
  expect(resposta.status()).toBe(fimDoAno ? 400 : 200);
  if (fimDoAno) {
    expect(await resposta.json()).toMatchObject({ ok: false, erro: expect.stringContaining("31/12/") });
    await expect(page.locator("#agendaSugestoes")).toBeHidden();
  }
  await expect(page.getByText("Esta sugestão não vale mais")).toBeVisible();
  const campoData = page.locator("#agendaData");
  await expect(campoData).toHaveValue(amanha);
  await expect(campoData).toHaveAttribute("min", amanha);
  await expect(campoData).toHaveAttribute("max", `${amanha.slice(0, 4)}-12-31`);
}

test.beforeEach(async ({ request, calendario: { hoje } }) => {
  await semanais(request, true);
  const resposta = await request.post(`${API_URL}/agendamentos`, {
    headers: autenticar("admin"), data: { ...JANELA, data: hoje },
  });
  const criado = await resposta.json();
  expect(criado.ok, criado.erro).toBe(true);
  const suspenso = await request.patch(`${API_URL}/agendamentos/${criado.agendamento.id}`, {
    headers: autenticar("admin"), data: { ativo: false },
  });
  expect((await suspenso.json()).ok).toBe(true);
});

test.afterEach(async ({ request }) => {
  const headers = autenticar("admin");
  const lista = await agendamentosDaSala(request);
  for (const ag of lista) await request.delete(`${API_URL}/agendamentos/${ag.id}`, { headers });
  await semanais(request, true);
});

test("uses a suggestion to fill the form and books it as a one-off with Agendar", async ({ page, context, request, calendario }) => {
  await abrirAgenda(page, context, calendario);
  const sugestoes = page.locator("#agendaSugestoes");
  await expect(sugestoes.getByRole("heading", { name: "Sugestões para você" })).toBeVisible();
  await expect(sugestoes).toContainText("00:00–23:59");
  await expect(sugestoes).toContainText("24°C");
  await expect(sugestoes).toContainText("Repetir o último agendamento");

  const dia = page.locator('input[name="agendaDia"][value="1"]');
  await dia.check();
  await sugestoes.getByRole("button", { name: "Usar", exact: true }).click();
  await expect(page.locator("#agendaSala")).toHaveValue(SALA);
  await expect(page.locator("#agendaHoraInicio")).toHaveValue(JANELA.horaInicio);
  await expect(page.locator("#agendaHoraFim")).toHaveValue(JANELA.horaFim);
  await expect(page.locator("#agendaTemperatura")).toHaveValue(String(JANELA.temperatura));
  await expect(page.locator('input[name="agendaModo"][value="ligar_intervalo"]')).toBeChecked();
  await expect(page.locator("#agendaLigarInicio")).toHaveValue(JANELA.ligarInicio);
  await expect(page.locator("#agendaLigarFim")).toHaveValue(JANELA.ligarFim);
  await expect(dia).not.toBeChecked();
  await expect(page.locator("#agendaTemperaturaLimites")).toContainText("Limite efetivo desta sala");
  const { desligamentoDiario: corte } = await (await request.get(`${API_URL}/agendamentos/opcoes`, { headers: autenticar("admin") })).json();
  const corteVale = Boolean(corte?.ativo && (corte.escopo === "todas" || (corte.salas || []).includes(SALA)));
  await expect(page.locator("#agendaCorteHint")).toBeVisible({ visible: corteVale });
  await expect(page.locator("#agendaList li")).toHaveCount(1);

  await dia.check();
  await sugestoes.getByRole("button", { name: "Agendar", exact: true }).click();
  await expect(sugestoes).toBeHidden();
  await expect(page.locator("#agendaList li")).toHaveCount(2);
  const lista = await agendamentosDaSala(request);
  const ativos = lista.filter((ag) => ag.ativo);
  expect(ativos).toHaveLength(1);
  expect(ativos[0]).toMatchObject({ ...JANELA, diasSemana: [] });
});

test("Agendar from another room books the suggestion and shows that room's list", async ({ page, context, request, calendario }) => {
  await abrirAgenda(page, context, calendario, "A-110");
  await expect(page.locator("#agendaSala")).toHaveValue("A-110");
  const sugestoes = page.locator("#agendaSugestoes");
  await sugestoes.getByRole("button", { name: "Agendar", exact: true }).click();
  await expect(page.locator("#agendaSala")).toHaveValue(SALA);
  await expect(page.locator("#agendaList li")).toHaveCount(2);
  const lista = await agendamentosDaSala(request);
  expect(lista.filter((ag) => ag.ativo)).toHaveLength(1);
});

test("a suggestion left on screen past midnight is refreshed instead of booked", async ({ page, context, request, calendario }) => {
  await abrirAgenda(page, context, calendario);
  const sugestoes = page.locator("#agendaSugestoes");
  await expect(sugestoes).toContainText("00:00–23:59");
  const lista = await agendamentosDaSala(request);
  await agendarAposMeiaNoite(page, sugestoes, calendario);
  if (!calendario.fimDoAno) await expect(sugestoes.getByRole("button", { name: "Agendar", exact: true })).toBeVisible();
  expect(await agendamentosDaSala(request)).toEqual(lista);
});

test("fills weekly weekdays and books an elapsed weekly window with Agendar", async ({ page, context, request, calendario }) => {
  const resposta = await request.post(`${API_URL}/__e2e/agendamentos-historico`, { headers: calendario.headers });
  expect(resposta.ok()).toBe(true);
  const { hoje, antesDaMeiaNoite } = calendario;
  await abrirAgenda(page, context, calendario, SALA);

  const titulo = `${SALA} · toda seg, qui · 00:00–00:01`;
  const semanal = page.locator("#agendaSugestoes li").filter({ hasText: titulo });
  await expect(semanal).toContainText("Você costuma reservar às segundas e às quintas toda semana");
  await page.locator('input[name="agendaDia"][value="2"]').check();
  await semanal.getByRole("button", { name: "Usar", exact: true }).click();
  await expect(page.locator("#agendaSemanalRow")).toBeVisible();
  await expect(page.locator("#agendaData")).toHaveValue(hoje);
  await expect(page.locator("#agendaHoraInicio")).toHaveValue("00:00");
  await expect(page.locator("#agendaHoraFim")).toHaveValue("00:01");
  await expect(page.locator('input[name="agendaDia"][value="1"]')).toBeChecked();
  await expect(page.locator('input[name="agendaDia"][value="4"]')).toBeChecked();
  await expect(page.locator('input[name="agendaDia"]:checked')).toHaveCount(2);

  const listaAntes = await agendamentosDaSala(request);
  await agendarAposMeiaNoite(page, semanal, calendario);
  if (!calendario.fimDoAno) await expect(semanal).toBeVisible();
  await expect(page.locator("#agendaList li").filter({ hasText: titulo })).toHaveCount(0);
  expect(await agendamentosDaSala(request)).toEqual(listaAntes);

  await page.clock.setFixedTime(antesDaMeiaNoite);
  await page.locator("#agendaData").fill(hoje);
  await semanal.getByRole("button", { name: "Agendar", exact: true }).click();
  await expect(page.locator("#agendaList li").filter({ hasText: titulo })).toBeVisible();
  await expect(semanal).toHaveCount(0);
  const lista = await agendamentosDaSala(request);
  expect(lista.filter((ag) => ag.ativo)).toMatchObject([
    { sala: SALA, data: hoje, horaInicio: "00:00", horaFim: "00:01", diasSemana: [1, 4] },
  ]);
});

test("reloads suggestions for the selected future date and lists the booking on that date", async ({ page, context, request, calendario }) => {
  const { hoje, amanha, fimDoAno, antesDaMeiaNoite } = calendario;
  const data = fimDoAno ? hoje : amanha;
  // On December 31, select today's server date from December 30 in the browser.
  const dataInicial = fimDoAno ? deslocarDataISO(hoje, -1) : hoje;
  const instante = fimDoAno ? new Date(antesDaMeiaNoite.getTime() - 86_400_000) : antesDaMeiaNoite;
  await abrirAgenda(page, context, { ...calendario, instante }, SALA);
  const campoData = page.locator("#screen-agenda").getByLabel("Data", { exact: true });
  await expect(campoData).toBeEditable();
  await expect(campoData).toHaveValue(dataInicial);
  await expect(campoData).toHaveAttribute("min", dataInicial);
  await expect(campoData).toHaveAttribute("max", `${hoje.slice(0, 4)}-12-31`);
  const sugestoes = page.locator("#agendaSugestoes");
  if (fimDoAno) {
    await campoData.fill(amanha);
    expect(await campoData.evaluate((campo) => campo.validity.rangeOverflow)).toBe(true);
    await expect(sugestoes).toBeHidden();
  } else {
    await expect(sugestoes).toBeVisible();
  }

  const leitura = page.waitForResponse((resp) => {
    const url = new URL(resp.url());
    return url.pathname === "/agendamentos/recomendacoes" && url.searchParams.get("data") === data;
  });
  await campoData.fill(data);
  expect((await leitura).ok()).toBe(true);
  await sugestoes.getByRole("button", { name: "Usar", exact: true }).click();
  await expect(campoData).toHaveValue(data);
  await page.locator("#criarAgendaBtn").click();
  const dataFormatada = data.split("-").reverse().join("/");
  await expect(page.locator("#agendaList li").filter({ hasText: dataFormatada }).getByRole("button", { name: "desativar" })).toBeVisible();

  const lista = await agendamentosDaSala(request);
  expect(lista.filter((ag) => ag.ativo)).toMatchObject([{ ...JANELA, data, diasSemana: [] }]);
  await page.goto(`/#/grade/${SALA}/${data}`);
  await expect(page.locator("#gradeTabela")).toContainText(dataFormatada);
  await expect(page.locator("#gradeTabela .grade-cell-ligado")).toHaveCount(2);
});

test("reopening Agenda refreshes the Brasília bounds across 2099 and 2100", async ({ page, context }) => {
  await abrirAgenda(page, context, { instante: new Date("2099-12-31T23:59:00-03:00") });
  const campoData = page.locator("#agendaData");
  await expect(campoData).toHaveValue("2099-12-31");
  await expect(campoData).toHaveAttribute("min", "2099-12-31");
  await expect(campoData).toHaveAttribute("max", "2099-12-31");
  await page.goto("/#/grade");
  await expect(page.locator("#screen-grade")).toBeVisible();
  await page.clock.setFixedTime(new Date("2100-01-01T00:00:30-03:00"));
  await page.goto("/#/agenda");
  await expect(campoData).toHaveValue("2100-01-01");
  await expect(campoData).toHaveAttribute("min", "2100-01-01");
  await expect(campoData).toHaveAttribute("max", "2100-12-31");
});

test("hides suggestions after loading for an administrator without personal history", async ({ page, context }) => {
  await injetarSessao(context, "superadmin");
  const leitura = page.waitForResponse((resp) => new URL(resp.url()).pathname === "/agendamentos/recomendacoes");
  await page.goto("/#/agenda");
  await expect(page.locator("#screen-agenda")).toBeVisible();
  expect(await (await leitura).json()).toEqual({ ok: true, historico: 0, sugestoes: [] });
  await expect(page.locator("#agendaSugestoes")).toBeHidden();
});
