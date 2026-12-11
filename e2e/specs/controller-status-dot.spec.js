const { test, expect, irParaSala, API_URL, tokenDe } = require("../harness/fixtures");

// The virtual remote shows one discreet dot for the controller: green online, red offline, amber
// when the board is online but the room has no IR protocol, worded without technical terms.

async function definirProtocolo(request, protocolo) {
  const resp = await request.post(`${API_URL}/admin/esp32/A-108/protocolo-ir`, {
    headers: { Authorization: `Bearer ${tokenDe("superadmin")}` },
    data: { protocolo },
  });
  expect((await resp.json()).ok).toBe(true);
}

test.afterEach(async ({ request }) => {
  await definirProtocolo(request, 15);
});

test("the controller dot is green online, amber without a protocol and red offline", async ({ page, sessaoComo, request }) => {
  await sessaoComo("user");
  await irParaSala(page, "A-108");
  const conexao = page.locator(".ac-remote-conn");
  await expect(page.locator("#conexaoValue")).toHaveText("online", { timeout: 15_000 });
  await expect(conexao).toHaveAttribute("data-estado", "online");
  const corOnline = await page.locator(".ac-remote-conn-dot").evaluate((el) => getComputedStyle(el).backgroundColor);

  await definirProtocolo(request, null);
  await irParaSala(page, "A-107");
  await irParaSala(page, "A-108");
  await expect(page.locator("#conexaoValue")).toHaveText("não configurado", { timeout: 15_000 });
  await expect(conexao).toHaveAttribute("data-estado", "sem-protocolo");
  await expect(conexao).toHaveAttribute("title", /ainda não foi configurado para o modelo deste ar-condicionado/);
  await expect(conexao).not.toHaveAttribute("title", /protocolo/i);
  const corSemProtocolo = await page.locator(".ac-remote-conn-dot").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(corSemProtocolo).not.toBe(corOnline);

  await irParaSala(page, "A-107");
  await expect(page.locator("#conexaoValue")).toHaveText("offline", { timeout: 15_000 });
  await expect(conexao).toHaveAttribute("data-estado", "offline");
  const corOffline = await page.locator(".ac-remote-conn-dot").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(new Set([corOnline, corSemProtocolo, corOffline]).size).toBe(3);
});
