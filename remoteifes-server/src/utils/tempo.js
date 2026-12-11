const FUSO = "America/Sao_Paulo";

// Built once, at load. The first time-zone formatter a process creates loads ICU's time-zone data,
// which on a cold host takes hundreds of milliseconds; left to the first call, that cost landed on
// the first client after a restart (the status message built for its connection computes each
// room's schedule) and showed the connecting screen over a working socket. Reusing the instance
// also spares every later call from building a new formatter.
const FORMATADOR_PARTES = new Intl.DateTimeFormat("en-CA", {
  timeZone: FUSO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function partesAgoraBrasilia(instante = new Date()) {
  const partes = {};
  for (const { type, value } of FORMATADOR_PARTES.formatToParts(instante)) {
    if (type !== "literal") partes[type] = value;
  }
  return partes;
}

function horaAtualBrasilia(instante = new Date()) {
  const p = partesAgoraBrasilia(instante);
  return `${p.hour}:${p.minute}`;
}

function dataAtualBrasiliaISO(instante = new Date()) {
  const p = partesAgoraBrasilia(instante);
  return `${p.year.padStart(4, "0")}-${p.month}-${p.day}`;
}

function dataISOValida(dataISO) {
  if (typeof dataISO !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dataISO)) return false;
  const instante = new Date(`${dataISO}T00:00:00Z`);
  return Number.isFinite(instante.getTime()) && instante.toISOString().slice(0, 10) === dataISO;
}

// Instant in SQLite datetime('now') format (UTC), taken from the JavaScript clock.
function utcSqlite(instante = new Date()) {
  return instante.toISOString().slice(0, 19).replace("T", " ");
}

function deslocarDataISO(dataISO, dias) {
  const instante = new Date(`${dataISO}T00:00:00Z`);
  instante.setUTCDate(instante.getUTCDate() + dias);
  return instante.toISOString().split("T")[0];
}

// UTC instant, in SQLite datetime('now') format, of a Brasília time (fixed UTC-3, no daylight
// saving since 2019; the same '-3 hours' used in queries).
function brasiliaParaUtcSqlite(dataISO, horaMinuto) {
  return new Date(`${dataISO}T${horaMinuto}:00-03:00`).toISOString().slice(0, 19).replace("T", " ");
}

function paraEpochMs(datetimeUtcSqlite) {
  if (!datetimeUtcSqlite) return null;
  return new Date(datetimeUtcSqlite.replace(" ", "T") + "Z").getTime();
}

module.exports = {
  FUSO,
  horaAtualBrasilia,
  dataAtualBrasiliaISO,
  dataISOValida,
  brasiliaParaUtcSqlite,
  paraEpochMs,
  utcSqlite,
  deslocarDataISO,
};
