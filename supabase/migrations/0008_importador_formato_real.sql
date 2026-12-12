-- Ajuste do importador ao formato REAL da API da USE, conferido na descoberta de 12/12/2026:
--  * código de barras vem vazio (null) e o "código único" vem como lista;
--  * marca, departamento e coleção dos produtos vêm como objetos ({codigo, descricao});
--  * itens da venda: codigo, referencia, tamanho, cores[{descricao}], qtde, prcVenda, valorLiquido,
--    vendedor{nome, cpf}. O CPF do vendedor e os dados do cliente NÃO são gravados.
set search_path = lojas;

-- Texto limpo: só valores simples (texto, número, booleano). Listas e objetos viram null.
create or replace function _txt(j jsonb, variadic chaves text[]) returns text
language sql immutable set search_path = lojas as $$
  select nullif(btrim(j ->> c), '') from unnest(chaves) c
  where jsonb_typeof(j -> c) in ('string', 'number', 'boolean') and nullif(btrim(j ->> c), '') is not null
  limit 1
$$;

-- Saldos: sem código de barras, a peça é identificada pelo código do produto na USE + cor.
create or replace function use_gravar_saldos(p_loja text, p_data date, p_linhas jsonb, p_ultima boolean)
returns jsonb language plpgsql set search_path = lojas as $$
declare
  v_loja smallint; l jsonb; v_prod int; v_sku int; v_barra text; n int := 0; sem_ref int := 0;
begin
  select id into v_loja from loja where codigo_use = p_loja;
  if v_loja is null then raise exception 'loja % não cadastrada', p_loja; end if;
  insert into saldo_foto (loja_id, data) values (v_loja, p_data) on conflict do nothing;

  for l in select * from jsonb_array_elements(p_linhas) loop
    if _txt(l, 'referencia') is null then sem_ref := sem_ref + 1; continue; end if;
    v_barra := coalesce(_txt(l, 'codBarra', 'codigoBarra'),
                        'USE-' || _txt(l, 'produto') || coalesce('-' || _txt(l, 'cor'), ''),
                        'USE-' || _txt(l, 'produtoCodigoUnico'));
    continue when v_barra is null;
    v_prod := _produto(_txt(l, 'referencia'), null);
    insert into sku (produto_id, codigo_barras, tamanho, cor, preco_venda, codigo_use, codigo_unico_use)
    values (v_prod, v_barra, _txt(l, 'tamanho'), _txt(l, 'cor'),
            _num(l, 'precoVendaAtual', 'precoVenda'), _txt(l, 'produto'), _txt(l, 'produtoCodigoUnico'))
    on conflict (codigo_barras) do update
      set tamanho = coalesce(excluded.tamanho, sku.tamanho), cor = coalesce(excluded.cor, sku.cor),
          preco_venda = coalesce(excluded.preco_venda, sku.preco_venda),
          codigo_use = coalesce(excluded.codigo_use, sku.codigo_use),
          codigo_unico_use = coalesce(excluded.codigo_unico_use, sku.codigo_unico_use)
    returning id into v_sku;
    insert into saldo_use (data, loja_id, sku_id, quantidade)
    values (p_data, v_loja, v_sku, coalesce(_num(l, 'saldo'), 0)::int)
    on conflict (data, loja_id, sku_id) do update set quantidade = excluded.quantidade;
    if _num(l, 'custoReal') is not null or _num(l, 'precoCompra') is not null then
      insert into sku_custo_use (loja_id, sku_id, custo_real, preco_compra)
      values (v_loja, v_sku, _num(l, 'custoReal'), _num(l, 'precoCompra'))
      on conflict (loja_id, sku_id) do update
        set custo_real = excluded.custo_real, preco_compra = excluded.preco_compra, atualizado_em = now();
    end if;
    n := n + 1;
  end loop;

  update saldo_foto set linhas = linhas + n, completa = completa or p_ultima
  where loja_id = v_loja and data = p_data;
  return jsonb_build_object('gravadas', n, 'sem_referencia', sem_ref);
end $$;

-- Produtos: marca, departamento e coleção podem vir como texto ou como objeto.
create or replace function use_gravar_produtos(p_linhas jsonb) returns jsonb
language plpgsql set search_path = lojas as $$
declare l jsonb; v_marca int; v_nome_marca text; n int := 0;
begin
  for l in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(l, 'referencia') is null;
    v_marca := null;
    v_nome_marca := coalesce(_txt(l -> 'marca', 'descricao'), _txt(l, 'marca'));
    if v_nome_marca is not null then
      insert into marca (nome) values (v_nome_marca) on conflict (nome) do update set nome = excluded.nome
      returning id into v_marca;
    end if;
    insert into produto (referencia_use, descricao, marca_id, colecao, categoria)
    values (_txt(l, 'referencia'), coalesce(_txt(l, 'descricao'), _txt(l, 'referencia')), v_marca,
            coalesce(_txt(l -> 'colecao', 'descricao'), _txt(l, 'colecao')),
            coalesce(_txt(l -> 'departamento', 'descricao'), _txt(l -> 'tipo', 'descDepartamento'), _txt(l, 'departamento')))
    on conflict (referencia_use) do update
      set descricao = coalesce(_txt(l, 'descricao'), produto.descricao),
          marca_id  = coalesce(excluded.marca_id, produto.marca_id),
          colecao   = coalesce(excluded.colecao, produto.colecao),
          categoria = coalesce(excluded.categoria, produto.categoria);
    n := n + 1;
  end loop;
  return jsonb_build_object('gravados', n);
end $$;

-- Vendas: acha a peça pelo código de barras, senão pelo código do produto + cor,
-- senão por referência + tamanho + cor. O líquido da linha fica igual ao valorLiquido da USE.
create or replace function use_gravar_vendas(p_loja text, p_linhas jsonb, p_importacao bigint)
returns jsonb language plpgsql set search_path = lojas as $$
declare
  v_loja smallint; v jsonb; it jsonb; v_venda bigint; v_sku int; v_barra text; v_cod text; v_cor text;
  v_tam text; v_ref text; v_qtd numeric; v_preco numeric; v_liq numeric; v_quando timestamptz; v_item bigint;
  n int := 0; itens int := 0; sem_sku int := 0; criados int := 0; faltando text[] := '{}';
begin
  select id into v_loja from loja where codigo_use = p_loja;
  if v_loja is null then raise exception 'loja % não cadastrada', p_loja; end if;

  for v in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(v, 'codigo') is null;
    -- A USE manda a hora como "12.41" (ponto no lugar de dois-pontos).
    v_quando := (left(_txt(v, 'emissao', 'data'), 10) || ' ' ||
                 coalesce(nullif(regexp_replace(replace(_txt(v, 'hora'), '.', ':'), '[^0-9:]', '', 'g'), ''), '00:00'))::timestamp
                at time zone 'America/Sao_Paulo';
    insert into venda (loja_id, cupom_use, vendido_em, total, vendedora_use, cancelada, tipo_venda, importacao_id)
    values (v_loja, _txt(v, 'codigo'), v_quando, coalesce(_num(v, 'valorTotal'), 0),
            coalesce(_txt(v -> 'itens' -> 0 -> 'vendedor', 'nome'), _txt(v -> 'vendedor', 'nome'),
                     _txt(v -> 'usuario', 'nome'), _txt(v, 'vendedor', 'usuario')),
            lower(coalesce(v ->> 'excluido', '')) in ('true', '1', 's', 'sim') or _txt(v, 'dataExc') is not null,
            _txt(v, 'tipoVendaDescricao', 'tipoVenda'), p_importacao)
    on conflict (loja_id, cupom_use) do update
      set total = excluded.total, cancelada = excluded.cancelada, vendido_em = excluded.vendido_em,
          tipo_venda = excluded.tipo_venda, vendedora_use = excluded.vendedora_use
    returning id into v_venda;
    delete from venda_item where venda_id = v_venda;   -- refaz os itens (idempotente)

    for it in select * from jsonb_array_elements(coalesce(v -> 'itens', '[]')) loop
      v_barra := _txt(it, 'codBarra', 'codigoBarra', 'codigoBarras', 'codBarras');
      v_cod   := _txt(it, 'codigo', 'produto', 'codigoProduto');
      v_cor   := coalesce(_txt(it -> 'cores' -> 0, 'descricao'), _txt(it, 'cor'));
      v_tam   := _txt(it, 'tamanho');
      v_ref   := _txt(it, 'referencia');
      v_sku   := null;
      if v_barra is not null then
        select id into v_sku from sku where codigo_barras = v_barra;
      end if;
      if v_sku is null and v_cod is not null then
        select id into v_sku from sku where codigo_use = v_cod
        order by (cor is not distinct from v_cor) desc, (tamanho is not distinct from v_tam) desc limit 1;
      end if;
      if v_sku is null and v_ref is not null then
        select s.id into v_sku from sku s join produto p on p.id = s.produto_id
        where p.referencia_use = v_ref and s.tamanho is not distinct from v_tam
        order by (s.cor is not distinct from v_cor) desc limit 1;
      end if;
      -- Peça sem saldo hoje (não veio na foto): cria a partir da própria venda, com a mesma
      -- chave que a foto de saldo usaria (código do produto na USE + cor).
      if v_sku is null and v_ref is not null and v_cod is not null then
        insert into sku (produto_id, codigo_barras, tamanho, cor, preco_venda, codigo_use)
        values (_produto(v_ref, _txt(it, 'descricao')), 'USE-' || v_cod || coalesce('-' || v_cor, ''), v_tam, v_cor,
                _num(it, 'prcVenda'), v_cod)
        on conflict (codigo_barras) do update set codigo_use = coalesce(sku.codigo_use, excluded.codigo_use)
        returning id into v_sku;
        criados := criados + 1;
      end if;
      if v_sku is null then
        sem_sku := sem_sku + 1;
        if cardinality(faltando) < 30 then
          faltando := faltando || coalesce(v_barra, concat_ws(' ', v_ref, v_tam, v_cor, 'cod ' || v_cod));
        end if;
        continue;
      end if;
      v_qtd   := coalesce(_num(it, 'qtde', 'quantidade', 'qtd'), 1);
      v_preco := coalesce(_num(it, 'prcVenda', 'precoUnitario', 'valorUnitario', 'precoVenda', 'preco', 'valor'), 0);
      v_liq   := _num(it, 'valorLiquido');
      insert into venda_item (venda_id, sku_id, quantidade, preco_unit, desconto)
      values (v_venda, v_sku, v_qtd::int, v_preco,
              case when v_liq is not null then round(v_qtd * v_preco - v_liq, 2)
                   else coalesce(_num(it, 'descontoItem', 'desconto', 'valorDesconto'), 0) end)
      returning id into v_item;
      -- Custo congelado: o custoReal da foto de saldo; se a peça não tem saldo hoje (não veio na
      -- foto), o preço de compra que a própria venda traz.
      insert into venda_item_custo (venda_item_id, custo_chegada_unit)
      select v_item, c from (select coalesce(
               (select custo_real from sku_custo_use where sku_id = v_sku and loja_id = v_loja and custo_real > 0),
               nullif(_num(it, 'prcCompra', 'precoCompra'), 0)) as c) x
      where c is not null
      on conflict (venda_item_id) do nothing;
      itens := itens + 1;
    end loop;

    n := n + 1;
  end loop;
  return jsonb_build_object('vendas', n, 'itens', itens, 'itens_sem_sku', sem_sku, 'skus_criados', criados,
                            'faltando', to_jsonb(faltando));
end $$;

revoke all on function _txt(jsonb, text[]), use_gravar_saldos(text, date, jsonb, boolean),
  use_gravar_produtos(jsonb), use_gravar_vendas(text, jsonb, bigint) from public, anon, authenticated;
grant execute on function _txt(jsonb, text[]), use_gravar_saldos(text, date, jsonb, boolean),
  use_gravar_produtos(jsonb), use_gravar_vendas(text, jsonb, bigint) to service_role;
