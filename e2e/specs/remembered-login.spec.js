const { test, expect, API_URL } = require("../harness/fixtures");

// The packaged app is detected by window.cordova on a localhost origin (js/config.js); the E2E web
// server runs on 127.0.0.1, so the same pages act as the Android app here.
async function comoAplicativo(context) {
  await context.addInitScript(() => {
    window.cordova = {};
  });
}

async function entrarNoAplicativo(page, { lembrar = true } = {}) {
  await page.goto("/");
  await expect(page.locator("#screen-portal")).toBeVisible({ timeout: 20_000 });
  await page.locator('.portal-option[data-tipo="normal"]').click();
  await expect(page.locator("#lembrarAparelhoLabel")).toBeVisible();
  await expect(page.locator("#lembrarAparelho")).toBeChecked();
  if (!lembrar) await page.locator("#lembrarAparelho").uncheck();
  await page.fill("#username", "e2e_readonly");
  await page.fill("#password", "e2e-readonly-123");
  await page.click("#loginForm button[type=submit]");
  await expect(page.locator("#mainApp")).toBeVisible({ timeout: 15_000 });
}

const lerLocal = (page) => page.evaluate(() => ({
  token: localStorage.getItem("remoteifes_token"),
  lembrado: localStorage.getItem("remoteifes_acesso_lembrado"),
}));

test("the browser does not offer to remember the device", async ({ appPage }) => {
  await appPage.locator('.portal-option[data-tipo="normal"]').click();
  await expect(appPage.locator("#screen-login")).toBeVisible();
  await expect(appPage.locator("#lembrarAparelhoLabel")).toBeHidden();
});

test("the app reopens a session ended on the server without asking for the password", async ({ page, context, request }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page);
  const antes = await lerLocal(page);
  expect(antes.lembrado).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);

  // Same effect as a server restart or the 12 h limit: the session token stops working.
  const saida = await request.post(`${API_URL}/logout`, { headers: { Authorization: `Bearer ${antes.token}` } });
  expect(saida.status()).toBe(200);

  await page.reload();
  await expect(page.locator("#mainApp")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#screen-login")).toBeHidden();
  const depois = await lerLocal(page);
  expect(depois.token).not.toBe(antes.token);
  expect(depois.lembrado).not.toBe(antes.lembrado);
});

test("a session refused while the profile request is in flight still falls back to the remembered access", async ({ page, context, request }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page);
  const antes = await lerLocal(page);
  // The status WebSocket opens with the still valid token; the session ends on the server only when
  // the profile request is already on its way, so its 401 (or the socket's 4001) clears the token
  // in the middle of the restoration.
  let encerrou = false;
  await page.route("**/me", async (rota) => {
    if (!encerrou) {
      encerrou = true;
      await request.post(`${API_URL}/logout`, { headers: { Authorization: `Bearer ${antes.token}` } });
    }
    await rota.continue();
  });
  await page.reload();
  await expect(page.locator("#mainApp")).toBeVisible({ timeout: 20_000 });
  expect(encerrou).toBe(true);
  expect((await lerLocal(page)).token).not.toBe(antes.token);
});

test("after inactivity the app waits for the user, then enters without the password", async ({ page, context }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page);
  const antes = await lerLocal(page);
  await page.evaluate(() => {
    IdleTimer.prazoServidorMs = IdleTimer._agoraServidor() + 30000;
    IdleTimer._checar();
  });
  await expect(page.locator("#idleModal")).toBeHidden();
  let renovacoes = 0;
  page.on("request", (pedido) => { if (pedido.url().endsWith("/login/lembrado")) renovacoes += 1; });
  await page.evaluate(() => {
    IdleTimer.ultimaAtividadeMs = Date.now() - 120000;
    IdleTimer.prazoServidorMs = IdleTimer._agoraServidor() - 1;
    IdleTimer._checar();
  });
  await expect(page.locator("#screen-portal")).toBeVisible();
  await page.waitForTimeout(1000);
  expect(renovacoes, "crossing the idle deadline alone does not renew").toBe(0);
  expect((await lerLocal(page)).lembrado).toBe(antes.lembrado);

  await page.mouse.click(5, 5);
  await expect(page.locator("#mainApp")).toBeVisible({ timeout: 15_000 });
  expect(renovacoes).toBe(1);
  expect((await lerLocal(page)).token).not.toBe(antes.token);
});

test("reaching the absolute session limit while in use renews in place", async ({ page, context }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page);
  const antes = await lerLocal(page);
  await page.evaluate(() => {
    IdleTimer.ultimaAtividadeMs = Date.now();
    IdleTimer.prazoServidorMs = IdleTimer._agoraServidor() - 1;
    IdleTimer._checar();
  });
  await expect.poll(async () => (await lerLocal(page)).token).not.toBe(antes.token);
  await expect(page.locator("#mainApp")).toBeVisible();
  await expect(page.locator("#screen-portal")).toBeHidden();
});

test("a manual logout forgets the device here and on the server", async ({ page, context, request }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page);
  const { lembrado } = await lerLocal(page);
  await page.locator("#accountMenuBtn").click();
  await page.locator('[data-account-action="logout"]').click();
  await expect(page.locator("#screen-portal")).toBeVisible();
  expect(await lerLocal(page)).toEqual({ token: null, lembrado: null });

  await expect.poll(async () => (await request.post(`${API_URL}/login/lembrado`, { data: { acessoLembrado: lembrado } })).status()).toBe(401);
  await page.reload();
  await expect(page.locator("#screen-portal")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#mainApp")).toBeHidden();
});

test("unchecking the option logs in without remembering the device", async ({ page, context }) => {
  await comoAplicativo(context);
  await entrarNoAplicativo(page, { lembrar: false });
  expect((await lerLocal(page)).lembrado).toBeNull();
  await page.evaluate(() => {
    IdleTimer.prazoServidorMs = IdleTimer._agoraServidor() - 1;
    IdleTimer._checar();
  });
  await expect(page.locator("#screen-login")).toBeVisible();
});
