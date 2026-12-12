-- 0007 · Importador da API da USE (DSConnect) — 12/12/2026
-- Quem grava é só a função importar-use (service_role). A API da USE é só leitura:
-- nada aqui escreve de volta no sistema das lojas.
--
-- Como roda: uma "rodada" por dia (pg_cron chama a função de 10 em 10 minutos
-- na janela da madrugada; cada chamada continua de onde a anterior parou).
-- Cada chamada à USE gasta créditos: tudo é contado e há um teto diário.

set search_path = lojas, public;

-- ---------- Importações: novos tipos e contagem de créditos ----------
alter table importacao drop constraint if exists importacao_tipo_check;
alter table importacao add constraint importacao_tipo_check
  check (tipo in ('cadastro','entradas','vendas','saldos','lojas','rodada','descoberta'));
alter table importacao add column if not exists chamadas     int not null default 0;
alter table importacao add column if not exists creditos     int not null default 0;
alter table importacao add column if not exists terminado_em timestamptz;
alter table importacao add column if not exists dia          date;
alter table importacao add column if not exists tarefas      jsonb not null default '[]';
-- Uma rodada por dia (as outras importações não têm "dia").
create unique index if not exists importacao_rodada_dia on importacao (dia) where tipo = 'rodada';

-- ---------- Configuração do importador (só o serviço lê) ----------
create table if not exists importador_config (
  chave text primary key,
  valor text not null,
  nota  text
);
alter table importador_config enable row level security;   -- sem política: só service_role
insert into importador_config (chave, valor, nota) values
  ('segredo', encode(extensions.gen_random_bytes(24), 'hex'), 'pg_cron manda no cabeçalho; ninguém precisa ver'),
  ('teto_creditos_dia', '400', 'acima disso a rodada para e avisa (crédito excedente: R$ 0,005)'),
  ('ligado', 'false', 'true depois da descoberta conferida; false para tudo'),
  ('historico_vendas_dias', '90', 'na primeira rodada, quantos dias de vendas buscar'),
  ('teto_primeira_rodada', '1500', 'a primeira rodada traz o catálogo inteiro e o histórico'),
  ('url_funcao', 'https://SEU-PROJETO.supabase.co/functions/v1/importar-use', 'trocar pelo endereço do projeto')
on conflict (chave) do nothing;

-- Trava simples: duas chamadas nunca trabalham na mesma rodada ao mesmo tempo.
create or replace function use_travar(p_id bigint, p_segundos int) returns boolean
language sql set search_path = lojas as $$
  with t as (
    update importacao set detalhe = detalhe || jsonb_build_object('trava_ate', now() + make_interval(secs => p_segundos))
    where id = p_id and coalesce((detalhe ->> 'trava_ate')::timestamptz, '-infinity') < now()
    returning 1)
  select exists (select 1 from t)
$$;
create or replace function use_destravar(p_id bigint) returns void
language sql set search_path = lojas as $$
  update importacao set detalhe = detalhe - 'trava_ate' where id = p_id
$$;

-- Agenda: de 10 em 10 minutos entre 05:00 e 07:50 (Brasília). Com "ligado = false" a função
-- responde na hora sem chamar a USE; depois que a rodada do dia termina, as demais chamadas não fazem nada.
create extension if not exists pg_cron;
create extension if not exists pg_net;
create or replace function use_chamar_importador(p_modo text default 'rodada') returns bigint
language sql security definer set search_path = lojas, public as $$
  select net.http_post(
    url := (select valor from importador_config where chave = 'url_funcao') || '?forceFunctionRegion=sa-east-1',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-region', 'sa-east-1',
                 'x-importador', (select valor from importador_config where chave = 'segredo')),
    body := jsonb_build_object('modo', p_modo),
    timeout_milliseconds := 150000)
$$;
select cron.schedule('importar-use', '*/10 8-10 * * *', $$select lojas.use_chamar_importador()$$);

-- ---------- Foto do saldo só vale quando chega inteira ----------
create table if not exists saldo_foto (
  loja_id   smallint not null references loja(id),
  data      date not null,
  completa  boolean not null default false,
  linhas    int not null default 0,
  primary key (loja_id, data)
);
alter table saldo_foto enable row level security;
create policy leitura on saldo_foto for select using (papel_atual() is not null);

-- estoque_atual passa a usar a última foto COMPLETA (uma rodada pela metade não aparece).
-- Saldo zero fica de fora: a 1ª rodada lê o catálogo inteiro, as seguintes só saldo <> 0.
create or replace view estoque_atual with (security_invoker = true) as
select s.loja_id, s.sku_id, s.quantidade, s.data
from saldo_use s
join (select loja_id, max(data) as data from saldo_foto where completa group by loja_id) u
  on u.loja_id = s.loja_id and u.data = s.data
where s.quantidade <> 0;

-- ---------- Custo que a USE informa (custoReal), por loja: só gestores ----------
create table if not exists sku_custo_use (
  loja_id       smallint not null references loja(id),
  sku_id        int not null references sku(id),
  custo_real    numeric(12,4),
  preco_compra  numeric(12,4),
  atualizado_em timestamptz not null default now(),
  primary key (loja_id, sku_id)
);
alter table sku_custo_use enable row level security;
create policy gestao on sku_custo_use for select using (papel_atual() = 'gestor');

-- Ligação extra com a USE (código interno e código único do produto).
alter table sku add column if not exists codigo_use text;
alter table sku add column if not exists codigo_unico_use text;
alter table venda add column if not exists tipo_venda text;

-- Margem: custo das compras com frete/impostos quando houver; senão o custoReal da USE.
create or replace view margem_sku with (security_invoker = true) as
with custo_compra as (
  select sku_id,
         sum(quantidade * custo_chegada_unit) / nullif(sum(quantidade), 0) as custo_medio
  from compra_item_custo group by sku_id),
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

-- ---------- Funções de gravação (uma página da API por chamada) ----------
-- Texto limpo: vazio vira null.
create or replace function _txt(j jsonb, variadic chaves text[]) returns text
language sql immutable set search_path = lojas as $$
  select nullif(btrim(j ->> c), '') from unnest(chaves) c where nullif(btrim(j ->> c), '') is not null limit 1
$$;
create or replace function _num(j jsonb, variadic chaves text[]) returns numeric
language sql immutable set search_path = lojas as $$
  select (j ->> c)::numeric from unnest(chaves) c
  where (j ->> c) ~ '^-?[0-9]+(\.[0-9]+)?$' limit 1
$$;

-- Produto pela referência; cria se não existir (descrição provisória = referência).
create or replace function _produto(p_ref text, p_descricao text) returns int
language plpgsql set search_path = lojas as $$
declare v int;
begin
  insert into produto (referencia_use, descricao) values (p_ref, coalesce(p_descricao, p_ref))
  on conflict (referencia_use) do update
    set descricao = case when produto.descricao = produto.referencia_use and excluded.descricao <> excluded.referencia_use
                         then excluded.descricao else produto.descricao end
  returning id into v;
  return v;
end $$;

-- Lojas: código da USE + nome. Nunca apaga; loja nova entra ativa.
create or replace function use_gravar_lojas(p_linhas jsonb) returns int
language plpgsql set search_path = lojas as $$
declare l jsonb; n int := 0;
begin
  for l in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(l, 'codigo') is null;
    insert into loja (codigo_use, nome)
    values (_txt(l, 'codigo'), coalesce(_txt(l, 'nome', 'descricao', 'razaoSocial'), 'Loja ' || _txt(l, 'codigo')))
    on conflict (codigo_use) do update set nome = excluded.nome;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Saldos (rota /api/v2/saldos): cria produto/sku que faltar, grava a foto do dia e o custo.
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
    -- Sem código de barras, usa o código único da USE (nunca deixa a peça de fora).
    v_barra := coalesce(_txt(l, 'codBarra', 'codigoBarra'), 'USE-' || _txt(l, 'produtoCodigoUnico', 'produto'));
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

-- Produtos (rota de produtos alterados): completa descrição, marca, coleção e departamento.
create or replace function use_gravar_produtos(p_linhas jsonb) returns jsonb
language plpgsql set search_path = lojas as $$
declare l jsonb; v_marca int; n int := 0;
begin
  for l in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(l, 'referencia') is null;
    v_marca := null;
    if _txt(l, 'marca') is not null then
      insert into marca (nome) values (_txt(l, 'marca')) on conflict (nome) do update set nome = excluded.nome
      returning id into v_marca;
    end if;
    insert into produto (referencia_use, descricao, marca_id, colecao, categoria)
    values (_txt(l, 'referencia'), coalesce(_txt(l, 'descricao'), _txt(l, 'referencia')), v_marca,
            _txt(l, 'colecao'), _txt(l, 'departamento'))
    on conflict (referencia_use) do update
      set descricao = coalesce(_txt(l, 'descricao'), produto.descricao),
          marca_id  = coalesce(excluded.marca_id, produto.marca_id),
          colecao   = coalesce(excluded.colecao, produto.colecao),
          categoria = coalesce(excluded.categoria, produto.categoria);
    n := n + 1;
  end loop;
  return jsonb_build_object('gravados', n);
end $$;

-- Vendas (rota /api/v1/vendas): cabeçalho + itens. Venda repetida é atualizada
-- (pega cancelamento feito depois). Dados da cliente NÃO são gravados.
-- Os nomes dos campos dos itens são conferidos na descoberta; aqui aceita as variações comuns.
create or replace function use_gravar_vendas(p_loja text, p_linhas jsonb, p_importacao bigint)
returns jsonb language plpgsql set search_path = lojas as $$
declare
  v_loja smallint; v jsonb; it jsonb; v_venda bigint; v_sku int; v_barra text; v_quando timestamptz;
  n int := 0; itens int := 0; sem_sku int := 0; faltando text[] := '{}';
begin
  select id into v_loja from loja where codigo_use = p_loja;
  if v_loja is null then raise exception 'loja % não cadastrada', p_loja; end if;

  for v in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(v, 'codigo') is null;
    v_quando := (left(_txt(v, 'emissao', 'data'), 10) || ' ' || coalesce(_txt(v, 'hora'), '00:00:00'))::timestamp
                at time zone 'America/Sao_Paulo';
    insert into venda (loja_id, cupom_use, vendido_em, total, vendedora_use, cancelada, tipo_venda, importacao_id)
    values (v_loja, _txt(v, 'codigo'), v_quando, coalesce(_num(v, 'valorTotal'), 0),
            coalesce(_txt(v -> 'vendedor', 'nome'), _txt(v, 'vendedor', 'usuario')),
            lower(coalesce(v ->> 'excluido', '')) in ('true', '1', 's', 'sim') or _txt(v, 'dataExc') is not null,
            _txt(v, 'tipoVendaDescricao', 'tipoVenda'), p_importacao)
    on conflict (loja_id, cupom_use) do update
      set total = excluded.total, cancelada = excluded.cancelada, vendido_em = excluded.vendido_em,
          tipo_venda = excluded.tipo_venda
    returning id into v_venda;
    delete from venda_item where venda_id = v_venda;   -- refaz os itens (idempotente)

    for it in select * from jsonb_array_elements(coalesce(v -> 'itens', '[]')) loop
      v_barra := _txt(it, 'codBarra', 'codigoBarra', 'codigoBarras', 'codBarras');
      select id into v_sku from sku
      where codigo_barras = v_barra
         or (v_barra is null and codigo_unico_use = _txt(it, 'produtoCodigoUnico', 'codigoUnico'))
         or (v_barra is null and codigo_use = _txt(it, 'produto', 'codigoProduto'))
      limit 1;
      if v_sku is null then
        sem_sku := sem_sku + 1;
        if cardinality(faltando) < 30 then faltando := faltando || coalesce(v_barra, it::text); end if;
        continue;
      end if;
      insert into venda_item (venda_id, sku_id, quantidade, preco_unit, desconto)
      values (v_venda, v_sku,
              coalesce(_num(it, 'quantidade', 'qtde', 'qtd'), 1)::int,
              coalesce(_num(it, 'precoUnitario', 'valorUnitario', 'precoVenda', 'preco', 'valor'), 0),
              coalesce(_num(it, 'desconto', 'valorDesconto'), 0));
      itens := itens + 1;
    end loop;

    -- Congela o custo do dia da venda (custoReal da USE nesta loja), para o lucro realizado.
    insert into venda_item_custo (venda_item_id, custo_chegada_unit)
    select vi.id, c.custo_real from venda_item vi
    join sku_custo_use c on c.sku_id = vi.sku_id and c.loja_id = v_loja and c.custo_real > 0
    where vi.venda_id = v_venda
    on conflict (venda_item_id) do nothing;
    n := n + 1;
  end loop;
  return jsonb_build_object('vendas', n, 'itens', itens, 'itens_sem_sku', sem_sku, 'faltando', to_jsonb(faltando));
end $$;

-- Só o serviço (a função importar-use) grava; ninguém pela tela.
revoke all on function _txt(jsonb, text[]), _num(jsonb, text[]), _produto(text, text),
  use_gravar_lojas(jsonb), use_gravar_saldos(text, date, jsonb, boolean),
  use_gravar_produtos(jsonb), use_gravar_vendas(text, jsonb, bigint) from public, anon, authenticated;
grant execute on function use_gravar_lojas(jsonb), use_gravar_saldos(text, date, jsonb, boolean),
  use_gravar_produtos(jsonb), use_gravar_vendas(text, jsonb, bigint) to service_role;
grant execute on function _txt(jsonb, text[]), _num(jsonb, text[]), _produto(text, text) to service_role;
revoke all on function use_travar(bigint, int), use_destravar(bigint), use_chamar_importador(text)
  from public, anon, authenticated;
grant execute on function use_travar(bigint, int), use_destravar(bigint) to service_role;

revoke all on importador_config from public, anon, authenticated;
grant all on importador_config to service_role;
revoke all on saldo_foto, sku_custo_use from anon;
grant select on saldo_foto, sku_custo_use to authenticated;   -- filtrado pelas políticas
grant all on saldo_foto, sku_custo_use to service_role;
grant select on estoque_atual, margem_sku to authenticated, service_role;
