// Recebe os webhooks da Cloud API do WhatsApp (Meta) e grava as mensagens.
// - GET: verificação do webhook (hub.verify_token).
// - POST: confere a assinatura X-Hub-Signature-256 com o App Secret; sem segredo
//   configurado ou assinatura errada, recusa tudo.
// Grava mensagens da cliente (field "messages") e cópias do que a vendedora manda
// pelo app no modo coexistência (field "smb_message_echoes").
// Cliente com nome de usuário pode chegar SEM telefone, só com o BSUID (from_user_id / to_user_id).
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
    case "contacts": return "[contato]";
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

  let gravadas = 0, repetidas = 0, ignoradas = 0, erros = 0, situacoes = 0, trocas = 0;
  for (const entrada of corpo.entry ?? []) {
    for (const mudanca of entrada.changes ?? []) {
      const v = mudanca.value ?? {};
      const numeroLoja = v.metadata?.phone_number_id;
      // deno-lint-ignore no-explicit-any
      const contatos: any[] = v.contacts ?? [];
      const perfilDe = (tel?: string, bsuid?: string) =>
        contatos.find((c) => (bsuid && c.user_id === bsuid) || (tel && c.wa_id === tel))?.profile;
      // deno-lint-ignore no-explicit-any
      const itens: any[] = [];
      if (mudanca.field === "messages") {
        for (const m of v.messages ?? []) {
          if (m.type === "system") {
            // Aviso da Meta, não mensagem da cliente: ela trocou de número ou de BSUID.
            const s = m.system ?? {};
            if (s.type !== "user_changed_number" && s.type !== "user_changed_user_id") { ignoradas++; continue; }
            const { error } = await sb.rpc("trocar_identidade", {
              p_phone_number_id: numeroLoja, p_wa_antigo: m.from ?? null, p_bsuid_antigo: s.previous_user_id ?? null,
              p_wa_novo: s.wa_id ?? null, p_bsuid_novo: s.user_id ?? null,
            });
            if (error && error.message.includes("não cadastrado")) { ignoradas++; console.warn("número não cadastrado", numeroLoja); }
            else if (error) { erros++; console.error("trocar_identidade falhou", m.id, error.message); }
            else trocas++;
            continue;
          }
          const perfil = perfilDe(m.from, m.from_user_id);
          itens.push({ cliente: m.from, bsuid: m.from_user_id, nome: perfil?.name, usuario: perfil?.username, direcao: "entrada", origem: "cliente", m });
        }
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
        for (const m of v.message_echoes ?? []) itens.push({ cliente: m.to, bsuid: m.to_user_id, nome: null, usuario: perfilDe(m.to, m.to_user_id)?.username, direcao: "saida", origem: "app", m });
      }
      for (const it of itens) {
        if (!it.cliente && !it.bsuid) {
          // Sem nenhuma identificação não há em qual conversa guardar; reenviar não resolve.
          ignoradas++; console.warn("mensagem sem telefone e sem BSUID", it.m.id); continue;
        }
        const { data, error } = await sb.rpc("registrar_mensagem", {
          p_phone_number_id: numeroLoja, p_wa_id: it.cliente ?? null, p_nome: it.nome ?? null,
          p_wa_message_id: it.m.id, p_direcao: it.direcao, p_origem: it.origem, p_tipo: it.m.type,
          p_texto: textoDa(it.m), p_enviada_em: new Date(Number(it.m.timestamp) * 1000).toISOString(),
          p_bsuid: it.bsuid ?? null, p_usuario: it.usuario ?? null,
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
  return Response.json({ gravadas, repetidas, ignoradas, situacoes, trocas, erros }, { status: erros ? 500 : 200 });
});
