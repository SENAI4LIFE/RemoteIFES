const test = require("node:test");
const assert = require("node:assert/strict");
const { classificarLinhasFatais } = require("../../remoteifes-cordova/android-log-scan");

// The Android smoke test fails on the app's own crashes and ANRs; a system service that hits an ANR
// on the freshly booted emulator is reported apart and does not fail the run.

const PKG = "br.edu.ifes.remoteifes";

test("ANRs of system services are kept apart from the app's", () => {
  const logs = [
    "12-11 00:24:42.119   615  2754 E ActivityManager: ANR in com.google.android.as",
    "12-11 00:52:55.450   651  3128 E ActivityManager: ANR in com.google.android.gms.persistent",
    "12-11 00:53:01.000   651  3128 E ActivityManager: ANR in br.edu.ifes.remoteifes (br.edu.ifes.remoteifes/.MainActivity)",
    "12-11 00:53:02.000   651  3128 I am_anr  : [0,2236,br.edu.ifes.remoteifes,952745541,Input dispatching timed out]",
  ].join("\n");
  const r = classificarLinhasFatais(logs, PKG, ["2236"]);
  assert.deepEqual(r.outros, logs.split("\n").slice(0, 2));
  assert.deepEqual(r.app, logs.split("\n").slice(2));
});

test("a package that only shares the app id as a prefix is not the app", () => {
  const r = classificarLinhasFatais("12-11 00:53:01.000   651  3128 E ActivityManager: ANR in br.edu.ifes.remoteifes.helper", PKG, []);
  assert.equal(r.app.length, 0);
  assert.equal(r.outros.length, 1);
});

test("a Java crash and a native signal count for the app by its process", () => {
  const logs = [
    "12-11 01:00:00.000  2236  2236 E AndroidRuntime: FATAL EXCEPTION: main",
    "12-11 01:00:00.001  2236  2236 E AndroidRuntime: Process: br.edu.ifes.remoteifes, PID: 2236",
    "12-11 01:00:01.000  1334  1400 E AndroidRuntime: FATAL EXCEPTION: GoogleApiHandler",
    "12-11 01:00:01.001  1334  1400 E AndroidRuntime: Process: com.google.android.gms.persistent, PID: 1334",
    "12-11 01:00:02.000  3001  3001 F libc    : Fatal signal 11 (SIGSEGV), code 1 in tid 3001",
    "12-11 01:00:03.000  4000  4000 F libc    : Fatal signal 6 (SIGABRT) in tid 4000",
  ].join("\n");
  const r = classificarLinhasFatais(logs, PKG, ["3001"]);
  assert.deepEqual(r.app, [logs.split("\n")[0], logs.split("\n")[4]]);
  assert.deepEqual(r.outros, [logs.split("\n")[2], logs.split("\n")[5]]);
});

test("an empty or missing log has nothing fatal", () => {
  assert.deepEqual(classificarLinhasFatais("", PKG), { app: [], outros: [] });
  assert.deepEqual(classificarLinhasFatais(undefined, PKG), { app: [], outros: [] });
});
