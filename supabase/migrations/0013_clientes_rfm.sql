-- Clientes da loja física: RFM, recompra e pós-compra no painel (21/12/2026).
-- Decisões do usuário: fica no sistema das lojas (não no CRM); guarda o CPF; vendedora e gerente veem
-- as clientes da própria loja (nome, telefone, RFM), sem CPF e sem valores; gestores veem tudo.
-- O sistema NÃO envia mensagens: mostra quem chamar e a vendedora manda pelo WhatsApp da loja.
-- A ficha da cliente vem junto com cada venda da USE (objeto "cliente"). Endereço, RG, limite de
-- crédito e cônjuge não são gravados.
set search_path = lojas;

alter table importacao drop constraint if exists importacao_tipo_check;
alter table importacao add constraint importacao_tipo_check
  check (tipo in ('cadastro','entradas','vendas','saldos','lojas','rodada','descoberta','releitura'));

-- ---------- Cliente ----------
create table if not exists cliente (
  id               serial primary key,
  loja_cadastro    text not null,               -- loja do cadastro na USE
  codigo_use       text not null,               -- código da cliente na USE
  nome             text,
  cpf              text,                        -- só dígitos; só gestores veem
  telefone         text,                        -- só dígitos, como veio da USE
  email            text,
  nascimento       date,
  cidade           text,
  bairro           text,
  lgpd_use         text,                        -- campo "lgpd" da USE, como veio
  cadastrado_em    date,
  generica         boolean not null default false,   -- consumidor final / sem identificação: fora do RFM
  nao_contatar     boolean not null default false,   -- pediu para não receber mensagens
  nao_contatar_em  timestamptz,
  nao_contatar_por uuid,
  atualizado_em    timestamptz not null default now(),
  unique (loja_cadastro, codigo_use)
);
alter table cliente enable row level security;          -- sem política: o painel lê pelas visões
revoke all on cliente from public, anon, authenticated;

alter table venda add column if not exists cliente_id int references cliente(id);
create index if not exists venda_cliente_idx on venda (cliente_id, vendido_em);

create or replace function _dia(t text) returns date
language sql immutable set search_path = lojas as $$
  select case when t ~ '^\d{4}-\d{2}-\d{2}' and left(t, 4) > '1900' then left(t, 10)::date end
$$;

-- Grava ou atualiza a cliente a partir do objeto "cliente" da venda. Devolve o id (ou null).
create or replace function _cliente(c jsonb) returns int
language plpgsql set search_path = lojas as $$
declare v int; v_cpf text; v_tel text; v_nome text; v_sob text;
begin
  if c is null or jsonb_typeof(c) <> 'object' or _txt(c, 'codigo') is null then return null; end if;
  v_cpf := nullif(regexp_replace(coalesce(_txt(c, 'cpf'), ''), '\D', '', 'g'), '');
  v_tel := nullif(regexp_replace(coalesce(_txt(c, 'telefone2', 'telefone1', 'celular', 'telefone'), ''), '\D', '', 'g'), '');
  v_nome := _txt(c, 'nome');
  v_sob := _txt(c, 'sobrenome');
  if v_sob is not null and (v_nome is null or v_nome not ilike '%' || v_sob) then
    v_nome := btrim(concat_ws(' ', v_nome, v_sob));
  end if;
  insert into cliente (loja_cadastro, codigo_use, nome, cpf, telefone, email, nascimento, cidade, bairro,
                       lgpd_use, cadastrado_em, generica)
  values (coalesce(_txt(c, 'loja'), '?'), _txt(c, 'codigo'), v_nome, v_cpf, v_tel, lower(_txt(c, 'email')),
          _dia(_txt(c, 'nascimento')), _txt(c, 'cidade'), _txt(c, 'bairro'), _txt(c, 'lgpd'),
          _dia(_txt(c, 'cadastro')),
          (v_cpf is null and v_tel is null) or coalesce(v_nome, '') ~* 'consumidor|n[aã]o identificad|cliente padr')
  on conflict (loja_cadastro, codigo_use) do update
    set nome = coalesce(excluded.nome, cliente.nome), cpf = coalesce(excluded.cpf, cliente.cpf),
        telefone = coalesce(excluded.telefone, cliente.telefone), email = coalesce(excluded.email, cliente.email),
        nascimento = coalesce(excluded.nascimento, cliente.nascimento), cidade = coalesce(excluded.cidade, cliente.cidade),
        bairro = coalesce(excluded.bairro, cliente.bairro), lgpd_use = coalesce(excluded.lgpd_use, cliente.lgpd_use),
        cadastrado_em = coalesce(excluded.cadastrado_em, cliente.cadastrado_em),
        generica = (coalesce(excluded.cpf, cliente.cpf) is null and coalesce(excluded.telefone, cliente.telefone) is null)
                   or coalesce(excluded.nome, cliente.nome, '') ~* 'consumidor|n[aã]o identificad|cliente padr',
        atualizado_em = now()
  returning id into v;
  return v;
end $$;

-- Vendas: igual à 0008, mais a cliente. Com p_so_cliente (releitura do histórico), a venda que já
-- existe só ganha a cliente: itens e custo congelado não mudam.
drop function if exists use_gravar_vendas(text, jsonb, bigint);
create or replace function use_gravar_vendas(p_loja text, p_linhas jsonb, p_importacao bigint, p_so_cliente boolean default false)
returns jsonb language plpgsql set search_path = lojas as $$
declare
  v_loja smallint; v jsonb; it jsonb; v_venda bigint; v_sku int; v_barra text; v_cod text; v_cor text;
  v_tam text; v_ref text; v_qtd numeric; v_preco numeric; v_liq numeric; v_quando timestamptz; v_item bigint;
  v_cli int; n int := 0; itens int := 0; sem_sku int := 0; criados int := 0; so_cli int := 0; faltando text[] := '{}';
begin
  select id into v_loja from loja where codigo_use = p_loja;
  if v_loja is null then raise exception 'loja % não cadastrada', p_loja; end if;

  for v in select * from jsonb_array_elements(p_linhas) loop
    continue when _txt(v, 'codigo') is null;
    v_cli := _cliente(v -> 'cliente');
    if p_so_cliente then
      update venda set cliente_id = coalesce(v_cli, cliente_id)
       where loja_id = v_loja and cupom_use = _txt(v, 'codigo');
      if found then n := n + 1; so_cli := so_cli + 1; continue; end if;
    end if;
    -- A USE manda a hora como "12.41" (ponto no lugar de dois-pontos).
    v_quando := (left(_txt(v, 'emissao', 'data'), 10) || ' ' ||
                 coalesce(nullif(regexp_replace(replace(_txt(v, 'hora'), '.', ':'), '[^0-9:]', '', 'g'), ''), '00:00'))::timestamp
                at time zone 'America/Sao_Paulo';
    insert into venda (loja_id, cupom_use, vendido_em, total, vendedora_use, cancelada, tipo_venda, importacao_id, cliente_id)
    values (v_loja, _txt(v, 'codigo'), v_quando, coalesce(_num(v, 'valorTotal'), 0),
            coalesce(_txt(v -> 'itens' -> 0 -> 'vendedor', 'nome'), _txt(v -> 'vendedor', 'nome'),
                     _txt(v -> 'usuario', 'nome'), _txt(v, 'vendedor', 'usuario')),
            lower(coalesce(v ->> 'excluido', '')) in ('true', '1', 's', 'sim') or _txt(v, 'dataExc') is not null,
            _txt(v, 'tipoVendaDescricao', 'tipoVenda'), p_importacao, v_cli)
    on conflict (loja_id, cupom_use) do update
      set total = excluded.total, cancelada = excluded.cancelada, vendido_em = excluded.vendido_em,
          tipo_venda = excluded.tipo_venda, vendedora_use = excluded.vendedora_use,
          cliente_id = coalesce(excluded.cliente_id, venda.cliente_id)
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
                            'so_cliente', so_cli, 'faltando', to_jsonb(faltando));
end $$;

revoke all on function _dia(text), _cliente(jsonb), use_gravar_vendas(text, jsonb, bigint, boolean)
  from public, anon, authenticated;
grant execute on function _dia(text), _cliente(jsonb), use_gravar_vendas(text, jsonb, bigint, boolean) to service_role;

-- ---------- Parâmetros (editar pelo editor SQL) ----------
insert into parametro values
  ('pos_compra_dias',        3,   'dias depois da compra para o pós-compra (fica na lista por mais 7 dias)'),
  ('recompra_primeira_dias', 45,  'dias depois da 1ª compra para chamar para a recompra'),
  ('recompra_min_dias',      30,  'menor intervalo de recompra para quem já comprou mais de uma vez'),
  ('recompra_max_dias',      120, 'maior intervalo de recompra'),
  ('recompra_pausa_dias',    30,  'depois de chamar para recompra, some da lista por estes dias')
on conflict (chave) do nothing;

-- ---------- RFM (recalculado todo dia às 08:45, depois do importador) ----------
create table if not exists cliente_rfm (
  cliente_id      int primary key references cliente(id) on delete cascade,
  loja_id         smallint not null references loja(id),   -- loja da última compra
  primeira_compra date not null,
  ultima_compra   date not null,
  compras         int not null,        -- dias com compra nos últimos 12 meses
  pecas           int not null,
  valor           numeric(12,2) not null,
  r               smallint not null,   -- recência 1–5 (5 = comprou há pouco)
  f               smallint not null,   -- frequência 1–5
  m               smallint not null,   -- valor 1–5 (quintis)
  segmento        text not null,
  intervalo_dias  int not null,        -- de quanto em quanto tempo ela costuma voltar
  recompra_em     date not null,       -- quando chamar para a recompra
  calculado_em    timestamptz not null default now()
);
alter table cliente_rfm enable row level security;
revoke all on cliente_rfm from public, anon, authenticated;

create or replace function calcular_rfm() returns int
language plpgsql security definer set search_path = lojas as $$
declare
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  p1 int := coalesce((select valor from parametro where chave = 'recompra_primeira_dias'), 45)::int;
  pmin int := coalesce((select valor from parametro where chave = 'recompra_min_dias'), 30)::int;
  pmax int := coalesce((select valor from parametro where chave = 'recompra_max_dias'), 120)::int;
  n int;
begin
  delete from cliente_rfm where true;   -- chamado pela API: o Supabase recusa delete sem where
  insert into cliente_rfm (cliente_id, loja_id, primeira_compra, ultima_compra, compras, pecas, valor,
                           r, f, m, segmento, intervalo_dias, recompra_em)
  with v as (
    select v.cliente_id, v.loja_id, v.id, (v.vendido_em at time zone 'America/Sao_Paulo')::date as dia, v.total
    from venda v join cliente c on c.id = v.cliente_id and not c.generica
    where not v.cancelada and v.total > 0 and v.vendido_em >= now() - interval '365 days'),
  agg as (
    select cliente_id,
           (array_agg(loja_id order by dia desc, id desc))[1] as loja_id,
           min(dia) as primeira, max(dia) as ultima, count(distinct dia)::int as compras, sum(total) as valor
    from v group by cliente_id),
  pc as (
    select v.cliente_id, sum(vi.quantidade)::int as pecas
    from v join venda_item vi on vi.venda_id = v.id group by v.cliente_id),
  esc as (
    select a.*, coalesce(pc.pecas, 0) as pecas,
           case when hoje - ultima <= 30 then 5 when hoje - ultima <= 60 then 4 when hoje - ultima <= 120 then 3
                when hoje - ultima <= 240 then 2 else 1 end as r,
           case when compras >= 6 then 5 when compras >= 4 then 4 else compras end as f,
           ntile(5) over (order by valor) as m,
           case when compras >= 2 then least(greatest(round((ultima - primeira)::numeric / (compras - 1))::int, pmin), pmax)
                else p1 end as intervalo
    from agg a left join pc on pc.cliente_id = a.cliente_id)
  select cliente_id, loja_id, primeira, ultima, compras, pecas, valor, r, f, m,
         case when r >= 4 and f >= 4 then 'Campeãs'
              when r >= 3 and f >= 3 then 'Fiéis'
              when r >= 4 and f = 1 then 'Novas'
              when r >= 4 then 'Promissoras'
              when r = 3 then 'Precisam de atenção'
              when f >= 4 then 'Não pode perder'
              when f = 3 then 'Em risco'
              when r = 2 then 'Hibernando'
              else 'Perdidas' end,
         intervalo, ultima + intervalo
  from esc;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function calcular_rfm() from public, anon, authenticated;
grant execute on function calcular_rfm() to service_role;

-- ---------- Contatos feitos pela loja ----------
create table if not exists cliente_contato (
  id         bigserial primary key,
  cliente_id int not null references cliente(id) on delete cascade,
  loja_id    smallint references loja(id),
  tipo       text not null check (tipo in ('pos_compra', 'recompra')),
  feito_por  uuid,
  feito_em   timestamptz not null default now()
);
create index if not exists cliente_contato_idx on cliente_contato (cliente_id, tipo, feito_em);
alter table cliente_contato enable row level security;
revoke all on cliente_contato from public, anon, authenticated;

-- Quem pode mexer na cliente: gestor, ou quem é da loja da última compra dela.
create or replace function pode_ver_cliente(p_cliente int) returns boolean
language sql stable security definer set search_path = lojas as $$
  select papel_atual() = 'gestor'
      or exists (select 1 from cliente_rfm r where r.cliente_id = p_cliente and r.loja_id = loja_atual());
$$;

create or replace function registrar_contato(p_cliente int, p_tipo text) returns void
language plpgsql security definer set search_path = lojas as $$
begin
  if not pode_ver_cliente(p_cliente) then raise exception 'sem permissão para esta cliente' using errcode = '42501'; end if;
  insert into cliente_contato (cliente_id, loja_id, tipo, feito_por)
  values (p_cliente, coalesce(loja_atual(), (select loja_id from cliente_rfm where cliente_id = p_cliente)), p_tipo, auth.uid());
end $$;

-- A cliente pediu para não receber (SAIR/PARAR): some das listas. Só gestor desfaz.
create or replace function marcar_nao_contatar(p_cliente int, p_valor boolean) returns void
language plpgsql security definer set search_path = lojas as $$
begin
  if not pode_ver_cliente(p_cliente) or (not p_valor and papel_atual() <> 'gestor') then
    raise exception 'sem permissão' using errcode = '42501';
  end if;
  update cliente set nao_contatar = p_valor, nao_contatar_em = now(), nao_contatar_por = auth.uid() where id = p_cliente;
end $$;
revoke all on function pode_ver_cliente(int), registrar_contato(int, text), marcar_nao_contatar(int, boolean) from public, anon;
grant execute on function pode_ver_cliente(int), registrar_contato(int, text), marcar_nao_contatar(int, boolean) to authenticated, service_role;

-- ---------- Visões do painel ----------
-- Rodam com o dono (as tabelas não têm política) e filtram aqui: gestor vê tudo; gerente e vendedora,
-- só as clientes cuja última compra foi na loja delas. CPF e valores saem vazios para quem não é gestor.
create or replace view cliente_painel with (security_invoker = false) as
select c.id as cliente_id, c.nome, c.telefone, c.nao_contatar, c.cidade,
       r.loja_id, r.primeira_compra, r.ultima_compra,
       (now() at time zone 'America/Sao_Paulo')::date - r.ultima_compra as dias,
       r.compras, r.pecas, r.r, r.f, r.segmento, r.intervalo_dias, r.recompra_em,
       (select max(k.feito_em) from cliente_contato k where k.cliente_id = c.id and k.tipo = 'recompra')   as ultima_recompra,
       (select max(k.feito_em) from cliente_contato k where k.cliente_id = c.id and k.tipo = 'pos_compra') as ultimo_pos_compra,
       case when papel_atual() = 'gestor' then r.valor end as valor,
       case when papel_atual() = 'gestor' then r.m end     as m,
       case when papel_atual() = 'gestor' then c.cpf end   as cpf
from cliente_rfm r join cliente c on c.id = r.cliente_id
where papel_atual() = 'gestor' or r.loja_id = loja_atual();

-- Peças que a cliente levou (para a conversa de pós-compra), sem preço para quem não é gestor.
create or replace view cliente_compra_item with (security_invoker = false) as
select v.cliente_id, v.loja_id, (v.vendido_em at time zone 'America/Sao_Paulo')::date as dia,
       p.descricao, s.cor, s.tamanho, vi.quantidade,
       case when papel_atual() = 'gestor' then vi.quantidade * vi.preco_unit - vi.desconto end as valor
from venda v
join venda_item vi on vi.venda_id = v.id
join sku s on s.id = vi.sku_id
join produto p on p.id = s.produto_id
where v.cliente_id is not null and not v.cancelada
  and (papel_atual() = 'gestor'
       or exists (select 1 from cliente_rfm r where r.cliente_id = v.cliente_id and r.loja_id = loja_atual()));

-- O importador e as funções de fundo rodam como service_role (sem isso: "permission denied for table cliente").
grant all on cliente, cliente_rfm, cliente_contato to service_role;
grant usage, select on sequence cliente_id_seq, cliente_contato_id_seq to service_role;

revoke all on cliente_painel, cliente_compra_item from public, anon;
grant select on cliente_painel, cliente_compra_item to authenticated, service_role;

select cron.schedule('calcular-rfm', '45 11 * * *', $$select lojas.calcular_rfm()$$);   -- 08:45 Brasília
