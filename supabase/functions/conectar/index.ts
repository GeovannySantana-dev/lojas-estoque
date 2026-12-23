// Conclui a ligação do número da loja (app WhatsApp Business + API oficial) depois da janela da Meta. Só gestor.
// Troca o código por um token temporário, confere que o número é mesmo do aplicativo do celular, cadastra na loja,
// assina os avisos (webhooks) e pede a sincronização exigida pela Meta em até 24 h.
// NÃO registra o número (register): isso é só para número novo e tiraria o número do celular.
// O token não é gravado nem vai para o log; o envio usa o META_ACCESS_TOKEN.
// Publicar com verify_jwt = false: a própria função confere o login.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP_ID = Deno.env.get("META_APP_ID");
const APP_SECRET = Deno.env.get("META_APP_SECRET");
const GRAPH = "https://graph.facebook.com/v27.0";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resposta = (corpo: unknown, status = 200) => Response.json(corpo, { status, headers: { ...CORS, "Cache-Control": "no-store" } });

async function meta(caminho: string, token: string, corpo?: unknown) {
  const r = await fetch(`${GRAPH}/${caminho}`, {
    method: corpo === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
  // deno-lint-ignore no-explicit-any
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`Meta${j.error?.code ? ` (${j.error.code})` : ""}: ${j.error?.message ?? r.statusText}`);
  return j;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resposta({ erro: "método não aceito" }, 405);
  const autorizacao = req.headers.get("Authorization");
  if (!autorizacao) return resposta({ erro: "faça login" }, 401);
  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    db: { schema: "lojas" }, global: { headers: { Authorization: autorizacao } }, auth: { persistSession: false },
  });
  const servico = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "lojas" }, auth: { persistSession: false } });
  const { data: papel } = await db.rpc("papel_atual");
  if (papel !== "gestor") return resposta({ erro: "Só o gestor conecta o número da loja." }, 403);
  if (!APP_ID || !APP_SECRET) return resposta({ erro: "Falta a chave do app da Meta no servidor." }, 503);

  // deno-lint-ignore no-explicit-any
  let c: any;
  try { c = await req.json(); } catch { return resposta({ erro: "corpo inválido" }, 400); }
  const waba = String(c.waba_id ?? "");
  const lojaId = Number(c.loja_id);
  if (!/^\d+$/.test(waba) || typeof c.code !== "string" || !c.code || !Number.isInteger(lojaId)) return resposta({ erro: "dados incompletos" }, 400);
  if (c.phone_number_id != null && !/^\d+$/.test(String(c.phone_number_id))) return resposta({ erro: "número inválido" }, 400);

  try {
    const { data: loja } = await servico.from("loja").select("id").eq("id", lojaId).maybeSingle();
    if (!loja) return resposta({ erro: "Loja não encontrada." }, 404);

    const q = new URLSearchParams({ client_id: APP_ID, client_secret: APP_SECRET, code: c.code });
    const troca = await fetch(`${GRAPH}/oauth/access_token?${q}`);
    // deno-lint-ignore no-explicit-any
    const t: any = await troca.json().catch(() => ({}));
    if (!t.access_token) throw new Error(`Meta não aceitou o código: ${t.error?.message ?? troca.statusText}`);
    const token: string = t.access_token;

    const lista = await meta(`${waba}/phone_numbers?fields=id,display_phone_number,is_on_biz_app,platform_type`, token);
    // deno-lint-ignore no-explicit-any
    const doApp = (lista.data ?? []).filter((n: any) => n.is_on_biz_app && (!c.phone_number_id || n.id === String(c.phone_number_id)));
    if (doApp.length !== 1) return resposta({ erro: `Esperava 1 número do aplicativo nessa conta e achei ${doApp.length}. Nada foi ligado ao sistema.` }, 409);
    const numero = doApp[0];

    const { data: atuais, error: eA } = await servico.from("whatsapp_numero").select("phone_number_id, loja_id")
      .or(`loja_id.eq.${lojaId},phone_number_id.eq.${numero.id}`);
    if (eA) throw new Error(eA.message);
    if ((atuais ?? []).some((a) => a.phone_number_id !== numero.id || a.loja_id !== lojaId)) {
      return resposta({ erro: "Esta loja já tem outro número, ou este número já é de outra loja." }, 409);
    }
    // Cadastra antes de assinar: a primeira mensagem já encontra a loja.
    const { error: eN } = await servico.from("whatsapp_numero")
      .upsert({ phone_number_id: numero.id, loja_id: lojaId, exibicao: numero.display_phone_number });
    if (eN) throw new Error(eN.message);

    await meta(`${waba}/subscribed_apps`, token, {});
    const avisos: string[] = [];
    for (const tipo of ["smb_app_state_sync", "history"]) {
      try { await meta(`${numero.id}/smb_app_data`, token, { messaging_product: "whatsapp", sync_type: tipo }); }
      catch (e) { avisos.push(`Sincronização ${tipo} não começou: ${(e as Error).message}`); }
    }
    return resposta({ ok: true, exibicao: numero.display_phone_number, waba_id: waba, phone_number_id: numero.id, avisos });
  } catch (e) {
    console.error("conectar", (e as Error).message);
    return resposta({ erro: (e as Error).message }, 502);
  }
});
