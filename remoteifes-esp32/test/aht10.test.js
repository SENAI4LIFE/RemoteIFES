const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

function compilador() {
  for (const candidato of [process.env.CXX, "g++", "c++", "clang++"].filter(Boolean)) {
    const r = spawnSync(candidato, ["--version"], { stdio: "ignore" });
    if (!r.error && r.status === 0) return candidato;
  }
  return null;
}

function funcao(fonte, assinatura) {
  const m = fonte.match(new RegExp(`^${assinatura} \\{\\n[\\s\\S]*?\\n\\}\\n`, "m"));
  assert.ok(m, `${assinatura} exists`);
  return m[0];
}

test("the AHT10 driver converts the datasheet's 20-bit readings and discards a busy sample", (t) => {
  const cxx = compilador();
  if (!cxx) {
    t.skip("nenhum compilador C++ disponível nesta máquina");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aht10-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binario = path.join(dir, "aht10_test");
  execFileSync(cxx, ["-std=c++17", "-O1", "-Wall", "-Wextra", "-Werror", "-o", binario, path.join(__dirname, "aht10_test.cpp")], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  const r = spawnSync(binario, [], { encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout || ""}${r.stderr || ""}`);
  assert.equal(r.stdout.trim(), "ok");
});

test("the firmware uses the AHT10 when it answers and otherwise keeps the DHT11", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "src", "main.ino"), "utf8").replace(/\r\n/g, "\n");
  assert.match(funcao(fonte, "void setup\\(\\)"), /\n  aht10Presente = iniciarAht10\(\);\n  if \(aht10Presente\) \{\n[^\n]*\n  \} else \{\n    iniciarDht\(\);\n  \}\n/);
  assert.match(funcao(fonte, "void iniciarDht\\(\\)"), /\{\n  if \(dhtIniciado\) return;\n  dht\.begin\(\);\n  dhtIniciado = true;\n\}\n$/, "the DHT11 is started once");

  const iniciar = funcao(fonte, "bool iniciarAht10\\(\\)");
  assert.match(iniciar, /Wire\.setTimeOut\(AHT10_I2C_TIMEOUT_MS\);\n  if \(!Wire\.begin\(AHT10_SDA_PIN, AHT10_SCL_PIN\)\) return false;/);
  assert.match(iniciar, /Wire\.end\(\);\n  return false;\n\}\n$/, "without an answer the bus is released");
  assert.match(
    iniciar,
    /if \(Wire\.endTransmission\(\) == 0\n      && \(escreverComandoAht10\(AHT10_COMANDO_INICIAR\) \|\| escreverComandoAht10\(AHT10_COMANDO_INICIAR_AHT20\)\)\) return true;/,
    "an AHT20-family chip that refuses 0xE1 is calibrated with 0xBE",
  );

  const ler = funcao(fonte, "void atualizarLeituraSensores\\(\\)");
  assert.match(
    ler,
    /\n  ultimaLeituraTemp = dht\.readTemperature\(\);\n  ultimaLeituraHum = dht\.readHumidity\(\);\n  if \(isnan\(ultimaLeituraTemp\) && millis\(\) - aht10UltimaSondagem >= AHT10_SONDAGEM_INTERVALO_MS\) sondarAht10\(\);\n\}\n$/,
    "the DHT11 read is unchanged and, without a reading, the bus is probed again at most once per interval",
  );
  assert.match(fonte, /const unsigned long AHT10_SONDAGEM_INTERVALO_MS = 60000;/);
  assert.match(ler, /if \(!aht10MedicaoPendente\) \{\n      ultimaLeituraTemp = NAN;\n      ultimaLeituraHum = NAN;\n      registrarFalhaAht10\(\);\n    \}/, "a refused trigger counts as a failure");

  const falha = funcao(fonte, "void registrarFalhaAht10\\(\\)");
  assert.match(falha, /if \(\+\+aht10Falhas < AHT10_MAX_FALHAS\) return;/);
  assert.match(falha, /aht10Presente = false;[\s\S]*Wire\.end\(\);\n  iniciarDht\(\);/, "after repeated failures the bus is released and the DHT11 takes over");
  const sondar = funcao(fonte, "void sondarAht10\\(\\)");
  assert.match(sondar, /aht10UltimaSondagem = millis\(\);\n  if \(!iniciarAht10\(\)\) return;\n  aht10Presente = true;\n  aht10Falhas = 0;/);
  assert.match(ler, /escreverComandoAht10\(AHT10_COMANDO_MEDIR\)/);

  const loop = funcao(fonte, "void loop\\(\\)");
  assert.match(
    loop,
    /\n  unsigned long agora = millis\(\);\n  if \(aht10MedicaoPendente && aht10MedicaoPronta\(agora, aht10MedicaoDisparadaEm, aht10EsperaAtualMs\)\) \{\n    concluirMedicaoAht10\(\);\n  \} else if \(!aht10MedicaoPendente && agora - lastSensorRead >= SENSOR_READ_INTERVAL\) \{\n    lastSensorRead = agora;\n    atualizarLeituraSensores\(\);\n  \}\n/,
    "a pending sample is read before a new trigger, never in the pass that triggered it, with the clock taken at the start of the pass, and a late loop never retriggers over a pending sample",
  );
  assert.match(ler, /aht10MedicaoDisparadaEm = millis\(\);/, "the trigger time is taken after the pass clock, so the same pass never sees 80 ms");
  assert.equal((fonte.match(/concluirMedicaoAht10\(\);/g) || []).length, 2, "declared once and called only from the loop");
  assert.match(fonte, /const unsigned long AHT10_ESPERA_MEDICAO_MS = 80;/);
  assert.match(ler, /aht10Releituras = 0;\n    aht10EsperaAtualMs = AHT10_ESPERA_MEDICAO_MS;/, "each new trigger waits the full 80 ms");

  for (const nome of ["bool iniciarAht10\\(\\)", "bool escreverComandoAht10\\(const uint8_t comando\\[3\\]\\)", "void concluirMedicaoAht10\\(\\)", "void atualizarLeituraSensores\\(\\)", "void sondarAht10\\(\\)", "void registrarFalhaAht10\\(\\)"]) {
    assert.doesNotMatch(funcao(fonte, nome), /delay\(/, `${nome} never blocks the loop`);
  }
  const concluir = funcao(fonte, "void concluirMedicaoAht10\\(\\)");
  assert.match(concluir, /float temperatura = NAN;\n  float umidade = NAN;/, "a failed read yields NAN");
  assert.match(concluir, /ultimaLeituraTemp = temperatura;\n  ultimaLeituraHum = umidade;\n\}\n$/);
  assert.match(
    concluir,
    /case AHT10_OCUPADO:\n      aht10Releituras\+\+;\n      aht10EsperaAtualMs = AHT10_RELEITURA_MS;\n      aht10MedicaoDisparadaEm = millis\(\);\n      aht10MedicaoPendente = true;\n      return;/,
    "a busy frame is polled again without blocking, keeping the last reading",
  );
  assert.match(concluir, /case AHT10_LIDO:\n      aht10Converter\(dados, &temperatura, &umidade\);\n      aht10Falhas = 0;/);
  assert.match(concluir, /case AHT10_FALHOU:\n      registrarFalhaAht10\(\);/);
});

test("the firmware reports humidity and the active sensor to the server", () => {
  const fonte = fs.readFileSync(path.join(__dirname, "..", "src", "main.ino"), "utf8").replace(/\r\n/g, "\n");
  const sensor = funcao(fonte, "const char\\* sensorAtualTexto\\(\\)");
  assert.match(sensor, /if \(isnan\(ultimaLeituraTemp\)\) return "nenhum";\n  return aht10Presente \? "aht10" : "dht11";/);
  const heartbeat = funcao(fonte, "void sendHeartbeat\\(\\)");
  assert.match(heartbeat, /if \(!isnan\(ultimaLeituraHum\)\) doc\["umidade"\] = ultimaLeituraHum;\n  doc\["sensor"\] = sensorAtualTexto\(\);/);
  assert.match(fonte, /if \(!isnan\(ultimaLeituraHum\)\) doc\["hum"\] = ultimaLeituraHum;\n  doc\["sensor"\] = sensorAtualTexto\(\);/);
});
