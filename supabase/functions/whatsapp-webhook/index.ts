// Recebe os webhooks da Cloud API do WhatsApp (Meta) e grava as mensagens.
// - GET: verificação do webhook (hub.verify_token).
// - POST: confere a assinatura X-Hub-Signature-256 com o App Secret; sem segredo
//   configurado ou assinatura errada, recusa tudo.
// Grava mensagens da cliente (field "messages") e cópias do que a vendedora manda
// pelo app no modo coexistência (field "smb_message_echoes").
// Publicar com verify_jwt = false (a Meta não manda JWT; quem protege é a assinatura).
import { createClient } from "npm:@supabase/supabase-js@2";

const VERIFY_TOKEN = Deno.env.get("META_VERIFY_TOKEN");
const APP_SECRET = Deno.env.get("META_APP_SECRET");

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  db: { schema: "lojas" },
  auth: { persistSession: false },
});

async function assinaturaValida(corpo: Uint8Array, cabecalho: string | null): Promise<boolean> {
  if (!APP_SECRET || !cabecalho?.startsWith("sha256=")) return false;
  const chave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const assinatura = new Uint8Array(await crypto.subtle.sign("HMAC", chave, corpo));
  const esperado = [...assinatura].map((b) => b.toString(16).padStart(2, "0")).join("");
  const recebido = cabecalho.slice(7).toLowerCase();
  if (recebido.length !== esperado.length) return false;
  let diferenca = 0;                                   // comparação em tempo constante
  for (let i = 0; i < esperado.length; i++) diferenca |= esperado.charCodeAt(i) ^ recebido.charCodeAt(i);
  return diferenca === 0;
}

const SITUACAO: Record<string, string> = { sent: "enviada", delivered: "entregue", read: "lida", failed: "falhou" };

// deno-lint-ignore no-explicit-any
function textoDa(m: any): string | null {
  switch (m.type) {
    case "text": return m.text?.body ?? null;
    case "button": return m.button?.text ?? null;
    case "interactive": return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? null;
    case "image": case "video": case "document":
      return m[m.type]?.caption ? `[${m.type}] ${m[m.type].caption}` : `[${m.type}]`;
    case "audio": return "[áudio]";
    case "sticker": return "[figurinha]";
    case "location": return "[localização]";
    case "reaction": return m.reaction?.emoji ? `[reação ${m.reaction.emoji}]` : "[reação]";
    default: return `[${m.type ?? "mensagem"}]`;
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const ok = VERIFY_TOKEN && url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 })
              : new Response("proibido", { status: 403 });
  }
  if (req.method !== "POST") return new Response("método não aceito", { status: 405 });

  const bruto = new Uint8Array(await req.arrayBuffer());
  if (!(await assinaturaValida(bruto, req.headers.get("x-hub-signature-256")))) {
    return new Response("assinatura inválida", { status: 401 });
  }

  // deno-lint-ignore no-explicit-any
  let corpo: any;
  try { corpo = JSON.parse(new TextDecoder().decode(bruto)); }
  catch { return new Response("JSON inválido", { status: 400 }); }

  let gravadas = 0, repetidas = 0, ignoradas = 0, erros = 0, situacoes = 0;
  for (const entrada of corpo.entry ?? []) {
    for (const mudanca of entrada.changes ?? []) {
      const v = mudanca.value ?? {};
      const numeroLoja = v.metadata?.phone_number_id;
      // deno-lint-ignore no-explicit-any
      const nomes = new Map<string, string>((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      // deno-lint-ignore no-explicit-any
      const itens: any[] = [];
      if (mudanca.field === "messages") {
        for (const m of v.messages ?? []) itens.push({ cliente: m.from, nome: nomes.get(m.from), direcao: "entrada", origem: "cliente", m });
        // Situação das mensagens enviadas pelo painel: enviada → entregue → lida, ou falhou.
        for (const s of v.statuses ?? []) {
          const status = SITUACAO[s.status];
          if (!status) continue;
          const e = s.errors?.[0];
          const { error } = await sb.rpc("atualizar_status_envio", {
            p_wa_message_id: s.id, p_status: status,
            p_erro: e ? `${e.code}: ${e.error_data?.details ?? e.message ?? e.title ?? ""}`.slice(0, 500) : null,
            p_em: new Date(Number(s.timestamp) * 1000).toISOString(),
          });
          if (error) { erros++; console.error("atualizar_status_envio falhou", s.id, error.message); }
          else situacoes++;
        }
      } else if (mudanca.field === "smb_message_echoes") {
        for (const m of v.message_echoes ?? []) itens.push({ cliente: m.to, nome: null, direcao: "saida", origem: "app", m });
      }
      for (const it of itens) {
        const { data, error } = await sb.rpc("registrar_mensagem", {
          p_phone_number_id: numeroLoja, p_wa_id: it.cliente, p_nome: it.nome ?? null,
          p_wa_message_id: it.m.id, p_direcao: it.direcao, p_origem: it.origem, p_tipo: it.m.type,
          p_texto: textoDa(it.m), p_enviada_em: new Date(Number(it.m.timestamp) * 1000).toISOString(),
        });
        if (error && error.message.includes("não cadastrado")) {
          // Número que não é de nenhuma loja: reenviar não resolve, então só registra no log.
          ignoradas++; console.warn("número não cadastrado", numeroLoja);
        } else if (error) { erros++; console.error("registrar_mensagem falhou", it.m.id, error.message); }
        else if (data == null) repetidas++;
        else gravadas++;
      }
    }
  }
  // Com erro devolve 500: a Meta reenvia, e a mensagem repetida é ignorada pelo banco.
  return Response.json({ gravadas, repetidas, ignoradas, situacoes, erros }, { status: erros ? 500 : 200 });
});
