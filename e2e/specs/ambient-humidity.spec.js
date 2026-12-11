const { test, expect, irParaSala } = require("../harness/fixtures");

// The board's ambient sensor reports temperature and humidity; the virtual remote shows both to
// every role, without naming the sensor.

test("the virtual remote shows the room's humidity next to its temperature", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  await irParaSala(page, "A-108");
  await expect(page.locator("#tempValue")).toHaveText(/^\d+\.\d °C · 55 %$/, { timeout: 20_000 });
});

test("a room without humidity readings shows the temperature alone", async ({ page, sessaoComo }) => {
  await sessaoComo("user");
  await irParaSala(page, "A-107");
  await expect(page.locator("#tempValue")).toHaveText(/^(\d+\.\d|—) °C$/, { timeout: 15_000 });
});
