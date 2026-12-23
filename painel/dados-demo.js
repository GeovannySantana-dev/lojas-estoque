// Dados FICTÍCIOS para ver o painel sem tocar no banco (modo demonstração).
// Imita as mesmas visões do Supabase: lucro_realizado_dia, margem_sku, giro_sku,
// compra_resumo, importacao, parametro e a conferência de saldo. Nada aqui é real.

import { equipeDemo } from './equipe.js?v=20261223a';
function sorteio(semente) {           // gerador determinístico: a demo é sempre igual
  let a = semente >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dia = (d) => d.toISOString().slice(0, 10);
const somaDias = (d, n) => new Date(d.getTime() + n * 86400000);

function conferenciaDemo(lojas, skus, hoje) {
  const r = sorteio(77);
  const dias = []; const itens = [];
  for (let n = 4; n >= 0; n--) {
    const data = dia(somaDias(hoje, -n)); const anterior = dia(somaDias(hoje, -n - 1));
    for (const loja of lojas) {
      const qtd = Math.floor(r() * 5);
      const meus = [];
      for (let i = 0; i < qtd; i++) {
        const s = skus[Math.floor(r() * skus.length)];
        const saldo_anterior = 1 + Math.floor(r() * 6); const vendido = Math.floor(r() * 2);
        const diferenca = r() < 0.4 ? 1 + Math.floor(r() * 3) : -1 - Math.floor(r() * 2);
        const saldo_atual = saldo_anterior - vendido + diferenca;
        if (meus.some((x) => x.sku_id === s.sku_id)) continue;
        meus.push({ loja_id: loja.id, data, anterior, sku_id: s.sku_id, referencia: s.referencia_use, descricao: s.descricao,
          cor: s.cor, tamanho: s.tamanho, saldo_anterior, vendido, saldo_esperado: saldo_anterior - vendido, saldo_atual, diferenca });
      }
      itens.push(...meus);
      dias.push({ loja_id: loja.id, data, anterior, pecas_com_diferenca: meus.length,
        entraram_sem_compra_lida: meus.filter((x) => x.diferenca > 0).reduce((t, x) => t + x.diferenca, 0),
        sairam_sem_venda: meus.filter((x) => x.diferenca < 0).reduce((t, x) => t - x.diferenca, 0),
        skus_negativos: 4 + (loja.id % 2), pecas_negativas: 9 + (loja.id % 2) * 3 });
    }
  }
  return { dias, itens };
}

// Clientes fictícias com as mesmas regras de RFM do banco (calcular_rfm).
function clientesDemo(lojas, modelos, hoje, gestor) {
  const r = sorteio(4242);
  const nomes = ['ANA', 'BEATRIZ', 'CAMILA', 'DANIELA', 'ELISA', 'FERNANDA', 'GABRIELA', 'HELENA', 'ISABELA', 'JULIANA',
    'LARISSA', 'MARIANA', 'NATÁLIA', 'PATRÍCIA', 'RAFAELA', 'SOFIA', 'TATIANE', 'VANESSA'];
  const sobren = ['EXEMPLO', 'FICTÍCIA', 'MODELO', 'TESTE', 'DEMONSTRAÇÃO'];
  const segmento = (rr, f) => (rr >= 4 && f >= 4 ? 'Campeãs' : rr >= 3 && f >= 3 ? 'Fiéis' : rr >= 4 && f === 1 ? 'Novas'
    : rr >= 4 ? 'Promissoras' : rr === 3 ? 'Precisam de atenção' : f >= 4 ? 'Não pode perder' : f === 3 ? 'Em risco'
    : rr === 2 ? 'Hibernando' : 'Perdidas');
  const clientes = []; const itens = [];
  for (let id = 1; id <= 420; id++) {
    const compras = r() < 0.55 ? 1 : r() < 0.6 ? 2 : r() < 0.6 ? 3 : 4 + Math.floor(r() * 5);
    const dias = Math.floor(Math.pow(r(), 1.6) * 360);
    const intervalo = compras > 1 ? Math.min(120, Math.max(30, Math.round((360 - dias) / compras * r() + 20))) : 45;
    const ultima = dia(somaDias(hoje, -dias));
    const primeira = dia(somaDias(hoje, -Math.min(364, dias + (compras - 1) * intervalo)));
    const rr = dias <= 30 ? 5 : dias <= 60 ? 4 : dias <= 120 ? 3 : dias <= 240 ? 2 : 1;
    const f = compras >= 6 ? 5 : compras >= 4 ? 4 : compras;
    const pecas = compras + Math.floor(r() * compras * 2);
    const valor = Math.round(pecas * (90 + r() * 110));
    const nome = `${nomes[Math.floor(r() * nomes.length)]} ${sobren[Math.floor(r() * sobren.length)]}`;
    clientes.push({
      cliente_id: id, nome, telefone: r() < 0.93 ? `6799990${String(10000 + id).slice(1)}` : null, nao_contatar: r() < 0.02, cidade: 'Cidade Exemplo',
      loja_id: lojas[id % lojas.length].id, primeira_compra: primeira, ultima_compra: ultima, dias, compras, pecas, r: rr, f,
      segmento: segmento(rr, f), intervalo_dias: intervalo, recompra_em: dia(somaDias(hoje, intervalo - dias)),
      ultima_recompra: null, ultimo_pos_compra: null, valor: gestor ? valor : null, m: null, cpf: gestor ? `000000${String(10000 + id).slice(1)}` : null,
    });
    const n = 1 + Math.floor(r() * 2);
    for (let i = 0; i < n; i++) {
      itens.push({ cliente_id: id, dia: ultima, descricao: modelos[Math.floor(r() * modelos.length)].toUpperCase(), cor: 'PRETO', tamanho: 'M', quantidade: 1 });
    }
  }
  // Quintis de valor (só gestor), como o ntile(5) do banco.
  if (gestor) [...clientes].sort((a, b) => a.valor - b.valor).forEach((c, i, l) => { c.m = 1 + Math.floor((i * 5) / l.length); });
  return { clientes, itens };
}

export function criarDemo() {
  const r = sorteio(2026);
  const hoje = new Date(); hoje.setHours(12, 0, 0, 0);
  const escolhe = (lista) => lista[Math.floor(r() * lista.length)];

  const lojas = [{ id: 1, nome: 'Loja Centro (fictícia)', nome_cliente: 'Loja Exemplo Centro', prefixo_usuario: 1}, { id: 2, nome: 'Loja Shopping (fictícia)', nome_cliente: 'Loja Exemplo Shopping', prefixo_usuario: 2}];
  const marcas = ['Marca Aurora', 'Marca Brisa', 'Marca Coral', 'Marca Duna'];
  const fornecedores = [
    { id: 1, nome: 'Confecção Exemplo Brás', uf: 'SP' },
    { id: 2, nome: 'Atacado Exemplo Bom Retiro', uf: 'SP' },
    { id: 3, nome: 'Malharia Exemplo', uf: 'SP' },
  ];
  const modelos = ['Vestido midi', 'Blusa cropped', 'Calça wide leg', 'Saia plissada', 'Conjunto alfaiataria',
    'Macacão longo', 'Camisa de linho', 'Short alfaiataria', 'Body canelado', 'Vestido curto',
    'Blazer oversized', 'Cardigã tricô', 'Regata básica', 'Calça pantalona', 'Jaqueta jeans', 'Top faixa'];
  const cores = ['Preto', 'Off-white', 'Verde oliva', 'Terracota', 'Azul', 'Rosa'];

  // Catálogo: produto → tamanhos/cores (sku)
  const skus = [];
  modelos.forEach((descricao, i) => {
    const custoNota = Math.round(35 + r() * 110);
    const markup = 1.9 + r() * 1.3;
    const preco = Math.round(custoNota * markup / 10) * 10 - 0.1;
    const fornecedor = fornecedores[i % fornecedores.length];
    const marca = marcas[i % marcas.length];
    const cor = escolhe(cores);
    ['P', 'M', 'G'].forEach((tamanho) => skus.push({
      sku_id: skus.length + 1, produto_id: i + 1, referencia_use: `REF-${String(i + 1).padStart(3, '0')}`,
      descricao, marca, fornecedor: fornecedor.nome, fornecedor_id: fornecedor.id, tamanho, cor,
      preco_venda: preco, custo_nota: custoNota,
      popularidade: (0.2 + r()) * (descricao === 'Blazer oversized' || descricao === 'Jaqueta jeans' ? 0.05 : 1),
    }));
  });

  let confCache = null;
  const conferencia = () => (confCache ??= conferenciaDemo(lojas, skus, hoje));

  // Compras: uma por fornecedor e loja a cada ~30 dias; as mais recentes sem frete conferido.
  const compras = [];
  const comprasItens = [];
  let idCompra = 0;
  for (const recuo of [88, 58, 26, 6]) {
    for (const loja of lojas) {
      for (const f of fornecedores) {
        if (r() < 0.35) continue;
        idCompra++;
        const itens = skus.filter((s) => s.fornecedor_id === f.id && r() < 0.7)
          .map((s) => ({ sku_id: s.sku_id, quantidade: 2 + Math.floor(r() * 6), custo_unit_nota: s.custo_nota }));
        const valor = itens.reduce((t, i) => t + i.quantidade * i.custo_unit_nota, 0);
        const conferida = recuo > 20 || r() < 0.3;
        const c = {
          id: idCompra, loja_id: loja.id, loja: loja.nome,
          documento_use: `NF ${String(40000 + idCompra * 37).padStart(6, '0')}`,
          data_entrada: dia(somaDias(hoje, -recuo - Math.floor(r() * 4))),
          fornecedor: f.nome, uf: f.uf, valor_produtos: valor,
          frete: conferida ? Math.round(valor * (0.03 + r() * 0.03)) : 0,
          impostos_entrada: conferida ? Math.round(valor * 0.12) : 0,
          outras_despesas: 0, custos_conferidos: conferida,
        };
        compras.push(c);
        itens.forEach((i) => comprasItens.push({ ...i, compra_id: c.id }));
      }
    }
  }

  function custoMedio() {
    const acc = new Map();
    for (const i of comprasItens) {
      const c = compras.find((x) => x.id === i.compra_id);
      const fator = 1 + (c.frete + c.impostos_entrada + c.outras_despesas) / c.valor_produtos;
      const a = acc.get(i.sku_id) || { q: 0, v: 0 };
      a.q += i.quantidade; a.v += i.quantidade * i.custo_unit_nota * fator;
      acc.set(i.sku_id, a);
    }
    return acc;
  }

  // Vendas diárias dos últimos 90 dias (custo congelado no dia, como faria o importador).
  const vendas = [];               // {dia, loja_id, sku_id, quantidade, receita}
  for (let d = 89; d >= 0; d--) {
    const data = somaDias(hoje, -d);
    const fimDeSemana = [0, 6].includes(data.getDay());
    for (const loja of lojas) {
      const n = Math.floor((fimDeSemana ? 9 : 5) * (loja.id === 2 ? 1.3 : 1) * (0.6 + r() * 0.8));
      for (let k = 0; k < n; k++) {
        const s = skus[Math.floor(r() * skus.length)];
        if (r() > s.popularidade) continue;
        const desconto = r() < 0.15 ? Math.round(s.preco_venda * 0.1) : 0;
        vendas.push({ dia: dia(data), loja_id: loja.id, sku_id: s.sku_id, quantidade: 1, receita: s.preco_venda - desconto, em: data });
      }
    }
  }
  const medioNoInicio = custoMedio();
  vendas.forEach((v) => {
    const a = medioNoInicio.get(v.sku_id);
    v.custo = a ? a.v / a.q : null;       // sem compra registrada = item sem custo
  });

  const parametros = { imposto_venda_pct: 6, taxa_cartao_pct: 3, comissao_pct: 0, giro_alto_mes: 1, lucro_bom_pct: 15 };
  // Despesas fictícias de cada loja (as reais vêm da tabela loja_despesa).
  const despesas = [
    { loja_id: 1, fixas_mes: 9000, fixas_pct: 0.30, variaveis_pct: 0.10, entrada_pct: 0.05, referencia: 'Valores fictícios' },
    { loja_id: 2, fixas_mes: 12000, fixas_pct: 0.33, variaveis_pct: 0.11, entrada_pct: 0.05, referencia: 'Valores fictícios' },
  ];

  // ?demo&vendedora mostra o painel como a vendedora vê (só a aba Clientes, sem CPF e sem valores).
  const papel = new URLSearchParams(location.search).has('vendedora') ? 'vendedora' : 'gestor';
  const cli = clientesDemo(papel === 'gestor' ? lojas : lojas.slice(0, 1), modelos, hoje, papel === 'gestor');

  return {
    modo: 'demo',
    // ?demo&entrar mostra a tela de entrada; ?demo&trocar, a criação da senha.
    async sessao() {
      const q = new URLSearchParams(location.search);
      return q.has('entrar') ? null : { nome: `${papel} de exemplo`, trocarSenha: q.has('trocar') };
    },
    async entrarNumero() { throw new Error('Demonstração: a entrada não funciona aqui.'); },
    async trocarSenha() { throw new Error('Demonstração: a troca não funciona aqui.'); },
    async entrar() {},
    ...equipeDemo(),
    async papel() { return papel; },
    async clientes() { return cli.clientes; },
    async itensCliente(ids) { const s = new Set(ids); return cli.itens.filter((i) => s.has(i.cliente_id)); },
    async registrarContato() {},     // demo: nada é gravado
    async naoContatar() {},
    async sair() {},
    async lojas() { return lojas; },
    async parametros() { return parametros; },

    async lucroDia() {
      const m = new Map();
      for (const v of vendas) {
        const k = `${v.dia}|${v.loja_id}`;
        const a = m.get(k) || { dia: v.dia, loja_id: v.loja_id, receita: 0, custo: 0, lucro_bruto: 0, itens_sem_custo: 0 };
        a.receita += v.receita;
        if (v.custo == null) { a.itens_sem_custo++; a.lucro_bruto += v.receita; }
        else { a.custo += v.custo; a.lucro_bruto += v.receita - v.custo; }
        m.set(k, a);
      }
      return [...m.values()];
    },

    async despesas() { return despesas; },

    async lucroProduto(desde) {
      const m = new Map();
      for (const v of vendas) {
        if (v.dia < desde) continue;
        const s = skus[v.sku_id - 1];
        const k = `${v.dia}|${v.loja_id}|${s.produto_id}`;
        const a = m.get(k) || { dia: v.dia, loja_id: v.loja_id, produto_id: s.produto_id, referencia_use: s.referencia_use,
          descricao: s.descricao, pecas: 0, receita: 0, custo: 0, itens_sem_custo: 0 };
        a.pecas += v.quantidade; a.receita += v.receita;
        if (v.custo == null) a.itens_sem_custo++; else a.custo += v.custo;
        m.set(k, a);
      }
      return [...m.values()];
    },

    async margemSku() {
      const medio = custoMedio();
      return skus.map((s) => {
        const a = medio.get(s.sku_id);
        const custo = a ? a.v / a.q : null;
        return {
          sku_id: s.sku_id, descricao: s.descricao, marca: s.marca, fornecedor: s.fornecedor,
          tamanho: s.tamanho, cor: s.cor, preco_venda: s.preco_venda, custo_medio: custo,
          markup: custo ? s.preco_venda / custo : null,
          margem_bruta: custo ? (s.preco_venda - custo) / s.preco_venda : null,
          produto_id: s.produto_id, referencia_use: s.referencia_use,
        };
      });
    },

    async giro() {
      const margem = await this.margemSku();
      const linhas = [];
      for (const loja of lojas) {
        for (const m of margem) {
          const entradas = comprasItens.filter((i) => i.sku_id === m.sku_id &&
            compras.find((c) => c.id === i.compra_id).loja_id === loja.id).reduce((t, i) => t + i.quantidade, 0);
          const vs = vendas.filter((v) => v.sku_id === m.sku_id && v.loja_id === loja.id);
          const saldo = Math.max(0, entradas + 4 - vs.length);   // +4: estoque que já existia
          if (saldo === 0 && vs.length === 0) continue;
          const v30 = vs.filter((v) => v.em >= somaDias(hoje, -30)).length;
          const v90 = vs.length;
          const ultima = vs.length ? vs[vs.length - 1].em.toISOString() : null;
          linhas.push({
            loja_id: loja.id, loja: loja.nome, sku_id: m.sku_id, produto_id: m.produto_id,
            referencia_use: m.referencia_use, descricao: m.descricao, marca: m.marca, fornecedor: m.fornecedor,
            tamanho: m.tamanho, cor: m.cor, saldo, saldo_em: dia(hoje), vendidos_30d: v30, vendidos_90d: v90,
            ultima_venda: ultima, preco_venda: m.preco_venda, custo_medio: m.custo_medio, margem_bruta: m.margem_bruta,
            valor_custo: m.custo_medio == null ? null : saldo * m.custo_medio, valor_venda: saldo * m.preco_venda,
            cobertura_dias: v30 > 0 ? Math.round(saldo / (v30 / 30)) : null,
          });
        }
      }
      return linhas;
    },

    async compras() {
      return compras.map((c) => {
        const itens = comprasItens.filter((i) => i.compra_id === c.id);
        return {
          ...c,
          acrescimo_pct: (c.frete + c.impostos_entrada + c.outras_despesas) / c.valor_produtos,
          pecas: itens.reduce((t, i) => t + i.quantidade, 0), itens: itens.length,
        };
      }).sort((a, b) => b.data_entrada.localeCompare(a.data_entrada));
    },

    async salvarCustos(id, campos) {
      Object.assign(compras.find((c) => c.id === id), campos);
    },

    // Conferência de saldo: 5 dias por loja, poucas peças fora do esperado.
    async conferenciaDia() { return conferencia().dias; },
    async conferencia() { return conferencia().itens; },
    async saldoNegativo() {
      const m = await this.margemSku();
      return m.slice(0, 9).map((s, i) => ({ loja_id: lojas[i % 2].id, data: dia(hoje), sku_id: s.sku_id, referencia: s.referencia_use,
        descricao: s.descricao, cor: s.cor, tamanho: s.tamanho, quantidade: -1 - (i % 4) }));
    },

    async importacoes() { return []; },
  };
}
