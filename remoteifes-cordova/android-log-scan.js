// Splits fatal logcat entries into the app's own and other processes'. The emulator is freshly
// booted when the smoke test runs, and system services (Play services, Android System
// Intelligence) can hit an ANR under that CPU pressure; those say nothing about the app.
const FATAL = /FATAL EXCEPTION|ANR in |am_anr|Render process.*crash|Fatal signal/;

function pidDaLinha(linha) {
  const m = linha.match(/^\d\d-\d\d \d\d:\d\d:\d\d\.\d+\s+(\d+)\s+\d+\s/);
  return m ? m[1] : null;
}

function escapar(texto) {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function classificarLinhasFatais(logs, pkg, pids = []) {
  const linhas = String(logs || '').split('\n');
  const pidsApp = new Set(pids.map(String));
  const doPacote = new RegExp(`(^|[^\\w.])${escapar(pkg)}([^\\w.]|$)`);
  // FATAL EXCEPTION is followed by "Process: <name>, PID: <n>" from the same crashing process.
  for (let i = 0; i < linhas.length; i++) {
    if (!/FATAL EXCEPTION/.test(linhas[i])) continue;
    const pid = pidDaLinha(linhas[i]);
    for (let j = i + 1; j < Math.min(linhas.length, i + 5); j++) {
      if (pidDaLinha(linhas[j]) === pid && /Process: /.test(linhas[j]) && doPacote.test(linhas[j])) pidsApp.add(pid);
    }
  }
  const app = [];
  const outros = [];
  for (const linha of linhas) {
    if (!FATAL.test(linha)) continue;
    const pid = pidDaLinha(linha);
    const doApp = doPacote.test(linha) || (pid !== null && pidsApp.has(pid));
    (doApp ? app : outros).push(linha);
  }
  return { app, outros };
}

module.exports = { classificarLinhasFatais };
