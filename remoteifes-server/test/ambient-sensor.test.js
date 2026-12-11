process.env.REMOTEIFES_DB_PATH = ":memory:";
process.env.NODE_ENV = "test";

const http = require("http");
const test = require("node:test");
const assert = require("node:assert/strict");
const WebSocket = require("ws");

const db = require("../src/config/database");
const app = require("../src/app");
const statusHub = require("../src/services/statusHub");
const deviceHub = require("../src/services/deviceHub");
const salasService = require("../src/services/salasService");

// Firmware 4.7.0 reports the ambient humidity and which sensor answered (AHT10 on I2C, DHT11
// fallback, or none) both over the device socket and in the HTTP heartbeat. The server keeps the
// last humidity and sensor per room, exposes humidity to the virtual remote and the sensor to the
// superadministrator, and clears a stale humidity when the board says no sensor answers.

let server;
let baseUrl;
let wsUrl;
const abertos = new Set();
const USUARIO = { id: 1, usuario: "superadmin", isAdmin: true, podeControlar: true, nivel: 3 };

function sala(codigo, mac) {
  db.prepare("INSERT INTO salas (sala, nome, bloco, andar, mac, temperaturaAlvo, irProtocolo) VALUES (?, ?, 'A', 1, ?, 23, 16)").run(codigo, codigo, mac);
}

function linha(codigo) {
  return { ...db.prepare("SELECT temperatura, umidade, sensor FROM salas WHERE sala = ?").get(codigo) };
}

async function ate(condicao, limiteMs = 3000) {
  const inicio = Date.now();
  while (!condicao() && Date.now() - inicio < limiteMs) await new Promise((r) => setTimeout(r, 10));
  return condicao();
}

function heartbeat(corpo) {
  return fetch(`${baseUrl}/dispositivo/heartbeat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

test.before(async () => {
  server = http.createServer(app);
  statusHub.iniciar(server);
  deviceHub.iniciar(server);
  await new Promise((r) => server.listen(0, r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  wsUrl = `${baseUrl.replace("http", "ws")}/ws/dispositivo`;
});

test.after(async () => {
  for (const ws of abertos) {
    try { ws.terminate(); } catch (erro) {}
  }
  deviceHub.encerrar();
  statusHub.encerrar();
  await new Promise((r) => server.close(r));
  db.close();
});

test("the salas table gains nullable humidity and sensor columns", () => {
  const colunas = Object.fromEntries(db.prepare("PRAGMA table_info(salas)").all().map((c) => [c.name, c]));
  assert.equal(colunas.umidade.type, "REAL");
  assert.equal(colunas.umidade.notnull, 0);
  assert.equal(colunas.sensor.type, "TEXT");
  assert.equal(colunas.sensor.notnull, 0);
});

test("the HTTP heartbeat stores humidity and sensor, and the status exposes the humidity", async () => {
  sala("AS-1", "AA:BB:CC:A5:00:01");
  const r = await heartbeat({ sala: "AS-1", mac: "AA:BB:CC:A5:00:01", temperatura: 25.5, umidade: 61.2, sensor: "aht10" });
  assert.equal(r.status, 200);
  assert.deepEqual(linha("AS-1"), { temperatura: 25.5, umidade: 61.2, sensor: "aht10" });
  assert.equal(salasService.statusCompleto("AS-1", USUARIO).umidade, 61.2);
});

test("the HTTP heartbeat refuses humidity out of 0-100 % and unknown sensors", async () => {
  sala("AS-2", "AA:BB:CC:A5:00:02");
  for (const umidade of [-1, 100.5, "50", null]) {
    const r = await heartbeat({ sala: "AS-2", mac: "AA:BB:CC:A5:00:02", umidade });
    assert.equal(r.status, 400, `umidade ${JSON.stringify(umidade)}`);
  }
  for (const sensor of ["bme280", "", 1]) {
    const r = await heartbeat({ sala: "AS-2", mac: "AA:BB:CC:A5:00:02", sensor });
    assert.equal(r.status, 400, `sensor ${JSON.stringify(sensor)}`);
  }
  assert.equal(linha("AS-2").umidade, null);
  assert.equal(linha("AS-2").sensor, null);
  for (const umidade of [0, 100]) {
    assert.equal((await heartbeat({ sala: "AS-2", mac: "AA:BB:CC:A5:00:02", umidade })).status, 200, `limite ${umidade}`);
  }
});

test("a board that reports no sensor clears the stale humidity; a firmware that names no sensor keeps it", () => {
  sala("AS-3", "AA:BB:CC:A5:00:03");
  salasService.marcarOnline("AS-3", { temperatura: 24, umidade: 50, sensor: "dht11" }, "AA:BB:CC:A5:00:03", null);
  salasService.marcarOnline("AS-3", { temperatura: 24.5 }, "AA:BB:CC:A5:00:03", null);
  assert.deepEqual(linha("AS-3"), { temperatura: 24.5, umidade: 50, sensor: "dht11" }, "older firmware leaves both columns as they were");
  salasService.marcarOnline("AS-3", { sensor: "nenhum" }, "AA:BB:CC:A5:00:03", null);
  assert.deepEqual(linha("AS-3"), { temperatura: 24.5, umidade: null, sensor: "nenhum" });
  assert.equal(salasService.statusCompleto("AS-3", USUARIO).umidade, null);
  salasService.marcarOnline("AS-3", { umidade: 48, sensor: "bogus" }, "AA:BB:CC:A5:00:03", null);
  assert.deepEqual(linha("AS-3"), { temperatura: 24.5, umidade: 48, sensor: "nenhum" }, "an unknown sensor name is ignored");
  salasService.marcarOnline("AS-3", { umidade: 47, sensor: "nenhum" }, "AA:BB:CC:A5:00:03", null);
  assert.equal(linha("AS-3").umidade, null, "humidity reported together with no sensor is not trusted");
});

test("registering another board for the room drops the previous board's humidity and sensor", () => {
  sala("AS-5", "AA:BB:CC:A5:00:05");
  salasService.marcarOnline("AS-5", { umidade: 52, sensor: "aht10" }, "AA:BB:CC:A5:00:05", null);
  salasService.cadastrarMac("AS-5", "AA:BB:CC:A5:00:05");
  assert.deepEqual(linha("AS-5"), { temperatura: 24, umidade: 52, sensor: "aht10" }, "the same MAC keeps the readings");
  salasService.cadastrarMac("AS-5", "AA:BB:CC:A5:00:55");
  assert.deepEqual(linha("AS-5"), { temperatura: 24, umidade: null, sensor: null });
});

test("socket telemetry carries humidity and sensor to the room and to the technical view", async () => {
  sala("AS-4", "AA:BB:CC:A5:00:04");
  const ws = new WebSocket(wsUrl, { headers: { "x-device-sala": "AS-4", "x-device-mac": "AA:BB:CC:A5:00:04" } });
  abertos.add(ws);
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  ws.send(JSON.stringify({ tipo: "telemetria", temp: 26.1, hum: 57, sensor: "aht10", rssi: -60, modo: "operation", ligado: false }));
  assert.ok(await ate(() => linha("AS-4").umidade === 57), "humidity stored");
  assert.equal(linha("AS-4").sensor, "aht10");
  const telemetria = deviceHub.estadoPublico("AS-4").ultimaTelemetria;
  assert.equal(telemetria.hum, 57);
  assert.equal(telemetria.sensor, "aht10");

  ws.send(JSON.stringify({ tipo: "telemetria", temp: 26.1, hum: 140, sensor: "outro", rssi: -60, modo: "operation", ligado: false }));
  assert.ok(await ate(() => deviceHub.estadoPublico("AS-4").ultimaTelemetria.hum === null), "invalid humidity is dropped");
  assert.equal(deviceHub.estadoPublico("AS-4").ultimaTelemetria.sensor, null);
  assert.deepEqual(linha("AS-4"), { temperatura: 26.1, umidade: 57, sensor: "aht10" }, "invalid values never overwrite the stored ones");
});
