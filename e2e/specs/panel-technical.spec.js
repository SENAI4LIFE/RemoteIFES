const { test, expect, irParaSala } = require("../harness/fixtures");

// The superadministrator sees, under the virtual remote, how the room's board reaches the server:
// signal strength to the access point with a quality label, link type, firmware and diagnostics.
// Other roles never see the section.

test("the superadministrator opens the technical details with the board's Wi-Fi signal", async ({ page, sessaoComo }) => {
  await sessaoComo("superadmin");
  await irParaSala(page, "A-108");
  const secao = page.locator("#panelTecnico");
  await expect(secao).toBeVisible();
  await secao.locator("summary").click();
  await expect(page.locator("#panelTecnicoSinalTexto")).toHaveText("Sinal Wi-Fi até o ponto de acesso: -58 dBm (bom)", { timeout: 15_000 });
  await expect(page.locator("#panelTecnicoSinal")).toHaveAttribute("data-barras", "3");
  const lista = page.locator("#panelTecnicoLista");
  await expect(lista).toContainText("Wi-Fi direto");
  await expect(lista).toContainText("Motivo do último reinício");
  await expect(lista).toContainText("poweron");
  await expect(lista).toContainText("Ligada há");
  await expect(lista).toContainText("Protocolo IR");
  await expect(lista).toContainText("Sensor ambiente");
  await expect(lista).toContainText("AHT10 (I2C)");
});

test("logging out clears the board's technical details from the page", async ({ page, sessaoComo }) => {
  await sessaoComo("superadmin");
  await irParaSala(page, "A-108");
  await page.locator("#panelTecnico summary").click();
  await expect(page.locator("#panelTecnicoLista")).toContainText("Endereço IP", { timeout: 15_000 });
  // The shared test session token must stay valid for the next tests: the server logout is stubbed.
  await page.route("**/logout", (route) => route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' }));
  await page.evaluate(() => document.getElementById("logoutBtn").click());
  await expect(page.locator("#mainApp")).toBeHidden();
  await expect(page.locator("#panelTecnicoLista")).toBeEmpty();
  await expect(page.locator("#panelTecnicoSinalTexto")).toHaveText("");
  expect(await page.locator("#panelTecnico").evaluate((el) => el.open)).toBe(false);
});

test("an offline room shows the board as disconnected and no signal", async ({ page, sessaoComo }) => {
  await sessaoComo("superadmin");
  await irParaSala(page, "A-107");
  await page.locator("#panelTecnico summary").click();
  await expect(page.locator("#panelTecnicoLista")).toContainText("desconectado", { timeout: 15_000 });
  await expect(page.locator("#panelTecnicoSinal")).toBeHidden();
});

for (const papel of ["user", "admin"]) {
  test(`the technical details are hidden from the ${papel} role`, async ({ page, sessaoComo }) => {
    await sessaoComo(papel);
    await irParaSala(page, "A-108");
    await expect(page.locator("#conexaoValue")).toHaveText("online", { timeout: 15_000 });
    await expect(page.locator("#panelTecnico")).toBeHidden();
  });
}
