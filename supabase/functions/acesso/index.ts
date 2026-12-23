// Entrada da equipe das lojas: número de usuário (101, 201...) + senha de 6 números, e cadastro feito pelo gestor.
// A senha de 6 números nunca é a senha real no Auth: ela é misturada (HMAC) com um segredo que só o servidor lê.
// Assim a única porta para tentar senhas é esta função, que trava depois de 5 erros (tentativa_acesso).
// Senhas não vão para o log. A provisória é sorteada aqui e devolvida uma única vez, para o gestor.
// Publicar com verify_jwt = false: "entrar" é antes do login; as outras ações conferem a sessão aqui dentro.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resposta = (corpo: unknown, status = 200) =>
  Response.json(corpo, { status, headers: { ...CORS, "Cache-Control": "no-store" } });

const url = Deno.env.get("SUPABASE_URL")!;
const semSessao = { auth: { persistSession: false, autoRefreshToken: false } };
const servico = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "lojas" }, ...semSessao });
const INCORRETO = "Número ou senha incorretos.";
const emailDe = (usuario: number) => `${usuario}@equipe.invalid`;     // endereço que não existe: nunca recebe e-mail

async function senhaReal(userId: string, pin: string) {
  const { data, error } = await servico.from("segredo_acesso").select("valor").single();
  if (error || !data) throw new Error("segredo de acesso indisponível");
  const txt = new TextEncoder();
  const chave = await crypto.subtle.importKey("raw", txt.encode(data.valor), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const ass = await crypto.subtle.sign("HMAC", chave, txt.encode(`${userId}:${pin}`));
  return [...new Uint8Array(ass)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const pinValido = (v: unknown): v is string => typeof v === "string" && /^\d{6}$/.test(v);
function pinFraco(pin: string, usuario: number) {
  const passos = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  return new Set(pin).size <= 2                                       // 000000, 121212
    || passos.every((p) => p === 1) || passos.every((p) => p === -1)  // 123456, 654321
    || pin.slice(0, 3) === pin.slice(3)                               // 123123
    || pin.includes(String(usuario));
}
function sortearPin(usuario: number): string {
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0];
    if (n >= 4_294_000_000) continue;                                 // evita viés no resto da divisão
    const pin = String(n % 1_000_000).padStart(6, "0");
    if (!pinFraco(pin, usuario)) return pin;
  }
}

async function abrirSessao(usuario: number, userId: string, pin: string) {
  const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, semSessao);
  const { data, error } = await anon.auth.signInWithPassword({ email: emailDe(usuario), password: await senhaReal(userId, pin) });
  if (error && error.code !== "invalid_credentials") throw new Error(`Auth: ${error.code ?? error.message}`);
  return data?.session ? { access_token: data.session.access_token, refresh_token: data.session.refresh_token } : null;
}

// deno-lint-ignore no-explicit-any
async function entrar(corpo: any) {
  const usuario = Number(corpo.usuario);
  if (!Number.isInteger(usuario) || usuario < 101 || usuario > 999 || !pinValido(corpo.senha)) return resposta({ erro: INCORRETO }, 401);
  const { data, error } = await servico.rpc("tentativa_acesso", { p_usuario: usuario });
  if (error) throw new Error(error.message);
  const p = data?.[0];
  if (!p) return resposta({ erro: INCORRETO }, 401);
  if (p.bloqueado) return resposta({ erro: "Muitas tentativas. Espere alguns minutos ou peça uma senha nova ao gestor." }, 429);
  const sessao = await abrirSessao(usuario, p.user_id, corpo.senha);
  if (!sessao) return resposta({ erro: INCORRETO }, 401);
  const { error: eOk } = await servico.rpc("acesso_ok", { p_user_id: p.user_id });
  if (eOk) throw new Error(eOk.message);
  return resposta({ sessao, trocar_senha: p.trocar_senha });
}

// Só troca a senha provisória. Sessão esquecida aberta num computador da loja não serve para trocar a senha de alguém.
// deno-lint-ignore no-explicit-any
async function trocar(corpo: any, userId: string) {
  const { data: p } = await servico.from("perfil").select("usuario, ativo, trocar_senha").eq("user_id", userId).maybeSingle();
  if (!p?.usuario || !p.ativo || !p.trocar_senha) return resposta({ erro: "Peça uma senha nova ao gestor." }, 403);
  if (!pinValido(corpo.senha)) return resposta({ erro: "A senha precisa ter 6 números." }, 400);
  if (pinFraco(corpo.senha, p.usuario)) return resposta({ erro: "Essa senha é fácil de adivinhar. Escolha outra." }, 400);
  if (await abrirSessao(p.usuario, userId, corpo.senha)) return resposta({ erro: "Escolha uma senha diferente da provisória." }, 400);
  const { error } = await servico.auth.admin.updateUserById(userId, { password: await senhaReal(userId, corpo.senha) });
  if (error) throw new Error(error.message);
  const { error: e2 } = await servico.from("perfil").update({ trocar_senha: false }).eq("user_id", userId);
  if (e2) throw new Error(e2.message);
  // Trocar a senha encerra as sessões antigas: devolve uma nova.
  return resposta({ sessao: await abrirSessao(p.usuario, userId, corpo.senha) });
}

// deno-lint-ignore no-explicit-any
async function criar(corpo: any) {
  const nome = String(corpo.nome ?? "").trim().replace(/\s+/g, " ");
  if (nome.length < 2 || nome.length > 60) return resposta({ erro: "Escreva o nome da pessoa." }, 400);
  if (!["vendedora", "gerente"].includes(corpo.papel)) return resposta({ erro: "Função inválida." }, 400);
  const { data: loja } = await servico.from("loja").select("id, prefixo_usuario").eq("id", Number(corpo.loja_id)).maybeSingle();
  if (!loja?.prefixo_usuario) return resposta({ erro: "Esta loja não tem numeração de usuários." }, 400);
  const base = loja.prefixo_usuario * 100;
  const { data: ult, error: eU } = await servico.from("perfil").select("usuario")
    .gt("usuario", base).lte("usuario", base + 99).order("usuario", { ascending: false }).limit(1);
  if (eU) throw new Error(eU.message);
  const usuario = (ult?.[0]?.usuario ?? base) + 1;                    // número de quem saiu não é reaproveitado
  if (usuario > base + 99) return resposta({ erro: "Acabaram os números desta loja." }, 409);

  const { data: novo, error } = await servico.auth.admin.createUser({
    email: emailDe(usuario), password: crypto.randomUUID() + crypto.randomUUID().slice(0, 8), email_confirm: true,
  });
  if (error || !novo?.user) throw new Error(error?.message ?? "usuário não criado");
  const id = novo.user.id;
  const senha = sortearPin(usuario);
  try {
    const { error: eS } = await servico.auth.admin.updateUserById(id, { password: await senhaReal(id, senha) });
    if (eS) throw new Error(eS.message);
    const { error: eP } = await servico.from("perfil")
      .insert({ user_id: id, papel: corpo.papel, loja_id: loja.id, usuario, nome, trocar_senha: true });
    if (eP) throw new Error(eP.message);
  } catch (e) {
    await servico.auth.admin.deleteUser(id);                          // não deixa conta pela metade
    throw e;
  }
  return resposta({ usuario, nome, senha });
}

// deno-lint-ignore no-explicit-any
async function mudar(corpo: any) {
  const { data: p } = await servico.from("perfil").select("user_id, usuario, nome").eq("usuario", Number(corpo.usuario)).maybeSingle();
  if (!p) return resposta({ erro: "Usuário não encontrado." }, 404);
  if (corpo.acao === "nova_senha") {
    const senha = sortearPin(p.usuario);
    // Primeiro fecha o acesso, depois troca a senha: se algo falhar no meio, fica fechado.
    const { error } = await servico.from("perfil").update({ trocar_senha: true, erros_senha: 0, bloqueado_ate: null }).eq("user_id", p.user_id);
    if (error) throw new Error(error.message);
    const { error: eS } = await servico.auth.admin.updateUserById(p.user_id, { password: await senhaReal(p.user_id, senha) });
    if (eS) throw new Error(eS.message);
    return resposta({ usuario: p.usuario, nome: p.nome, senha });
  }
  const { error } = await servico.from("perfil").update({ ativo: corpo.acao === "ligar" }).eq("user_id", p.user_id);
  if (error) throw new Error(error.message);
  return resposta({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resposta({ erro: "método não aceito" }, 405);
  // deno-lint-ignore no-explicit-any
  let corpo: any;
  try { corpo = await req.json(); } catch { return resposta({ erro: "corpo inválido" }, 400); }
  try {
    if (corpo?.acao === "entrar") return await entrar(corpo);

    const autorizacao = req.headers.get("Authorization");
    if (!autorizacao) return resposta({ erro: "faça login" }, 401);
    const db = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      db: { schema: "lojas" }, global: { headers: { Authorization: autorizacao } }, ...semSessao,
    });
    const { data: quem } = await db.auth.getUser(autorizacao.replace(/^Bearer /i, ""));
    if (!quem?.user) return resposta({ erro: "sessão inválida" }, 401);
    if (corpo?.acao === "trocar") return await trocar(corpo, quem.user.id);

    const { data: papel } = await db.rpc("papel_atual");
    if (papel !== "gestor") return resposta({ erro: "Só o gestor cuida da equipe." }, 403);
    if (corpo?.acao === "criar") return await criar(corpo);
    if (["nova_senha", "ligar", "desligar"].includes(corpo?.acao)) return await mudar(corpo);
    return resposta({ erro: "ação desconhecida" }, 400);
  } catch (e) {
    console.error("acesso", corpo?.acao, (e as Error).message);
    return resposta({ erro: "Não deu certo agora. Tente de novo em instantes." }, 500);
  }
});
