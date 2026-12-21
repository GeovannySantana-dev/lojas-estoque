-- Notas de entrada da USE (rota GET /api/v1/entradas-estoque, só leitura), 21/12/2026.
-- Cada linha da rota é um item de uma nota: fornecedor, documento, chave da NF-e, produto, qtde e
-- preço de compra. As linhas viram uma compra por nota (loja + chave da NF-e, ou documento/série +
-- fornecedor quando não há chave) e os itens somados por peça.
--
-- A margem só passa a usar o custo das compras depois que os gestores CONFEREM a compra (frete e
-- impostos completados). Até lá continua no custoReal da USE, como hoje.
set search_path = lojas;

-- Fornecedor identificado pelo código dele na USE ("loja-código").
alter table fornecedor add column if not exists codigo_use text;
create unique index if not exists fornecedor_codigo_use_uk on fornecedor (codigo_use);

-- Compra = uma nota de entrada da USE.
alter table compra add column if not exists chave_entrada text;   -- chave da NF-e ou "DOC n/série F fornecedor"
alter table compra add column if not exists chave_nfe     text;
alter table compra add column if not exists data_emissao  date;
alter table compra add column if not exists loja_emissao  text;    -- código da loja emissora na USE
alter table compra drop constraint if exists compra_loja_id_documento_use_key;
create unique index if not exists compra_chave_entrada_uk on compra (loja_id, chave_entrada);

-- Linhas como vieram da USE (uma por item da nota): permitem refazer os itens sem duplicar,
-- mesmo quando uma nota vem dividida entre duas páginas ou é lida de novo no dia seguinte.
create table if not exists entrada_linha (
  compra_id     bigint not null references compra(id) on delete cascade,
  item          text not null,
  sku_id        int not null references sku(id),
  quantidade    int not null,
  custo_unit    numeric(12,4) not null,
  importacao_id bigint references importacao(id),
  primary key (compra_id, item)
);
alter table entrada_linha enable row level security;   -- sem política: só o importador (service_role)
revoke all on entrada_linha from public, anon, authenticated;

create or replace function use_gravar_entradas(p_loja text, p_linhas jsonb, p_importacao bigint)
returns jsonb language plpgsql set search_path = lojas as $$
declare
  v_loja smallint; v_dest smallint; l jsonb; v_forn int; v_fcod text; v_fnome text; v_doc text; v_chave text;
  v_compra bigint; v_sku int; v_cod text; v_cor text; v_tam text; v_ref text; v_qtd numeric; v_custo numeric;
  v_item text; tocadas bigint[] := '{}';
  n int := 0; sem_sku int := 0; criados int := 0; ignoradas int := 0; faltando text[] := '{}';
begin
  select id into v_loja from loja where codigo_use = p_loja;
  if v_loja is null then raise exception 'loja % não cadastrada', p_loja; end if;

  for l in select * from jsonb_array_elements(p_linhas) loop
    v_doc := _txt(l, 'documento');
    v_qtd := _num(l, 'qtde', 'quantidade');
    -- Sem documento ou sem quantidade positiva (estorno/ajuste): não é item de compra.
    if v_doc is null or coalesce(v_qtd, 0) <= 0 then ignoradas := ignoradas + 1; continue; end if;

    -- A peça: código do produto na USE + cor (como a foto de saldo), senão referência + tamanho + cor.
    v_cod := _txt(l, 'produto');
    v_cor := _txt(l, 'cor1');
    v_tam := _txt(l, 'tamanho');
    v_ref := _txt(l, 'referencia');
    v_sku := null;
    if v_cod is not null then
      select id into v_sku from sku where codigo_use = v_cod
      order by (cor is not distinct from v_cor) desc, (tamanho is not distinct from v_tam) desc limit 1;
    end if;
    if v_sku is null and v_ref is not null then
      select s.id into v_sku from sku s join produto p on p.id = s.produto_id
      where p.referencia_use = v_ref and s.tamanho is not distinct from v_tam
      order by (s.cor is not distinct from v_cor) desc limit 1;
    end if;
    if v_sku is null and v_ref is not null and v_cod is not null then
      insert into sku (produto_id, codigo_barras, tamanho, cor, preco_venda, codigo_use)
      values (_produto(v_ref, _txt(l, 'descricao')), 'USE-' || v_cod || coalesce('-' || v_cor, ''), v_tam, v_cor,
              _num(l, 'venda'), v_cod)
      on conflict (codigo_barras) do update set codigo_use = coalesce(sku.codigo_use, excluded.codigo_use)
      returning id into v_sku;
      criados := criados + 1;
    end if;
    if v_sku is null then
      sem_sku := sem_sku + 1;
      if cardinality(faltando) < 30 then
        faltando := faltando || concat_ws(' ', 'nota ' || v_doc, v_ref, v_tam, v_cor, 'cod ' || v_cod);
      end if;
      continue;
    end if;

    -- Loja onde a mercadoria entrou: a de destino, se for uma das nossas; senão a da consulta.
    v_dest := null;
    select id into v_dest from loja where codigo_use = _txt(l, 'lojaDestino');
    v_dest := coalesce(v_dest, v_loja);

    -- Fornecedor
    v_forn := null;
    v_fcod := case when _txt(l, 'fornecedorCodigo') is not null
                   then concat_ws('-', _txt(l, 'fornecedorLoja'), _txt(l, 'fornecedorCodigo')) end;
    v_fnome := coalesce(_txt(l, 'fornecedor'), _txt(l -> 'fornecedor', 'nome', 'razaoSocial', 'descricao'));
    if v_fcod is not null then
      insert into fornecedor (nome, codigo_use) values (coalesce(v_fnome, 'Fornecedor ' || v_fcod), v_fcod)
      on conflict (codigo_use) do update
        set nome = case when v_fnome is not null then v_fnome else fornecedor.nome end
      returning id into v_forn;
    end if;

    -- A nota
    v_chave := coalesce(_txt(l, 'chaveNfe'),
                        'DOC ' || v_doc || coalesce('/' || _txt(l, 'serieNf'), '') || ' F' || coalesce(v_fcod, '?'));
    insert into compra (loja_id, fornecedor_id, documento_use, data_entrada, data_emissao, valor_produtos,
                        chave_entrada, chave_nfe, loja_emissao, importacao_id)
    values (v_dest, v_forn, v_doc || coalesce('-' || _txt(l, 'serieNf'), ''),
            coalesce(left(_txt(l, 'dataEntrada'), 10), left(_txt(l, 'dateEmi', 'dataEmissao'), 10), current_date::text)::date,
            left(_txt(l, 'dateEmi', 'dataEmissao'), 10)::date, 0,
            v_chave, _txt(l, 'chaveNfe'), _txt(l, 'lojaEmissao'), p_importacao)
    on conflict (loja_id, chave_entrada) do update
      set fornecedor_id = coalesce(excluded.fornecedor_id, compra.fornecedor_id),
          documento_use = excluded.documento_use, data_entrada = excluded.data_entrada,
          data_emissao = coalesce(excluded.data_emissao, compra.data_emissao),
          loja_emissao = coalesce(excluded.loja_emissao, compra.loja_emissao),
          importacao_id = excluded.importacao_id
    returning id into v_compra;

    v_custo := coalesce(_num(l, 'compra', 'precoCompra'), 0);
    -- Linha da nota: nº do item + peça (não depende só do "item" vir único na nota).
    v_item := concat_ws('-', _txt(l, 'item'), v_cod, v_cor, v_tam);
    insert into entrada_linha (compra_id, item, sku_id, quantidade, custo_unit, importacao_id)
    values (v_compra, v_item, v_sku, v_qtd::int, v_custo, p_importacao)
    on conflict (compra_id, item) do update
      set sku_id = excluded.sku_id, quantidade = excluded.quantidade, custo_unit = excluded.custo_unit,
          importacao_id = excluded.importacao_id;
    if not v_compra = any(tocadas) then tocadas := tocadas || v_compra; end if;
    n := n + 1;
  end loop;

  -- Refaz os itens e o valor das notas tocadas a partir das linhas guardadas.
  delete from compra_item where compra_id = any(tocadas);
  insert into compra_item (compra_id, sku_id, quantidade, custo_unit_nota)
  select compra_id, sku_id, sum(quantidade), round(sum(quantidade * custo_unit) / sum(quantidade), 4)
  from entrada_linha where compra_id = any(tocadas)
  group by compra_id, sku_id having sum(quantidade) > 0;
  update compra c
     set valor_produtos = coalesce((select round(sum(e.quantidade * e.custo_unit), 2)
                                    from entrada_linha e where e.compra_id = c.id), 0)
   where c.id = any(tocadas);

  return jsonb_build_object('linhas', n, 'notas', cardinality(tocadas), 'ignoradas', ignoradas,
                            'itens_sem_sku', sem_sku, 'skus_criados', criados, 'faltando', to_jsonb(faltando));
end $$;

revoke all on function use_gravar_entradas(text, jsonb, bigint) from public, anon, authenticated;
grant execute on function use_gravar_entradas(text, jsonb, bigint) to service_role;

-- Margem: custo das compras só quando os gestores conferiram frete e impostos; senão o custoReal da USE.
create or replace view margem_sku with (security_invoker = true) as
with custo_compra as (
  select ci.sku_id,
         sum(ci.quantidade * ci.custo_chegada_unit) / nullif(sum(ci.quantidade), 0) as custo_medio
  from compra_item_custo ci join compra c on c.id = ci.compra_id
  where c.custos_conferidos
  group by ci.sku_id),
custo_use as (
  select sku_id, avg(custo_real) filter (where custo_real > 0) as custo_medio
  from sku_custo_use group by sku_id)
select s.id as sku_id, p.descricao, m.nome as marca, f.nome as fornecedor,
       s.tamanho, s.cor, s.preco_venda,
       coalesce(cc.custo_medio, cu.custo_medio) as custo_medio,
       s.preco_venda / nullif(coalesce(cc.custo_medio, cu.custo_medio), 0) as markup,
       (s.preco_venda - coalesce(cc.custo_medio, cu.custo_medio)) / nullif(s.preco_venda, 0) as margem_bruta
from sku s join produto p on p.id = s.produto_id
left join marca m on m.id = p.marca_id
left join fornecedor f on f.id = p.fornecedor_id
left join custo_compra cc on cc.sku_id = s.id
left join custo_use cu on cu.sku_id = s.id
where pode_ver_custos();
