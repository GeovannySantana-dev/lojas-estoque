// Sugere 2 ou 3 respostas para a vendedora, a pedido dela (botão "Sugerir resposta").
// A IA nunca envia nada: devolve rascunhos. Ela só cita preço, estoque e regras da loja
// que vieram das consultas abaixo, feitas com o login da própria vendedora (RLS).
// Sem ANTHROPIC_API_KEY configurada, roda em modo demonstração (sem IA, sem custo).
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const MODELO = Deno.env.get("MODELO_SUGESTAO") ?? "claude-sonnet-5-5";
const CHAVE_IA = Deno.env.get("ANTHROPIC_API_KEY");
const LIMITE_POR_MINUTO = 6;                          // por pessoa, para segurar o custo

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const resposta = (corpo: unknown, status = 200) => Response.json(corpo, { status, headers: CORS });

// Parte fixa do pedido (fica em cache): papel, tom e regras. Nada que mude a cada chamada.
const SISTEMA = `Você ajuda as vendedoras das lojas físicas de uma marca de moda feminina, a responder clientes pelo WhatsApp da loja.
Você não conversa com a cliente: escreve rascunhos que a vendedora lê, ajusta e decide se manda.

Como escrever:
- Português do Brasil, tom caloroso e próximo, sem exagero. Frases curtas, como uma mensagem de WhatsApp de verdade. No máximo um emoji por mensagem, e só se combinar.
- Chame a cliente pelo primeiro nome quando ele for conhecido.
- Responda primeiro o que ela perguntou. Depois, se fizer sentido, uma pergunta que ajude a vender (tamanho, ocasião, cor) ou uma alternativa.
- Sem pressão, sem "última peça" inventada, sem promessas que a loja não confirmou.

Regras que não podem ser quebradas:
- Preço, tamanho, cor e quantidade em estoque: cite apenas o que veio da ferramenta buscar_pecas. Se não consultou ou não encontrou, diga que a vendedora vai conferir, sem inventar.
- Horário, endereço, troca, pagamento e entrega: cite apenas o que veio de info_loja. Se estiver vazio, não invente.
- Se a peça não tem o tamanho pedido (nao_tem_o_tamanho_pedido), diga isso com clareza e ofereça a grade que existe (ex.: "esse modelo vem na numeração 44, 46 e 48"), sem converter tamanho por conta própria.
- Se a peça só tem na outra loja, pode dizer que existe lá, mas sem prometer transferência ou reserva.
- Se a cliente pediu para sair (opt-out), não escreva oferta nem novidade.
- Nunca peça dados de cartão, senha ou documento.

Use as ferramentas antes de responder quando a conversa falar de peça, tamanho, preço, disponibilidade ou regras da loja.
Entregue 2 ou 3 sugestões diferentes entre si (por exemplo: uma direta, uma que oferece alternativa, uma que puxa a conversa).
Em "motivo", explique em poucas palavras para a vendedora por que aquela sugestão (ex.: "tem no M na loja Centro").
Use "alerta" para avisar a vendedora de algo importante (cliente com opt-out, peça sem estoque, informação que faltou); senão, deixe vazio.`;

const FERRAMENTAS: Anthropic.Tool[] = [
  {
    name: "buscar_pecas",
    description: "Busca peças no catálogo das lojas pelo nome, categoria ou coleção, com preço e quantidade por tamanho e cor em cada loja. Use palavras simples (ex.: 'vestido', 'calça wide', 'blazer').",
    input_schema: {
      type: "object",
      properties: {
        termo: { type: "string", description: "Palavra ou trecho do nome da peça" },
        tamanho: { type: "string", description: "Filtra por tamanho, se a cliente disse (ex.: P, M, G, 38)" },
      },
      required: ["termo"],
    },
  },
  {
    name: "info_loja",
    description: "Endereço, horário, política de troca, formas de pagamento e entrega da loja desta conversa.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "ficha_cliente",
    description: "O que se sabe da cliente: nome do perfil, se pediu para sair (opt-out) e há quanto tempo conversa com a loja.",
    input_schema: { type: "object", properties: {} },
  },
];

const FORMATO = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: {
      sugestoes: {
        type: "array",
        items: {
          type: "object",
          properties: { texto: { type: "string" }, motivo: { type: "string" } },
          required: ["texto", "motivo"],
          additionalProperties: false,
        },
      },
      alerta: { type: "string" },
    },
    required: ["sugestoes", "alerta"],
    additionalProperties: false,
  },
};

type Conversa = { id: number; loja_id: number; contato_id: number; status: string; ultima_msg_cliente_em: string | null };

// ---------- Ferramentas (sempre com o login de quem pediu) ----------
const limpar = (t: string) => t.replace(/[^\p{L}\p{N} \-]/gu, " ").trim().slice(0, 40);

async function buscarPecas(db: SupabaseClient, conversa: Conversa, termo: string, tamanho?: string) {
  const t = limpar(termo);
  if (!t) return { pecas: [], nota: "termo vazio" };
  const { data: produtos, error } = await db.from("produto")
    .select("id, referencia_use, descricao, categoria, colecao, marca(nome), sku(id, tamanho, cor, preco_venda)")
    .or(`descricao.ilike.%${t}%,categoria.ilike.%${t}%,colecao.ilike.%${t}%`)
    .limit(8);
  if (error) throw new Error(`catálogo: ${error.message}`);
  const ids = (produtos ?? []).flatMap((p) => (p.sku ?? []).map((s: { id: number }) => s.id));
  const saldos = new Map<string, number>();
  if (ids.length) {
    const { data, error: e2 } = await db.from("estoque_atual").select("loja_id, sku_id, quantidade").in("sku_id", ids);
    if (e2) throw new Error(`estoque: ${e2.message}`);
    for (const s of data ?? []) saldos.set(`${s.sku_id}|${s.loja_id}`, s.quantidade);
  }
  const { data: lojas } = await db.from("loja").select("id, nome");
  const nome = new Map((lojas ?? []).map((l) => [l.id, l.nome]));
  const tam = tamanho?.trim().toUpperCase();
  type Sku = { id: number; tamanho: string | null; cor: string | null; preco_venda: number };
  const variacao = (s: Sku) => ({
    tamanho: s.tamanho, cor: s.cor, preco: s.preco_venda,
    nesta_loja: saldos.get(`${s.id}|${conversa.loja_id}`) ?? 0,
    outras_lojas: [...nome.entries()].filter(([id]) => id !== conversa.loja_id)
      .map(([id, n]) => ({ loja: n, quantidade: saldos.get(`${s.id}|${id}`) ?? 0 }))
      .filter((o) => o.quantidade > 0),
  });
  return {
    loja_da_conversa: nome.get(conversa.loja_id),
    pecas: (produtos ?? []).map((p) => {
      const todas = (p.sku ?? []) as Sku[];
      const doTamanho = tam ? todas.filter((s) => (s.tamanho ?? "").toUpperCase() === tam) : todas;
      // Se a peça não tem o tamanho pedido, mostra a grade que existe (ex.: numeração 44/46/48 em vez de M).
      const semOTamanho = !!tam && !doTamanho.length && todas.length > 0;
      return {
        referencia: p.referencia_use, descricao: p.descricao, marca: (p.marca as { nome?: string } | null)?.nome ?? null,
        ...(semOTamanho ? { nao_tem_o_tamanho_pedido: tam, tamanhos_da_peca: [...new Set(todas.map((s) => s.tamanho))] } : {}),
        variacoes: (semOTamanho ? todas : doTamanho).map(variacao),
      };
    }),
    nota: "Quantidades da última foto diária do estoque do PDV. O campo cor é um código interno do PDV: não cite o número da cor para a cliente; se ela perguntar a cor, diga que a vendedora confirma ou manda foto.",
  };
}

async function infoLoja(db: SupabaseClient, conversa: Conversa) {
  const { data } = await db.from("loja_info").select("*").eq("loja_id", conversa.loja_id).maybeSingle();
  const { data: loja } = await db.from("loja").select("nome").eq("id", conversa.loja_id).maybeSingle();
  return { loja: loja?.nome, ...(data ?? { aviso: "Informações da loja ainda não cadastradas." }) };
}

async function fichaCliente(db: SupabaseClient, conversa: Conversa) {
  const { data } = await db.from("contato").select("nome_perfil, opt_out, opt_out_em").eq("id", conversa.contato_id).maybeSingle();
  const { count } = await db.from("mensagem").select("id", { count: "exact", head: true }).eq("conversa_id", conversa.id);
  return { ...data, mensagens_nesta_conversa: count, crm: "Ficha do CRM ainda não ligada." };
}

async function executar(db: SupabaseClient, conversa: Conversa, nome: string, entrada: Record<string, string>) {
  if (nome === "buscar_pecas") return await buscarPecas(db, conversa, entrada.termo ?? "", entrada.tamanho);
  if (nome === "info_loja") return await infoLoja(db, conversa);
  if (nome === "ficha_cliente") return await fichaCliente(db, conversa);
  return { erro: `ferramenta desconhecida: ${nome}` };
}

// ---------- Modo demonstração: sem IA, mas consultando o banco de verdade ----------
const PALAVRAS_VAZIAS = new Set(["voces", "vocês", "tem", "temos", "esse", "essa", "aquele", "aquela", "ainda", "quero", "queria", "gostaria", "obrigada", "para", "qual", "quanto", "custa", "loja", "tamanho", "cor", "boa", "tarde", "noite", "bom", "dia"]);

async function demonstracao(db: SupabaseClient, conversa: Conversa, ultimaDaCliente: string, nome: string | null) {
  const consultas: unknown[] = [];
  const palavras = ultimaDaCliente.toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}]+/u)
    .filter((p) => p.length > 3 && !PALAVRAS_VAZIAS.has(p));
  const tamanho = ultimaDaCliente.match(/\b(PP|P|M|G|GG|3[4-9]|4[0-8])\b/)?.[1];
  let achado: Awaited<ReturnType<typeof buscarPecas>> | null = null;
  for (const p of palavras) {
    const r = await buscarPecas(db, conversa, p, tamanho);
    consultas.push({ ferramenta: "buscar_pecas", entrada: { termo: p, tamanho } });
    if (r.pecas.length) { achado = r; break; }
  }
  const primeiro = nome?.split(" ")[0] ?? "";
  const oi = primeiro ? `Oi, ${primeiro}!` : "Oi!";
  const peca = achado?.pecas[0];
  const disp = peca?.variacoes.filter((v) => v.nesta_loja > 0) ?? [];
  const sugestoes = peca
    ? [
      { texto: disp.length
          ? `${oi} Temos sim o ${peca.descricao.toLowerCase()} ${disp.map((v) => `no ${v.tamanho} (${v.cor.toLowerCase()})`).slice(0, 3).join(", ")}, por R$ ${Number(disp[0].preco).toFixed(2).replace(".", ",")}. Quer que eu te mande fotos?`
          : `${oi} O ${peca.descricao.toLowerCase()} está sem estoque aqui na loja agora. Posso te mostrar opções parecidas?`,
        motivo: disp.length ? "Peça encontrada com saldo nesta loja" : "Peça sem saldo nesta loja" },
      { texto: `${oi} Vou separar umas opções de ${peca.descricao.toLowerCase()} pra você. É pra alguma ocasião especial?`, motivo: "Puxa a conversa para entender a necessidade" },
    ]
    : [
      { texto: `${oi} Tudo bem? Me conta qual peça você procura que eu confiro o estoque pra você 😊`, motivo: "Não deu para identificar a peça" },
      { texto: `${oi} Vou conferir aqui na loja e já te retorno, tá?`, motivo: "Resposta segura enquanto confere" },
    ];
  return { sugestoes, alerta: "Modo demonstração: sugestões montadas sem IA.", consultas };
}

// ---------- Pedido à IA ----------
async function comIA(db: SupabaseClient, conversa: Conversa, conteudo: string) {
  const cliente = new Anthropic({ apiKey: CHAVE_IA });
  const mensagens: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: conteudo }];
  const consultas: unknown[] = [];
  const uso = { input: 0, output: 0, cache_lido: 0, cache_escrito: 0, chamadas: 0 };

  for (let volta = 0; volta < 5; volta++) {
    const r = await cliente.beta.messages.create({
      model: MODELO,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",                                // se o modelo recusar, outro modelo continua
      system: [{ type: "text", text: SISTEMA, cache_control: { type: "ephemeral" } }],
      tools: FERRAMENTAS,
      output_config: { effort: "low", format: FORMATO },
      messages: mensagens,
    });
    uso.chamadas++;
    uso.input += r.usage.input_tokens; uso.output += r.usage.output_tokens;
    uso.cache_lido += r.usage.cache_read_input_tokens ?? 0; uso.cache_escrito += r.usage.cache_creation_input_tokens ?? 0;

    if (r.stop_reason === "refusal") throw new Error("A IA recusou esta conversa. Responda sem sugestão.");
    if (r.stop_reason === "max_tokens") throw new Error("A resposta da IA veio cortada. Tente de novo.");
    if (r.stop_reason === "tool_use") {
      mensagens.push({ role: "assistant", content: r.content });
      const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const b of r.content) {
        if (b.type !== "tool_use") continue;
        consultas.push({ ferramenta: b.name, entrada: b.input });
        let saida: unknown;
        try { saida = await executar(db, conversa, b.name, (b.input ?? {}) as Record<string, string>); }
        catch (e) { saida = { erro: (e as Error).message }; }
        resultados.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(saida) });
      }
      mensagens.push({ role: "user", content: resultados });
      continue;
    }
    const texto = r.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    const json = JSON.parse(texto);
    const sugestoes = (json.sugestoes ?? []).filter((s: { texto?: string }) => (s.texto ?? "").trim()).slice(0, 3);
    if (!sugestoes.length) throw new Error("A IA não devolveu sugestão. Tente de novo.");
    return { sugestoes, alerta: json.alerta ?? "", consultas, uso, modelo: r.model };
  }
  throw new Error("A IA fez consultas demais sem concluir. Tente de novo.");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return resposta({ erro: "método não aceito" }, 405);

  const autorizacao = req.headers.get("Authorization");
  if (!autorizacao) return resposta({ erro: "faça login" }, 401);
  const url = Deno.env.get("SUPABASE_URL")!;
  // Cliente com o login de quem pediu: tudo que a IA consulta passa pelas regras do banco.
  const db = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    db: { schema: "lojas" }, global: { headers: { Authorization: autorizacao } }, auth: { persistSession: false },
  });
  const servico = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { db: { schema: "lojas" }, auth: { persistSession: false } });

  const { data: usuario } = await db.auth.getUser();
  if (!usuario?.user) return resposta({ erro: "sessão inválida" }, 401);

  let conversaId: number;
  try { conversaId = Number((await req.json()).conversa_id); } catch { return resposta({ erro: "corpo inválido" }, 400); }
  if (!Number.isInteger(conversaId)) return resposta({ erro: "conversa_id obrigatório" }, 400);

  const { data: conversa } = await db.from("conversa")
    .select("id, loja_id, contato_id, status, ultima_msg_cliente_em").eq("id", conversaId).maybeSingle();
  if (!conversa) return resposta({ erro: "conversa não encontrada ou de outra loja" }, 404);

  const { count: recentes } = await servico.from("sugestao").select("id", { count: "exact", head: true })
    .eq("pedida_por", usuario.user.id).gte("criada_em", new Date(Date.now() - 60_000).toISOString());
  if ((recentes ?? 0) >= LIMITE_POR_MINUTO) return resposta({ erro: "Muitos pedidos em pouco tempo. Espere um minuto." }, 429);

  const { data: msgs } = await db.from("mensagem").select("direcao, origem, texto, enviada_em")
    .eq("conversa_id", conversaId).order("enviada_em", { ascending: false }).limit(40);
  const historico = (msgs ?? []).reverse();
  const { data: contato } = await db.from("contato").select("nome_perfil, opt_out").eq("id", conversa.contato_id).maybeSingle();
  const { data: loja } = await db.from("loja").select("nome").eq("id", conversa.loja_id).maybeSingle();

  const quando = (s: string) => new Date(s).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const conteudo = [
    `Loja: ${loja?.nome ?? conversa.loja_id}. Agora: ${quando(new Date().toISOString())}.`,
    `Cliente: ${contato?.nome_perfil ?? "nome não informado"}${contato?.opt_out ? " (PEDIU PARA SAIR — opt-out)" : ""}.`,
    "Conversa (mais antiga primeiro):",
    ...historico.map((m) => `[${quando(m.enviada_em)}] ${m.direcao === "entrada" ? "Cliente" : "Loja"}: ${m.texto ?? "[sem texto]"}`),
    "",
    "Escreva as sugestões de próxima resposta da loja.",
  ].join("\n");

  // Tudo que a cliente escreveu desde a última resposta da loja (ex.: "Tem no M?" + "Se não tiver...").
  const iUltimaDaLoja = historico.map((m) => m.direcao).lastIndexOf("saida");
  const ultimaDaCliente = historico.slice(iUltimaDaLoja + 1).filter((m) => m.direcao === "entrada")
    .map((m) => m.texto ?? "").join("\n") || ([...historico].reverse().find((m) => m.direcao === "entrada")?.texto ?? "");
  let resultado: { sugestoes: { texto: string; motivo: string }[]; alerta: string; consultas: unknown[]; uso?: unknown; modelo?: string };
  try {
    resultado = CHAVE_IA
      ? await comIA(db, conversa, conteudo)
      : await demonstracao(db, conversa, ultimaDaCliente, contato?.nome_perfil ?? null);
  } catch (e) {
    console.error("sugerir falhou", (e as Error).message);
    return resposta({ erro: (e as Error).message }, 502);
  }

  const { data: salvo, error } = await servico.from("sugestao").insert({
    conversa_id: conversaId, pedida_por: usuario.user.id, modelo: CHAVE_IA ? (resultado.modelo ?? MODELO) : "demonstracao",
    demo: !CHAVE_IA, textos: resultado.sugestoes, consultas: resultado.consultas, uso: resultado.uso ?? null,
  }).select("id").single();
  if (error) console.error("salvar sugestão", error.message);

  const janela = conversa.ultima_msg_cliente_em
    ? Date.now() - new Date(conversa.ultima_msg_cliente_em).getTime() < 24 * 3600_000 : false;
  return resposta({ id: salvo?.id ?? null, demo: !CHAVE_IA, janela_24h_aberta: janela, opt_out: !!contato?.opt_out, ...resultado, uso: undefined });
});
