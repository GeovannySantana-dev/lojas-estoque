// Envia pelo painel a resposta que a vendedora escreveu, pela Cloud API oficial da Meta.
// Quem envia é sempre uma pessoa logada; a IA não chama esta função.
// Antes de enviar confere, no servidor: conversa da loja de quem pede (RLS), cliente sem opt-out
// e janela de 24 h aberta (fora dela a Meta só aceita mensagem modelo aprovada; aqui, só de utilidade,
// ligada por um gestor depois de aprovada, e só para quem já escreveu para a loja).
// Foto/vídeo da galeria das peças (midia_id): a Meta baixa o arquivo por um link assinado que vale 1 hora.
// Sem META_ACCESS_TOKEN configurado, recusa (o envio ainda não foi ligado).
import { createClient } from "npm:@supabase/supabase-js@2";

const TOKEN = Deno.env.get("META_ACCESS_TOKEN");
const VERSAO = Deno.env.get("META_GRAPH_VERSION") ?? "v23.0";
const LIMITE_POR_MINUTO = 20;                         // por pessoa: evita disparo em massa
const JANELA_MS = 24 * 3600_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resposta = (corpo: unknown, status = 200) => Response.json(corpo, { status, headers: CORS });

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

  const { data: usuario } = await db.auth.getUser();
  if (!usuario?.user) return resposta({ erro: "sessão inválida" }, 401);

  let corpo: {
    conversa_id?: unknown; texto?: unknown; sugestao_id?: unknown; sugestao_indice?: unknown;
    modelo?: unknown; variaveis?: unknown; midia_id?: unknown; legenda?: unknown;
  };
  try { corpo = await req.json(); } catch { return resposta({ erro: "corpo inválido" }, 400); }
  const conversaId = Number(corpo.conversa_id);
  if (!Number.isInteger(conversaId)) return resposta({ erro: "conversa_id obrigatório" }, 400);
  const nomeModelo = typeof corpo.modelo === "string" && corpo.modelo ? corpo.modelo : null;
  let texto = typeof corpo.texto === "string" ? corpo.texto.trim() : "";
  const midiaId = corpo.midia_id == null ? null : Number(corpo.midia_id);
  if (midiaId !== null && !Number.isInteger(midiaId)) return resposta({ erro: "midia_id inválido" }, 400);
  const legenda = typeof corpo.legenda === "string" ? corpo.legenda.trim() : "";
  if (legenda.length > 1024) return resposta({ erro: "Legenda longa demais (máximo 1024 caracteres)." }, 400);
  if (!nomeModelo && midiaId === null) {
    if (!texto) return resposta({ erro: "Escreva a mensagem antes de enviar." }, 400);
    if (texto.length > 4096) return resposta({ erro: "Mensagem longa demais (máximo 4096 caracteres)." }, 400);
  }

  // Lida com o login de quem pede: conversa de outra loja simplesmente não aparece.
  const { data: conversa } = await db.from("conversa")
    .select("id, loja_id, ultima_msg_cliente_em, contato(id, wa_id, opt_out)").eq("id", conversaId).maybeSingle();
  if (!conversa) return resposta({ erro: "Conversa não encontrada ou de outra loja." }, 404);
  const contato = conversa.contato as unknown as { id: number; wa_id: string | null; opt_out: boolean } | null;
  if (!contato) return resposta({ erro: "Conversa sem contato." }, 409);
  if (contato.opt_out) {
    return resposta({ erro: "A cliente pediu para sair. Não dá para enviar pelo painel.", motivo: "opt_out" }, 409);
  }
  const ultimaCliente = conversa.ultima_msg_cliente_em ? new Date(conversa.ultima_msg_cliente_em).getTime() : 0;
  const janelaAberta = Date.now() - ultimaCliente < JANELA_MS;

  // Mensagem modelo (utilidade): a única que a Meta entrega fora da janela de 24 h.
  // deno-lint-ignore no-explicit-any
  let mensagemMeta: Record<string, any>;
  let tipoMsg: string | null = null;
  let caminhoMidia: string | null = null;
  if (midiaId !== null) {
    if (!janelaAberta) {
      return resposta({
        erro: "Passaram 24 horas desde a última mensagem da cliente: foto ou vídeo só vai dentro das 24 horas.",
        motivo: "janela_fechada",
      }, 409);
    }
    // Lida com o login de quem pede (RLS da galeria).
    const { data: midia } = await db.from("peca_midia_lista")
      .select("id, tipo, caminho, mime, bytes, referencia, descricao").eq("id", midiaId).maybeSingle();
    if (!midia) return resposta({ erro: "Foto ou vídeo não encontrado na galeria." }, 404);
    const limite = midia.tipo === "video" ? 16 * 1024 * 1024 : 5 * 1024 * 1024;
    if (midia.bytes && midia.bytes > limite) return resposta({ erro: "Arquivo grande demais para o WhatsApp." }, 409);
    caminhoMidia = midia.caminho;
    tipoMsg = midia.tipo === "video" ? "video" : "image";
    texto = legenda || `${midia.tipo === "video" ? "Vídeo" : "Foto"}: ${midia.descricao} (ref. ${midia.referencia})`;
    mensagemMeta = { type: tipoMsg, [tipoMsg]: { link: "", ...(legenda ? { caption: legenda } : {}) } };
  } else if (nomeModelo) {
    if (!ultimaCliente) return resposta({ erro: "A cliente nunca escreveu para a loja: o painel não inicia conversa." }, 409);
    const { data: modelo } = await db.from("modelo_mensagem")
      .select("nome, idioma, corpo, variaveis, ativo").eq("nome", nomeModelo).maybeSingle();
    if (!modelo) return resposta({ erro: "Modelo não encontrado." }, 404);
    if (!modelo.ativo) return resposta({ erro: "Este modelo ainda não foi aprovado pela Meta (está desligado)." }, 409);
    const esperadas = (modelo.variaveis as unknown[]).length;
    const valores = Array.isArray(corpo.variaveis) ? corpo.variaveis.map((v) => String(v ?? "").trim()) : [];
    if (valores.length !== esperadas || valores.some((v) => !v)) {
      return resposta({ erro: `Preencha os ${esperadas} campos do modelo.` }, 400);
    }
    // Regras da Meta para variáveis: sem quebra de linha, tab ou 4+ espaços seguidos.
    if (valores.some((v) => /[\n\t]| {4,}/.test(v) || v.length > 200)) {
      return resposta({ erro: "Os campos do modelo não podem ter quebra de linha nem passar de 200 caracteres." }, 400);
    }
    texto = (modelo.corpo as string).replace(/\{\{(\d+)\}\}/g, (_, n) => valores[Number(n) - 1] ?? "");
    mensagemMeta = {
      type: "template",
      template: {
        name: modelo.nome,
        language: { code: modelo.idioma },
        components: [{ type: "body", parameters: valores.map((v) => ({ type: "text", text: v })) }],
      },
    };
  } else {
    if (!janelaAberta) {
      return resposta({
        erro: "Passaram 24 horas desde a última mensagem da cliente. Use um aviso (mensagem modelo) ou responda pelo celular da loja.",
        motivo: "janela_fechada",
      }, 409);
    }
    mensagemMeta = { type: "text", text: { preview_url: false, body: texto } };
  }

  if (!TOKEN) return resposta({ erro: "O envio pelo painel ainda não foi ligado (falta conectar o número na Meta).", motivo: "sem_token" }, 503);

  const { count: recentes } = await servico.from("mensagem").select("id", { count: "exact", head: true })
    .eq("enviada_por", usuario.user.id).gte("enviada_em", new Date(Date.now() - 60_000).toISOString());
  if ((recentes ?? 0) >= LIMITE_POR_MINUTO) return resposta({ erro: "Muitos envios em pouco tempo. Espere um minuto." }, 429);

  const { data: numero } = await servico.from("whatsapp_numero").select("phone_number_id")
    .eq("loja_id", conversa.loja_id).limit(1).maybeSingle();
  if (!numero) return resposta({ erro: "Esta loja ainda não tem número cadastrado." }, 409);

  // Cliente que esconde o telefone: a Meta aceita o BSUID dela nesta loja no campo "recipient".
  let destino: Record<string, string>;
  if (contato.wa_id) destino = { to: contato.wa_id };
  else {
    const { data: codigo } = await servico.from("contato_bsuid").select("bsuid")
      .eq("loja_id", conversa.loja_id).eq("contato_id", contato.id).maybeSingle();
    if (!codigo) return resposta({ erro: "Não há mais telefone nem código desta cliente. Responda pelo celular da loja." }, 409);
    destino = { recipient: codigo.bsuid };
  }

  if (caminhoMidia && tipoMsg) {
    const { data: assinado, error: eLink } = await servico.storage.from("pecas").createSignedUrl(caminhoMidia, 3600);
    if (eLink || !assinado?.signedUrl) return resposta({ erro: "Não deu para preparar o arquivo para envio." }, 500);
    mensagemMeta[tipoMsg].link = assinado.signedUrl;
  }

  const r = await fetch(`https://graph.facebook.com/${VERSAO}/${numero.phone_number_id}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp", recipient_type: "individual", ...destino, ...mensagemMeta,
    }),
  });
  // deno-lint-ignore no-explicit-any
  const meta: any = await r.json().catch(() => ({}));
  const waId = meta?.messages?.[0]?.id;
  if (!r.ok || !waId) {
    const e = meta?.error ?? {};
    console.error("Meta recusou o envio", r.status, e.code, e.message);
    return resposta({ erro: `A Meta não aceitou o envio${e.code ? ` (${e.code})` : ""}: ${e.error_data?.details ?? e.message ?? r.statusText}` }, 502);
  }

  const { data: msgId, error } = await servico.rpc("registrar_envio", {
    p_conversa_id: conversaId, p_wa_message_id: waId, p_texto: texto, p_por: usuario.user.id, p_modelo: nomeModelo,
    p_tipo: tipoMsg, p_midia_id: midiaId,
  });
  if (error) console.error("registrar_envio falhou (a mensagem SAIU)", waId, error.message);

  const sugestaoId = Number(corpo.sugestao_id);
  const indice = Number(corpo.sugestao_indice);
  if (Number.isInteger(sugestaoId) && Number.isInteger(indice)) {
    await db.from("sugestao").update({ usada_indice: indice }).eq("id", sugestaoId).eq("conversa_id", conversaId);
  }
  return resposta({ ok: true, id: msgId ?? null, wa_message_id: waId });
});
