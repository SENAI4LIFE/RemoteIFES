const { test, expect, API_URL, injetarSessao, tokenDe } = require("../harness/fixtures");

// Weekly schedules exist only while the superadministrator enables them in Administração >
// Configurações; the schedule form then offers weekdays and lists the repetition.

const SALA = "A-107";

function comoSuperadmin() {
  return { Authorization: `Bearer ${tokenDe("superadmin")}` };
}

async function semanais(request, ativo) {
  const resp = await request.patch(`${API_URL}/admin/configuracoes`, { headers: comoSuperadmin(), data: { agendamentosSemanais: ativo } });
  expect((await resp.json()).ok).toBe(true);
}

async function limpar(request) {
  const lista = await (await request.get(`${API_URL}/agendamentos?sala=${SALA}`, { headers: comoSuperadmin() })).json();
  for (const ag of lista) await request.delete(`${API_URL}/agendamentos/${ag.id}`, { headers: comoSuperadmin() });
}

test.afterEach(async ({ request }) => {
  await limpar(request);
  await semanais(request, true);
});

test("the weekday choice appears only when weekly schedules are enabled, and a weekly schedule is listed by weekday", async ({ page, context, request }) => {
  await semanais(request, false);
  await injetarSessao(context, "superadmin");
  await page.goto("/#/agenda");
  await expect(page.locator("#screen-agenda")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#agendaSemanalRow")).toBeHidden();

  await semanais(request, true);
  await page.reload();
  await expect(page.locator("#screen-agenda")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#agendaSemanalRow")).toBeVisible();
  await page.selectOption("#agendaSala", SALA);
  await page.locator("#agendaHoraInicio").fill("06:00");
  await page.locator("#agendaHoraFim").fill("07:00");
  await page.locator('input[name="agendaModo"][value="reserva"]').check();
  await page.locator('input[name="agendaDia"][value="3"]').check();
  await page.locator('input[name="agendaDia"][value="1"]').check();
  await page.locator("#criarAgendaBtn").click();
  await expect(page.locator("#agendaList li .room-name").first()).toContainText("toda seg, qua · 06:00–07:00");
});

test("the superadministrator toggles weekly schedules in the settings and the choice persists", async ({ page, context, request }) => {
  await semanais(request, false);
  await injetarSessao(context, "superadmin");
  await page.goto("/#/admin/config");
  const caixa = page.locator("#cfgAgendamentosSemanais");
  await expect(caixa).toBeVisible({ timeout: 20_000 });
  await expect(caixa).not.toBeChecked();
  await caixa.check();
  await page.locator("#salvarConfigBtn").click();
  await expect(page.locator("#configSavedHint")).toBeVisible();
  await page.reload();
  await expect(page.locator("#cfgAgendamentosSemanais")).toBeChecked({ timeout: 20_000 });
});
