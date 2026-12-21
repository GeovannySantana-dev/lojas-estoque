// Importador da API da USE (DSConnect). Só LÊ da USE e grava no banco das lojas.
//
// - Roda em São Paulo (a USE recusa tráfego de fora do Brasil): o pg_cron chama com
//   forceFunctionRegion=sa-east-1 e, se mesmo assim cair em outra região, a função não chama a USE.
// - Uma "rodada" por dia: lojas → saldos de cada loja → produtos alterados → vendas de cada loja
//   → notas de entrada de cada loja (se as entradas falharem, o resto da rodada não é afetado).
//   Cada chamada da função trabalha ~110 s e salva o ponto onde parou; a próxima continua.
// - Cada chamada à USE gasta créditos: tudo é contado e a rodada para no teto diário.
// - Modo "releitura": uma vez só, relê 12 meses de vendas para gravar as clientes (RFM). Venda que já
//   existe só ganha a cliente (itens e custo congelado não mudam). Teto próprio (teto_releitura).
// - Modo "descoberta": 1 registro de cada rota, guarda só os NOMES dos campos (sem valores),
//   para conferir o formato antes de ligar a rodada.
import { createClient } from "npm:@supabase/supabase-js@2";

const BASE = Deno.env.get("USE_API_BASE") ?? "https://ENDERECO-DA-API-DA-USE";   // endereço na documentação da USE
// USE_API_BASE só existe nos testes (aponta para um simulador): aí a chave pode faltar.
const CHAVE = Deno.env.get("USE_API_KEY") ?? (Deno.env.get("USE_API_BASE") ? "teste" : undefined);
const REGIAO = Deno.env.get("SB_REGION");
const ORCAMENTO_MS = 110_000;      // tempo de trabalho por chamada da função
const PAUSA_MS = 700;              // a USE aceita 100 chamadas/minuto por IP
const POR_PAGINA = 1000;           // máximo da USE
const CUSTO_ROTA: Record<string, number> = { "/api/v1/vendas": 5 };   // demais: 1 crédito

type Tarefa = {
  tipo: "lojas" | "saldos" | "produtos" | "vendas" | "entradas";
  loja?: string; pagina: number; feito: boolean; linhas: number;
  de?: string; ate?: string; todos?: boolean; obs?: unknown; so_cliente?: boolean;
};
// deno-lint-ignore no-explicit-any
type Rodada = { id: number; dia: string; status: string; chamadas: number; creditos: number; tarefas: Tarefa[]; detalhe: any };

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  db: { schema: "lojas" }, auth: { persistSession: false },
});
const json = (corpo: unknown, status = 200) => Response.json(corpo, { status });
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hojeSP = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const somaDias = (dia: string, n: number) => new Date(Date.parse(dia) + n * 86400_000).toISOString().slice(0, 10);

class Parada extends Error { constructor(msg: string, public fatal = false) { super(msg); } }

// Lista de uma resposta paginada, qualquer que seja o "envelope".
// deno-lint-ignore no-explicit-any
function lista(j: any): any[] {
  if (Array.isArray(j)) return j;
  if (j && typeof j === "object") {
    for (const k of ["itens", "items", "data", "dados", "registros", "resultado", "result", "content"]) {
      if (Array.isArray(j[k])) return j[k];
    }
    const a = Object.values(j).find(Array.isArray);
    if (a) return a as unknown[];
  }
  return [];
}

// Só a forma (nomes e tipos), nunca os valores: é o que a descoberta guarda.
function forma(v: unknown, nivel = 0): unknown {
  if (Array.isArray(v)) return v.length ? [forma(v[0], nivel + 1)] : [];
  if (v && typeof v === "object") {
    if (nivel > 3) return "objeto";
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, forma(x, nivel + 1)]));
  }
  return v === null ? "null" : typeof v;
}

// Uma chamada à USE, com contagem de créditos e teto.
async function chamarUse(r: { chamadas: number; creditos: number }, teto: number, rota: string, params: Record<string, string | number>) {
  const custo = CUSTO_ROTA[rota] ?? 1;
  if (r.creditos + custo > teto) throw new Parada(`teto de ${teto} créditos do dia atingido`);
  const url = new URL(BASE + rota);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const resp = await fetch(url, { headers: { "X-Api-Key": CHAVE!, Accept: "application/json" } });
  const corpo = new Uint8Array(await resp.arrayBuffer());
  r.chamadas += 1;
  r.creditos += custo + Math.floor(corpo.byteLength / 102_400);   // estimativa: o portal é a conta oficial
  await dormir(PAUSA_MS);
  if (resp.status === 401 || resp.status === 403) throw new Parada(`USE recusou a chave (${resp.status}) em ${rota}`, true);
  if (resp.status === 429) throw new Parada("USE pediu para esperar (429); continua na próxima chamada");
  if (resp.status === 204) return { status: 204, bytes: 0, dados: [] };
  if (!resp.ok) throw new Parada(`USE respondeu ${resp.status} em ${rota}`);
  const texto = new TextDecoder().decode(corpo);
  return { status: resp.status, bytes: corpo.byteLength, dados: texto ? JSON.parse(texto) : [] };
}

async function config(): Promise<Record<string, string>> {
  const { data, error } = await db.from("importador_config").select("chave, valor");
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((c) => [c.chave, c.valor]));
}

// ---------- Descoberta: 1 registro de cada rota, só a forma ----------
async function descoberta(teto: number) {
  const r = { chamadas: 0, creditos: 0 };
  const hoje = hojeSP();
  const rotas: Record<string, unknown> = {};
  const tentar = async (nome: string, rota: string, params: Record<string, string | number>) => {
    try {
      const x = await chamarUse(r, teto, rota, params);
      rotas[nome] = { status: x.status, bytes: x.bytes, envelope: Array.isArray(x.dados) ? "lista" : forma(x.dados, 3), campos: forma(lista(x.dados)[0] ?? null) };
      return lista(x.dados);
    } catch (e) {
      rotas[nome] = { erro: (e as Error).message };
      if (e instanceof Parada && e.fatal) throw e;
      return [];
    }
  };
  let erro: string | null = null;
  try {
    await tentar("me", "/api/v1/me", {});
    const lojas = await tentar("lojas", "/api/v1/lojas", { itensPorPagina: 1, pagina: 1 });
    // deno-lint-ignore no-explicit-any
    const loja = (lojas[0] as any)?.codigo ?? 1;
    await tentar("saldos", "/api/v2/saldos", { loja, todosProdutos: 4, itensPorPagina: 1, pagina: 1 });
    await tentar("produtos", "/api/v1/produtos-data-ultima-alteracao", {
      dataUltimaAlteracaoInicio: somaDias(hoje, -30), dataUltimaAlteracaoFim: hoje,
      campoOrdem: "PRODUTODES", ordem: "ASC", itensPorPagina: 1, pagina: 1 });
    await tentar("vendas", "/api/v1/vendas", {
      dataVendaInicio: somaDias(hoje, -7), dataVendaFim: hoje, loja, campoOrdem: "DATA", ordem: "DESC",
      itensPorPagina: 1, pagina: 1 });
  } catch (e) { erro = (e as Error).message; }
  await db.from("importacao").insert({
    tipo: "descoberta", origem: "api_use", status: erro ? "erro" : "ok", chamadas: r.chamadas, creditos: r.creditos,
    terminado_em: new Date().toISOString(), detalhe: { rotas, erro },
  });
  return { modo: "descoberta", ...r, erro, rotas };
}

// ---------- Descoberta das notas de entrada: 1 página por loja, só forma e totais ----------
// Guarda os nomes dos campos e contagens (notas, lojas, fornecedores, datas), nunca as linhas.
async function descobertaEntradas(teto: number) {
  const r = { chamadas: 0, creditos: 0 };
  const hoje = hojeSP();
  const { data: lojas } = await db.from("loja").select("codigo_use").eq("ativa", true).order("codigo_use");
  const conta = (xs: unknown[]) => xs.reduce((m: Record<string, number>, x) => {
    const k = String(x ?? "null"); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const resumo: Record<string, unknown> = {};
  let erro: string | null = null;
  try {
    for (const { codigo_use: loja } of lojas ?? []) {
      try {
        const x = await chamarUse(r, teto, "/api/v1/entradas-estoque", {
          dataInicio: `${somaDias(hoje, -30)}T00:00:00`, dataFim: `${hoje}T23:59:59`, loja,
          itensPorPagina: POR_PAGINA, pagina: 1 });
        // deno-lint-ignore no-explicit-any
        const ls = lista(x.dados) as any[];
        const datas = ls.map((l) => String(l.dataEntrada ?? "").slice(0, 10)).filter(Boolean).sort();
        resumo[loja] = {
          status: x.status, bytes: x.bytes, envelope: Array.isArray(x.dados) ? "lista" : forma(x.dados, 3),
          campos: forma(ls[0] ?? null), linhas: ls.length,
          notas: new Set(ls.map((l) => `${l.documento}|${l.serieNf}|${l.fornecedorCodigo}`)).size,
          com_chave_nfe: ls.filter((l) => l.chaveNfe).length,
          movimentos: new Set(ls.map((l) => `${l.movimentoLoja}|${l.movimento}`)).size,
          emissao_destino: conta(ls.map((l) => `${l.lojaEmissao}>${l.lojaDestino}`)),
          tipos: conta(ls.map((l) => l.tipo)), modelos_nf: conta(ls.map((l) => l.modeloNf)),
          fornecedores: conta(ls.map((l) => l.fornecedor)),
          qtde_nao_positiva: ls.filter((l) => !(Number(l.qtde) > 0)).length,
          pecas: ls.reduce((s, l) => s + (Number(l.qtde) || 0), 0),
          valor_compra: Math.round(ls.reduce((s, l) => s + (Number(l.qtde) || 0) * (Number(l.compra) || 0), 0)),
          sem_compra: ls.filter((l) => !(Number(l.compra) > 0)).length,
          primeira_data: datas[0] ?? null, ultima_data: datas[datas.length - 1] ?? null,
        };
      } catch (e) {
        resumo[loja] = { erro: (e as Error).message };
        if (e instanceof Parada && e.fatal) throw e;
      }
    }
  } catch (e) { erro = (e as Error).message; }
  await db.from("importacao").insert({
    tipo: "descoberta", origem: "api_use", status: erro ? "erro" : "ok", chamadas: r.chamadas, creditos: r.creditos,
    terminado_em: new Date().toISOString(), detalhe: { entradas: resumo, erro },
  });
  return { modo: "descoberta-entradas", ...r, erro, entradas: resumo };
}

// ---------- Rodada diária ----------
async function rodadaDoDia(cfg: Record<string, string>): Promise<Rodada> {
  const dia = hojeSP();
  const { data: existe } = await db.from("importacao").select("id, dia, status, chamadas, creditos, tarefas, detalhe")
    .eq("tipo", "rodada").eq("dia", dia).maybeSingle();
  if (existe) return existe as Rodada;

  // Primeira rodada da história: catálogo inteiro e histórico de vendas. Depois: só o que mudou.
  const { data: ultima } = await db.from("importacao").select("dia").eq("tipo", "rodada").eq("status", "ok")
    .order("dia", { ascending: false }).limit(1).maybeSingle();
  const primeira = !ultima;
  const desde = primeira ? somaDias(dia, -Number(cfg.historico_vendas_dias ?? 90)) : somaDias(ultima!.dia, -1);
  const detalhe = { primeira, desde };
  const { data, error } = await db.from("importacao").insert({
    tipo: "rodada", origem: "api_use", dia, periodo_de: desde, periodo_ate: dia, detalhe,
    tarefas: [{ tipo: "lojas", pagina: 1, feito: false, linhas: 0 }],
  }).select("id, dia, status, chamadas, creditos, tarefas, detalhe").single();
  if (error) {   // outra chamada criou ao mesmo tempo
    const { data: d } = await db.from("importacao").select("id, dia, status, chamadas, creditos, tarefas, detalhe")
      .eq("tipo", "rodada").eq("dia", dia).single();
    return d as Rodada;
  }
  return data as Rodada;
}

async function salvar(r: Rodada, extra: Record<string, unknown> = {}) {
  const { error } = await db.from("importacao").update({
    chamadas: r.chamadas, creditos: r.creditos, tarefas: r.tarefas, detalhe: r.detalhe,
    linhas_lidas: r.tarefas.reduce((s, t) => s + t.linhas, 0), ...extra,
  }).eq("id", r.id);
  if (error) throw error;
}

async function rpc(nome: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(nome, args);
  if (error) throw new Error(`${nome}: ${error.message}`);
  return data;
}

// Executa uma página de uma tarefa. Devolve true quando a tarefa acabou.
async function passo(r: Rodada, t: Tarefa, teto: number, cfg: Record<string, string>): Promise<boolean> {
  const pag = { itensPorPagina: POR_PAGINA, pagina: t.pagina };
  if (t.tipo === "lojas") {
    const x = await chamarUse(r, teto, "/api/v1/lojas", pag);
    const ls = lista(x.dados);
    await rpc("use_gravar_lojas", { p_linhas: ls });
    t.linhas += ls.length;
    if (ls.length < POR_PAGINA) {
      // Monta as tarefas das lojas ativas.
      const { data: lojas } = await db.from("loja").select("codigo_use").eq("ativa", true).order("codigo_use");
      const cods = (lojas ?? []).map((l) => l.codigo_use as string);
      const { primeira, desde } = r.detalhe;
      r.tarefas.push(...cods.map((loja): Tarefa => ({ tipo: "saldos", loja, pagina: 1, feito: false, linhas: 0, todos: primeira })));
      r.tarefas.push({ tipo: "produtos", pagina: 1, feito: false, linhas: 0, de: primeira ? somaDias(r.dia, -365) : desde, ate: r.dia });
      r.tarefas.push(...cods.map((loja): Tarefa => ({ tipo: "vendas", loja, pagina: 1, feito: false, linhas: 0, de: desde, ate: r.dia })));
      // Notas de entrada: na primeira vez, o mesmo histórico das vendas; depois, os últimos 7 dias
      // (a nota pode ser lançada dias depois da emissão; ler de novo não duplica).
      const { count } = await db.from("compra").select("id", { count: "exact", head: true });
      const deEntradas = count ? somaDias(r.dia, -7) : somaDias(r.dia, -Number(cfg.historico_vendas_dias ?? 90));
      r.tarefas.push(...cods.map((loja): Tarefa => ({ tipo: "entradas", loja, pagina: 1, feito: false, linhas: 0, de: deEntradas, ate: r.dia })));
      return true;
    }
  } else if (t.tipo === "saldos") {
    // Só saldo diferente de zero (quem não aparece ficou zerado; a foto do dia substitui a anterior).
    // O catálogo inteiro (todosProdutos=3) passa de 50 mil linhas por loja e gastaria crédito à toa:
    // peça vendida sem saldo hoje é criada a partir da própria venda.
    const x = await chamarUse(r, teto, "/api/v2/saldos", { loja: t.loja!, todosProdutos: 4, ...pag });
    const ls = lista(x.dados);
    const fim = ls.length < POR_PAGINA;
    const o = await rpc("use_gravar_saldos", { p_loja: t.loja, p_data: r.dia, p_linhas: ls, p_ultima: fim });
    t.linhas += ls.length; t.obs = o;
    if (fim) return true;
  } else if (t.tipo === "produtos") {
    const x = await chamarUse(r, teto, "/api/v1/produtos-data-ultima-alteracao", {
      dataUltimaAlteracaoInicio: t.de!, dataUltimaAlteracaoFim: t.ate!, campoOrdem: "PRODUTODES", ordem: "ASC", ...pag });
    const ls = lista(x.dados);
    await rpc("use_gravar_produtos", { p_linhas: ls });
    t.linhas += ls.length;
    if (ls.length < POR_PAGINA) return true;
  } else if (t.tipo === "vendas") {
    const x = await chamarUse(r, teto, "/api/v1/vendas", {
      dataVendaInicio: t.de!, dataVendaFim: t.ate!, loja: t.loja!, campoOrdem: "DATA", ordem: "ASC", ...pag });
    const ls = lista(x.dados);
    const o = await rpc("use_gravar_vendas", { p_loja: t.loja, p_linhas: ls, p_importacao: r.id,
                                               p_so_cliente: t.so_cliente ?? false }) as Record<string, number>;
    t.linhas += ls.length;
    // deno-lint-ignore no-explicit-any
    const ant = (t.obs ?? {}) as any;
    t.obs = { vendas: (ant.vendas ?? 0) + o.vendas, itens: (ant.itens ?? 0) + o.itens,
              so_cliente: (ant.so_cliente ?? 0) + (o.so_cliente ?? 0),
              itens_sem_sku: (ant.itens_sem_sku ?? 0) + o.itens_sem_sku, faltando: o.faltando };
    if (ls.length < POR_PAGINA) return true;
  } else if (t.tipo === "entradas") {
    const x = await chamarUse(r, teto, "/api/v1/entradas-estoque", {
      dataInicio: `${t.de}T00:00:00`, dataFim: `${t.ate}T23:59:59`, loja: t.loja!, ...pag });
    const ls = lista(x.dados);
    const o = await rpc("use_gravar_entradas", { p_loja: t.loja, p_linhas: ls, p_importacao: r.id }) as Record<string, number>;
    t.linhas += ls.length;
    // deno-lint-ignore no-explicit-any
    const ant = (t.obs ?? {}) as any;
    t.obs = { linhas: (ant.linhas ?? 0) + o.linhas, notas: (ant.notas ?? 0) + o.notas,
              ignoradas: (ant.ignoradas ?? 0) + o.ignoradas, itens_sem_sku: (ant.itens_sem_sku ?? 0) + o.itens_sem_sku,
              faltando: o.faltando };
    if (ls.length < POR_PAGINA) return true;
  }
  t.pagina += 1;
  return false;
}

async function rodada(cfg: Record<string, string>) {
  const r = await rodadaDoDia(cfg);
  if (r.status !== "processando") return { modo: "rodada", dia: r.dia, status: r.status, nada_a_fazer: true };
  const teto = Number(r.detalhe.primeira ? cfg.teto_primeira_rodada ?? 1500 : cfg.teto_creditos_dia ?? 400);
  return await executar(r, teto, cfg, "rodada");
}

// ---------- Releitura do histórico (clientes para o RFM), uma vez só ----------
async function releitura(cfg: Record<string, string>) {
  const campos = "id, dia, status, chamadas, creditos, tarefas, detalhe";
  let { data: r } = await db.from("importacao").select(campos).eq("tipo", "releitura")
    .order("id", { ascending: false }).limit(1).maybeSingle();
  if (!r) {
    const dia = hojeSP();
    const meses = Number(cfg.releitura_meses ?? 12);
    const { data: lojas } = await db.from("loja").select("codigo_use").eq("ativa", true).order("codigo_use");
    const tarefas: Tarefa[] = [];
    for (const l of lojas ?? []) {
      for (let i = meses; i >= 1; i--) {   // do mais antigo para o mais novo, ~1 mês por tarefa
        const de = somaDias(dia, -Math.round(i * 30.5));
        const ate = i === 1 ? dia : somaDias(dia, -Math.round((i - 1) * 30.5) - 1);
        tarefas.push({ tipo: "vendas", loja: l.codigo_use as string, pagina: 1, feito: false, linhas: 0, de, ate, so_cliente: true });
      }
    }
    const ins = await db.from("importacao").insert({
      tipo: "releitura", origem: "api_use", dia, periodo_de: tarefas[0]?.de, periodo_ate: dia,
      detalhe: { meses }, tarefas,
    }).select(campos).single();
    if (ins.error) throw ins.error;
    r = ins.data;
  }
  const rr = r as Rodada;
  if (rr.status !== "processando") return { modo: "releitura", status: rr.status, nada_a_fazer: true };
  return await executar(rr, Number(cfg.teto_releitura ?? 1200), cfg, "releitura");
}

async function executar(r: Rodada, teto: number, cfg: Record<string, string>, modo: string) {
  const t0 = Date.now();
  const { data: travou } = await db.rpc("use_travar", { p_id: r.id, p_segundos: 180 });
  if (!travou) return { modo, dia: r.dia, ocupada: true };
  let aviso: string | null = null;
  try {
    for (const t of r.tarefas) {
      while (!t.feito) {
        if (Date.now() - t0 > ORCAMENTO_MS) { await salvar(r); return { modo, dia: r.dia, continua: true, creditos: r.creditos }; }
        try {
          t.feito = await passo(r, t, teto, cfg);
        } catch (e) {
          // As entradas são a última etapa e não podem derrubar a rodada: anota o erro e segue.
          // Chave recusada (fatal) e "espere" (429) seguem o caminho normal.
          const espera = e instanceof Parada && !e.fatal && e.message.startsWith("USE pediu");
          if (t.tipo !== "entradas" || (e instanceof Parada && e.fatal) || espera) throw e;
          t.obs = { ...((t.obs ?? {}) as object), erro: (e as Error).message };
          t.feito = true;
        }
        await salvar(r);
      }
    }
    await salvar(r, { status: "ok", terminado_em: new Date().toISOString() });
    if (modo === "releitura") await rpc("calcular_rfm", {});
    return { modo, dia: r.dia, status: "ok", chamadas: r.chamadas, creditos: r.creditos };
  } catch (e) {
    aviso = (e as Error).message;
    const fatal = e instanceof Parada ? e.fatal : true;
    r.detalhe = { ...r.detalhe, aviso, aviso_em: new Date().toISOString() };
    // Teto atingido, chave recusada ou erro de gravação: para o dia (alguém precisa olhar).
    // 429 e falha passageira da USE: continua na próxima chamada.
    const passageiro = e instanceof Parada && !fatal && !aviso.startsWith("teto");
    await salvar(r, passageiro ? {} : { status: "erro", terminado_em: new Date().toISOString() });
    return { modo, dia: r.dia, aviso, continua: passageiro, creditos: r.creditos };
  } finally {
    await db.rpc("use_destravar", { p_id: r.id });
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ erro: "método não aceito" }, 405);
  const cfg = await config();
  if (!cfg.segredo || req.headers.get("x-importador") !== cfg.segredo) return json({ erro: "não autorizado" }, 401);
  if (REGIAO && REGIAO !== "sa-east-1" && !Deno.env.get("USE_API_BASE")) {
    return json({ erro: `rodando em ${REGIAO}; a USE só aceita chamadas do Brasil` }, 409);
  }
  if (!CHAVE) return json({ erro: "falta o segredo USE_API_KEY no Supabase" }, 503);

  let corpo: { modo?: string } = {};
  try { corpo = await req.json(); } catch { /* sem corpo = rodada */ }
  try {
    if (corpo.modo === "descoberta") return json(await descoberta(Number(cfg.teto_creditos_dia ?? 400)));
    if (corpo.modo === "descoberta-entradas") return json(await descobertaEntradas(20));
    if (cfg.ligado !== "true") return json({ modo: corpo.modo ?? "rodada", parado: "importador desligado (importador_config.ligado)" });
    if (corpo.modo === "releitura") return json(await releitura(cfg));
    return json(await rodada(cfg));
  } catch (e) {
    console.error("importar-use", e);
    return json({ erro: (e as Error).message }, 500);
  }
});
