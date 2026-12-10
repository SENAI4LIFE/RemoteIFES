process.env.REMOTEIFES_DB_PATH = ":memory:";
process.env.NODE_ENV = "test";

const http = require("http");
const test = require("node:test");
const assert = require("node:assert/strict");

const db = require("../src/config/database");
const app = require("../src/app");
const usuariosService = require("../src/services/usuariosService");
const configuracoesService = require("../src/services/configuracoesService");
const acessoLembradoService = require("../src/services/acessoLembradoService");
const { encerrarSessoesAtivasNoInicio } = require("../src/services/tokenService");

let server;
let baseUrl;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function postar(path, corpo, token) {
  const resp = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(corpo || {}),
  });
  return { status: resp.status, cacheControl: resp.headers.get("cache-control"), corpo: await resp.json() };
}

async function me(token) {
  const resp = await fetch(`${baseUrl}/me`, { headers: { Authorization: `Bearer ${token}` } });
  return resp.status;
}

let contador = 0;
function criarConta(extra = {}) {
  contador += 1;
  const usuario = `lembrado-${contador}`;
  const criado = usuariosService.criar(
    { usuario, senha: "senhaSegura123", nome: "Lembrado", podeControlar: true, ...extra },
    { nivel: 3 }
  );
  return { usuario, id: criado.id };
}

async function entrarLembrando(usuario) {
  const r = await postar("/login", { usuario, senha: "senhaSegura123", lembrar: true });
  assert.equal(r.status, 200);
  assert.match(r.corpo.acessoLembrado, /^[0-9a-f]{32}\.[0-9a-f]{64}$/);
  return r.corpo;
}

test("login without lembrar issues no remembered access", async () => {
  const { usuario } = criarConta();
  const r = await postar("/login", { usuario, senha: "senhaSegura123" });
  assert.equal(r.status, 200);
  assert.equal(r.corpo.acessoLembrado, undefined);
  const r2 = await postar("/login", { usuario, senha: "senhaSegura123", lembrar: "true" });
  assert.equal(r2.corpo.acessoLembrado, undefined, "only the boolean true opts in");
});

test("the database stores only hashes of the remembered access", async () => {
  const { usuario, id } = criarConta();
  const { acessoLembrado } = await entrarLembrando(usuario);
  const [seletor, segredo] = acessoLembrado.split(".");
  const linha = db.prepare("SELECT * FROM acessos_lembrados WHERE usuarioId = ?").get(id);
  assert.equal(linha.seletor, seletor);
  assert.notEqual(linha.segredoHash, segredo);
  assert.ok(!JSON.stringify(linha).includes(segredo));
});

test("a remembered access opens a new session after a server restart and rotates", async () => {
  const { usuario } = criarConta();
  const login = await entrarLembrando(usuario);
  encerrarSessoesAtivasNoInicio();
  assert.equal(await me(login.token), 401);

  const r = await postar("/login/lembrado", { acessoLembrado: login.acessoLembrado });
  assert.equal(r.status, 200);
  assert.equal(r.cacheControl, "no-store");
  assert.equal(r.corpo.usuario, usuario);
  assert.ok(r.corpo.token && r.corpo.token !== login.token);
  assert.ok(r.corpo.sessaoExpiraEm);
  assert.notEqual(r.corpo.acessoLembrado, login.acessoLembrado);
  assert.equal(r.corpo.acessoLembrado.split(".")[0], login.acessoLembrado.split(".")[0]);
  assert.equal(await me(r.corpo.token), 200);
});

test("a lost answer is tolerated: the previous secret is accepted once more", async () => {
  const { usuario } = criarConta();
  const { acessoLembrado: a } = await entrarLembrando(usuario);
  const b = (await postar("/login/lembrado", { acessoLembrado: a })).corpo.acessoLembrado;
  // The device never received b and presents a again.
  const r = await postar("/login/lembrado", { acessoLembrado: a });
  assert.equal(r.status, 200);
  const c = r.corpo.acessoLembrado;
  assert.notEqual(c, b);
  // The unseen b was dropped; c keeps working.
  assert.equal((await postar("/login/lembrado", { acessoLembrado: c })).status, 200);
});

test("a copied (stale) secret revokes the remembered access for everyone", async () => {
  const { usuario } = criarConta();
  const { acessoLembrado: a } = await entrarLembrando(usuario);
  const b = (await postar("/login/lembrado", { acessoLembrado: a })).corpo.acessoLembrado;
  const c = (await postar("/login/lembrado", { acessoLembrado: b })).corpo.acessoLembrado;
  const roubado = await postar("/login/lembrado", { acessoLembrado: a });
  assert.equal(roubado.status, 401);
  assert.equal(roubado.corpo.acessoLembradoInvalido, true);
  assert.equal((await postar("/login/lembrado", { acessoLembrado: c })).status, 401);
});

test("explicit revocation works without a session and needs the secret", async () => {
  const { usuario } = criarConta();
  const { acessoLembrado } = await entrarLembrando(usuario);
  const [seletor] = acessoLembrado.split(".");
  await postar("/login/lembrado/revogar", { acessoLembrado: `${seletor}.${"0".repeat(64)}` });
  assert.equal((await postar("/login/lembrado", { acessoLembrado })).status, 200, "a wrong secret does not revoke");
});

test("explicit revocation in the app forgets the device", async () => {
  const { usuario } = criarConta();
  const { acessoLembrado } = await entrarLembrando(usuario);
  const r = await postar("/login/lembrado/revogar", { acessoLembrado });
  assert.equal(r.status, 200);
  assert.equal((await postar("/login/lembrado", { acessoLembrado })).status, 401);
});

test("a password change, deactivation or removal ends the remembered access", async () => {
  const troca = criarConta();
  const t = await entrarLembrando(troca.usuario);
  usuariosService.trocarSenha(troca.id, "outraSenha456", { id: 0, nivel: 3 });
  assert.equal((await postar("/login/lembrado", { acessoLembrado: t.acessoLembrado })).status, 401);

  const inativa = criarConta();
  const i = await entrarLembrando(inativa.usuario);
  usuariosService.atualizarPermissoes(inativa.id, { ativo: false }, { id: 0, nivel: 3 });
  usuariosService.atualizarPermissoes(inativa.id, { ativo: true }, { id: 0, nivel: 3 });
  assert.equal((await postar("/login/lembrado", { acessoLembrado: i.acessoLembrado })).status, 401, "reactivation does not revive it");

  const removida = criarConta();
  await entrarLembrando(removida.usuario);
  usuariosService.remover(removida.id, { id: 0, nivel: 3 });
  assert.equal(db.prepare("SELECT COUNT(*) n FROM acessos_lembrados WHERE usuarioId = ?").get(removida.id).n, 0);
});

test("a password reset outside the service still invalidates the remembered access", async () => {
  const { usuario, id } = criarConta();
  const { acessoLembrado } = await entrarLembrando(usuario);
  db.prepare("UPDATE usuarios SET senhaHash = ? WHERE id = ?").run("hash-redefinido-externamente", id);
  assert.equal((await postar("/login/lembrado", { acessoLembrado })).status, 401);
});

test("expiry by disuse and by age", async () => {
  const ocioso = criarConta();
  const o = await entrarLembrando(ocioso.usuario);
  db.prepare("UPDATE acessos_lembrados SET ultimoUso = datetime('now', ?) WHERE usuarioId = ?")
    .run(`-${acessoLembradoService.diasInatividade() + 1} days`, ocioso.id);
  assert.equal((await postar("/login/lembrado", { acessoLembrado: o.acessoLembrado })).status, 401);

  const antigo = criarConta();
  const a = await entrarLembrando(antigo.usuario);
  db.prepare("UPDATE acessos_lembrados SET criadoEm = datetime('now', ?) WHERE usuarioId = ?")
    .run(`-${acessoLembradoService.DIAS_MAXIMO + 1} days`, antigo.id);
  assert.equal((await postar("/login/lembrado", { acessoLembrado: a.acessoLembrado })).status, 401);

  acessoLembradoService.limparVencidos();
  assert.equal(db.prepare("SELECT COUNT(*) n FROM acessos_lembrados WHERE usuarioId IN (?, ?)").get(ocioso.id, antigo.id).n, 0);
});

test("malformed or unknown credentials are refused without a session", async () => {
  assert.equal((await postar("/login/lembrado", {})).status, 400);
  assert.equal((await postar("/login/lembrado", { acessoLembrado: "x" })).status, 401);
  assert.equal((await postar("/login/lembrado", { acessoLembrado: `${"a".repeat(32)}.${"b".repeat(64)}` })).status, 401);
});

test("maintenance refuses a regular user without rotating the access", async (t) => {
  const { usuario } = criarConta();
  const { acessoLembrado } = await entrarLembrando(usuario);
  const original = configuracoesService.modoManutencaoAtivo;
  configuracoesService.modoManutencaoAtivo = () => true;
  t.after(() => { configuracoesService.modoManutencaoAtivo = original; });

  const r = await postar("/login/lembrado", { acessoLembrado });
  assert.equal(r.status, 503);
  assert.equal(r.corpo.manutencao, true);
  assert.equal(r.corpo.acessoLembrado, undefined);
  configuracoesService.modoManutencaoAtivo = original;
  assert.equal((await postar("/login/lembrado", { acessoLembrado })).status, 200);
});

test("revoking an access ends the sessions it opened, on reuse and on logout", async () => {
  const roubo = criarConta();
  const { acessoLembrado: a } = await entrarLembrando(roubo.usuario);
  const legitimo = (await postar("/login/lembrado", { acessoLembrado: a })).corpo;
  const sessaoLegitima = legitimo.token;
  const atacante = await postar("/login/lembrado", { acessoLembrado: a });
  assert.equal(atacante.status, 200, "the previous secret is still accepted once");
  const c = (await postar("/login/lembrado", { acessoLembrado: atacante.corpo.acessoLembrado })).corpo.acessoLembrado;
  assert.ok(c);
  // The legitimate device presents its own (now older) secret: copy detected.
  assert.equal((await postar("/login/lembrado", { acessoLembrado: legitimo.acessoLembrado })).status, 401);
  assert.equal(await me(atacante.corpo.token), 401, "the session obtained with the copy ends");
  assert.equal(await me(sessaoLegitima), 401);

  const saida = criarConta();
  const login = await entrarLembrando(saida.usuario);
  const renovada = (await postar("/login/lembrado", { acessoLembrado: login.acessoLembrado })).corpo;
  await postar("/login/lembrado/revogar", { acessoLembrado: renovada.acessoLembrado });
  assert.equal(await me(renovada.token), 401);
});

test("accepted exchanges are bounded per device", async () => {
  const { usuario } = criarConta();
  let { acessoLembrado } = await entrarLembrando(usuario);
  let ultimo;
  for (let i = 0; i < 31; i += 1) {
    ultimo = await postar("/login/lembrado", { acessoLembrado });
    if (ultimo.status !== 200) break;
    acessoLembrado = ultimo.corpo.acessoLembrado;
  }
  assert.equal(ultimo.status, 429);
});
