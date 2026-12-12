// SÓ PARA TESTE: imita a API da USE com dados fictícios, para testar o importar-use
// de ponta a ponta sem gastar créditos. Publicar só durante o teste e apagar depois.
const POR_LOJA = 1500;   // força 2 páginas de saldo na primeira rodada

Deno.serve((req) => {
  const u = new URL(req.url);
  if (!req.headers.get("X-Api-Key")) return Response.json({ erro: "sem chave" }, { status: 401 });
  const rota = u.pathname.replace(/^.*\/use-simulador/, "");
  const q = (k: string) => u.searchParams.get(k) ?? "";
  const pag = Number(q("pagina") || 1), tam = Number(q("itensPorPagina") || 10);
  const pagina = <T>(xs: T[]) => xs.slice((pag - 1) * tam, pag * tam);

  if (rota === "/api/v1/me") return Response.json({ rede: "SIMULADA", lojas: [901, 902] });
  if (rota === "/api/v1/lojas") {
    return Response.json(pagina([{ codigo: 901, nome: "SIMULADA A" }, { codigo: 902, nome: "SIMULADA B" }]));
  }
  if (rota === "/api/v2/saldos") {
    const loja = Number(q("loja"));
    const todos = q("todosProdutos") === "3";
    const n = todos ? POR_LOJA : 1200;
    const linhas = Array.from({ length: n }, (_, i) => ({
      loja, referencia: `SIM-${Math.floor(i / 5)}`, cor: ["PRETO", "BEGE"][i % 2], tamanho: ["P", "M", "G", "GG", "U"][i % 5],
      saldo: todos && i >= 1200 ? 0 : (i % 7) + 1, precoCompra: 40, precoVenda: 129.9, precoVendaAtual: 119.9, custoReal: 50 + (i % 3),
      produtoloja: loja, produto: 100000 + i, codBarra: `SIM${String(i).padStart(10, "0")}`, codigoOld: null,
      produtoCodigoUnico: `U${i}`,
    }));
    return Response.json({ totalRegistros: n, itens: pagina(linhas) });   // envelope diferente de propósito
  }
  if (rota === "/api/v1/produtos-data-ultima-alteracao") {
    return Response.json(pagina(Array.from({ length: 300 }, (_, i) => ({
      referencia: `SIM-${i}`, descricao: `PECA SIMULADA ${i}`, marca: ["MARCA SIM A", "MARCA SIM B"][i % 2],
      colecao: "VERAO 27", departamento: "VESTIDOS", ativo: true }))));
  }
  if (rota === "/api/v1/vendas") {
    const loja = Number(q("loja"));
    const vendas = Array.from({ length: 30 }, (_, i) => ({
      loja, codigo: loja * 10000 + i, emissao: "2026-12-10T00:00:00", hora: "14:30:00", valorTotal: 239.8,
      excluido: i === 0 ? "S" : "N", cliente: { nome: "NAO GRAVAR", cpf: "00000000000" },
      itens: [
        { codBarra: `SIM${String(i).padStart(10, "0")}`, quantidade: 2, precoUnitario: 119.9, desconto: 0 },
        ...(i === 1 ? [{ codBarra: "DESCONHECIDO1", quantidade: 1, precoUnitario: 10 }] : []),
      ],
    }));
    return Response.json(pagina(vendas));
  }
  return Response.json({ erro: "rota não simulada" }, { status: 404 });
});
