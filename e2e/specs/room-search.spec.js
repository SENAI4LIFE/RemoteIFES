const { test, expect, injetarSessao, semRolagemHorizontal } = require("../harness/fixtures");

// Room search on the room-selection screens (cards, list and floor plan): a code, a bare number or
// part of the name lists matching rooms, and choosing one opens its panel.

async function abrirSalas(page) {
  await page.locator('.tab-btn[data-tab="salas"]').click();
  await expect(page.locator("#screen-simple")).toBeVisible();
}

test("a regular user finds a room by number and opens it with Enter", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  await abrirSalas(page);
  const busca = page.locator("#screen-simple .room-search-input");
  await busca.fill("308");
  const opcoes = page.locator("#screen-simple .room-search-list [role=option]");
  await expect(opcoes.first()).toContainText("B-308 · SALA DE CONVIVÊNCIA DOS SERVIDORES");
  await expect(opcoes.first()).toContainText("Bloco B, 3º andar");
  await expect(busca).toHaveAttribute("aria-expanded", "true");
  await busca.press("Enter");
  await expect(page.locator("#screen-panel")).toBeVisible();
  await expect(page.locator("#panelRoomName")).toContainText("B-308");
});

test("code variants, accents and words all match, and arrows choose among suggestions", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  await abrirSalas(page);
  const busca = page.locator("#screen-simple .room-search-input");
  const primeira = page.locator("#screen-simple .room-search-list [role=option]").first();
  for (const termo of ["b308", "B 308", "convivencia"]) {
    await busca.fill(termo);
    await expect(primeira).toHaveAttribute("data-sala", "B-308");
  }
  await busca.fill("laboratorio informatica");
  const opcoes = page.locator("#screen-simple .room-search-list [role=option]");
  await expect(opcoes).not.toHaveCount(0);
  await busca.press("ArrowDown");
  await expect(opcoes.nth(1)).toHaveAttribute("aria-selected", "true");
  const escolhida = await opcoes.nth(1).getAttribute("data-sala");
  await busca.press("Enter");
  await expect(page.locator("#panelRoomName")).toContainText(escolhida);

  await abrirSalas(page);
  await busca.fill("sala que nao existe");
  await expect(page.locator("#screen-simple .room-search-vazio")).toHaveText("Nenhuma sala encontrada.");
  await busca.press("Escape");
});

test("the search is also on the list and floor plan screens and a tap opens the room", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  await abrirSalas(page);
  await page.locator("#simpleListBtn").click();
  await expect(page.locator("#screen-location .room-search-input")).toBeVisible();
  await page.locator("#locationSimpleBtn").click();
  await page.locator("#simpleFloorplanBtn").click();
  const busca = page.locator("#screen-floorplan .room-search-input");
  await expect(busca).toBeVisible();
  await busca.fill("a-108");
  await page.locator('#screen-floorplan .room-search-list [data-sala="A-108"]').click();
  await expect(page.locator("#panelRoomName")).toContainText("A-108");
});

test("the suggestions fit a phone without horizontal scroll", async ({ page, sessaoComo }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await sessaoComo("user");
  await abrirSalas(page);
  await page.locator("#screen-simple .room-search-input").fill("laboratório");
  const lista = page.locator("#screen-simple .room-search-list");
  await expect(lista).toBeVisible();
  expect((await lista.boundingBox()).x + (await lista.boundingBox()).width).toBeLessThanOrEqual(360);
  expect(await semRolagemHorizontal(page)).toBe(true);
});

test("the administrator's room registration filter accepts the same code variants", async ({ page, context }) => {
  await injetarSessao(context, "superadmin");
  await page.goto("/#/admin/macs");
  await expect(page.locator("#macCard-B-308")).toBeVisible({ timeout: 20_000 });
  await page.locator("#macsSearchInput").fill("b308");
  await expect(page.locator("#macCard-B-308")).toBeVisible();
  await expect(page.locator("#macCard-B-309")).toBeHidden();
});

test("a code typed exactly as written ranks above another code with the same characters", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  const ordem = await page.evaluate(() => {
    const salas = [
      { sala: "B-206", nome: "Sala Técnica", bloco: "B", andar: 2 },
      { sala: "B206", nome: "Sala B06", bloco: "B", andar: 2 },
    ];
    return {
      semHifen: RoomsData.buscar(salas, "B206").map((s) => s.sala),
      comHifen: RoomsData.buscar(salas, "b-206").map((s) => s.sala),
    };
  });
  expect(ordem.semHifen).toEqual(["B206", "B-206"]);
  expect(ordem.comHifen).toEqual(["B-206", "B206"]);
});
