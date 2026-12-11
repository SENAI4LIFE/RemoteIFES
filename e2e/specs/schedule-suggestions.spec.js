const { test, expect, API_URL, injetarSessao, tokenDe } = require("../harness/fixtures");

const SALA = "A-109";
const JANELA = {
  sala: SALA, horaInicio: "00:00", horaFim: "23:59", temperatura: 24,
  modo: "ligar_intervalo", ligarInicio: "07:00", ligarFim: "09:00",
};

function autenticar(papel) {
  return { Authorization: `Bearer ${tokenDe(papel)}` };
}

async function semanais(request, ativo) {
  const resp = await request.patch(`${API_URL}/admin/configuracoes`, {
    headers: autenticar("superadmin"), data: { agendamentosSemanais: ativo },
  });
  expect((await resp.json()).ok).toBe(true);
}

test.beforeEach(async ({ request }) => {
  await semanais(request, true);
  const data = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const resposta = await request.post(`${API_URL}/agendamentos`, {
    headers: autenticar("admin"), data: { ...JANELA, data },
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
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers })).json();
  for (const ag of lista) await request.delete(`${API_URL}/agendamentos/${ag.id}`, { headers });
  await semanais(request, true);
});

test("uses a suggestion to fill the form and books it as a one-off with Agendar", async ({ page, context, request }) => {
  await injetarSessao(context, "admin");
  await page.goto("/#/agenda");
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
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") })).json();
  const ativos = lista.filter((ag) => ag.ativo);
  expect(ativos).toHaveLength(1);
  expect(ativos[0]).toMatchObject({ ...JANELA, diasSemana: [] });
});

test("Agendar from another room books the suggestion and shows that room's list", async ({ page, context, request }) => {
  await injetarSessao(context, "admin");
  await page.goto("/#/agenda/A-110");
  await expect(page.locator("#agendaSala")).toHaveValue("A-110");
  const sugestoes = page.locator("#agendaSugestoes");
  await sugestoes.getByRole("button", { name: "Agendar", exact: true }).click();
  await expect(page.locator("#agendaSala")).toHaveValue(SALA);
  await expect(page.locator("#agendaList li")).toHaveCount(2);
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") })).json();
  expect(lista.filter((ag) => ag.ativo)).toHaveLength(1);
});

test("a suggestion left on screen past midnight is refreshed instead of booked", async ({ page, context, request }) => {
  await page.clock.install();
  await injetarSessao(context, "admin");
  await page.goto("/#/agenda");
  const sugestoes = page.locator("#agendaSugestoes");
  await expect(sugestoes).toContainText("00:00–23:59");
  await page.clock.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
  const leitura = page.waitForResponse((resp) => new URL(resp.url()).pathname === "/agendamentos/recomendacoes");
  await sugestoes.getByRole("button", { name: "Agendar", exact: true }).click();
  expect((await leitura).ok()).toBe(true);
  await expect(page.getByText("Esta sugestão não vale mais")).toBeVisible();
  const dataAtualizada = await page.evaluate(() => Tempo.dataAtualBrasiliaISO());
  await expect(page.locator("#agendaData")).toHaveValue(dataAtualizada);
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") })).json();
  expect(lista.filter((ag) => ag.ativo)).toHaveLength(0);
});

test("fills weekly weekdays and books an elapsed weekly window with Agendar", async ({ page, context, request }) => {
  const resposta = await request.post(`${API_URL}/__e2e/agendamentos-historico`);
  expect(resposta.ok()).toBe(true);
  const { hoje } = await resposta.json();
  const meioDia = new Date(`${hoje}T12:00:00-03:00`);
  await page.clock.install({ time: meioDia });
  await injetarSessao(context, "admin");
  await page.goto(`/#/agenda/${SALA}`);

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

  await page.clock.setSystemTime(meioDia.getTime() + 24 * 60 * 60 * 1000);
  const leitura = page.waitForResponse((resp) => new URL(resp.url()).pathname === "/agendamentos/recomendacoes");
  await semanal.getByRole("button", { name: "Agendar", exact: true }).click();
  expect((await leitura).ok()).toBe(true);
  await expect(page.getByText("Esta sugestão não vale mais")).toBeVisible();
  await expect(page.locator("#agendaList li").filter({ hasText: titulo })).toHaveCount(0);

  await page.clock.setSystemTime(meioDia);
  await page.locator("#agendaData").fill(hoje);
  await semanal.getByRole("button", { name: "Agendar", exact: true }).click();
  await expect(page.locator("#agendaList li").filter({ hasText: titulo })).toBeVisible();
  await expect(semanal).toHaveCount(0);
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") })).json();
  expect(lista.filter((ag) => ag.ativo)).toMatchObject([
    { sala: SALA, data: hoje, horaInicio: "00:00", horaFim: "00:01", diasSemana: [1, 4] },
  ]);
});

test("reloads suggestions for the selected future date and lists the booking on that date", async ({ page, context, request }) => {
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const amanha = new Date(new Date(`${hoje}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  // On December 31 the real API only accepts today, so exercise the future choice from December 30 in the browser.
  const fimDoAno = hoje.endsWith("-12-31");
  const data = fimDoAno ? hoje : amanha;
  const dataInicial = fimDoAno ? `${hoje.slice(0, 4)}-12-30` : hoje;
  await page.clock.install({ time: new Date(`${dataInicial}T12:00:00-03:00`) });
  await injetarSessao(context, "admin");
  await page.goto(`/#/agenda/${SALA}`);
  const campoData = page.locator("#screen-agenda").getByLabel("Data", { exact: true });
  await expect(campoData).toBeEditable();
  await expect(campoData).toHaveValue(dataInicial);
  await expect(campoData).toHaveAttribute("min", dataInicial);
  await expect(campoData).toHaveAttribute("max", `${hoje.slice(0, 4)}-12-31`);

  const leitura = page.waitForResponse((resp) => {
    const url = new URL(resp.url());
    return url.pathname === "/agendamentos/recomendacoes" && url.searchParams.get("data") === data;
  });
  await campoData.fill(data);
  expect((await leitura).ok()).toBe(true);
  await page.locator("#agendaSugestoes").getByRole("button", { name: "Usar", exact: true }).click();
  await expect(campoData).toHaveValue(data);
  await page.locator("#criarAgendaBtn").click();
  const dataFormatada = data.split("-").reverse().join("/");
  await expect(page.locator("#agendaList li").filter({ hasText: dataFormatada }).getByRole("button", { name: "desativar" })).toBeVisible();

  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: autenticar("admin") })).json();
  expect(lista.filter((ag) => ag.ativo)).toMatchObject([{ ...JANELA, data, diasSemana: [] }]);
  await page.goto(`/#/grade/${SALA}/${data}`);
  await expect(page.locator("#gradeTabela")).toContainText(dataFormatada);
  await expect(page.locator("#gradeTabela .grade-cell-ligado")).toHaveCount(2);
});

test("reopening Agenda refreshes the Brasília bounds across 2099 and 2100", async ({ page, context }) => {
  await page.clock.install({ time: new Date("2100-01-01T02:59:00Z") });
  await injetarSessao(context, "admin");
  await page.goto("/#/agenda");
  const campoData = page.locator("#agendaData");
  await expect(campoData).toHaveValue("2099-12-31");
  await expect(campoData).toHaveAttribute("min", "2099-12-31");
  await expect(campoData).toHaveAttribute("max", "2099-12-31");
  await page.goto("/#/grade");
  await expect(page.locator("#screen-grade")).toBeVisible();
  await page.clock.setSystemTime(new Date("2100-01-01T03:00:00Z"));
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
