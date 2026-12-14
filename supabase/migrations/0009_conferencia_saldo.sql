-- Conferência diária do saldo: foto de ontem − vendas entre as duas fotos = saldo esperado hoje.
-- O que não bate é movimento que não foi venda: entrada de compra, transferência, troca/devolução,
-- ajuste de inventário ou perda. Saldo negativo na USE = peça vendida sem entrada lançada.
--
-- A conta roda uma vez por dia (08:30, depois da rodada do importador) e fica guardada: o painel só
-- lê o resultado. Quem vê: gestores (todas as lojas) e o gerente da própria loja. Só quantidades.
set search_path = lojas;

-- Hora em que a foto foi tirada: as vendas entre duas fotos são as que explicam a diferença.
alter table saldo_foto add column if not exists tirada_em timestamptz;
update saldo_foto f set tirada_em = i.criado_em
from importacao i
where i.tipo = 'rodada' and i.dia = f.data and f.tirada_em is null;
update saldo_foto set tirada_em = (data::timestamp + time '05:00') at time zone 'America/Sao_Paulo'
where tirada_em is null;
alter table saldo_foto alter column tirada_em set default now();
alter table saldo_foto alter column tirada_em set not null;

create or replace function pode_conferir(p_loja smallint) returns boolean
language sql stable security definer set search_path = lojas as $$
  select papel_atual() = 'gestor' or (papel_atual() = 'gerente' and p_loja = loja_atual());
$$;

-- (versão de teste desta migração criou visões calculadas na hora; agora são tabelas)
drop view if exists conferencia_saldo_dia;
drop view if exists conferencia_saldo;

create table if not exists conferencia_dia (
  loja_id                   smallint not null references loja(id),
  data                      date not null,          -- foto conferida
  anterior                  date not null,          -- foto de comparação
  pecas_com_diferenca       int not null,
  entraram_sem_compra_lida  int not null,
  sairam_sem_venda          int not null,
  skus_negativos            int not null,
  pecas_negativas           int not null,
  calculado_em              timestamptz not null default now(),
  primary key (loja_id, data)
);
create table if not exists conferencia_item (
  loja_id         smallint not null,
  data            date not null,
  sku_id          int not null references sku(id),
  saldo_anterior  int not null,
  vendido         int not null,
  saldo_atual     int not null,
  primary key (loja_id, data, sku_id),
  foreign key (loja_id, data) references conferencia_dia(loja_id, data) on delete cascade
);
alter table conferencia_dia  enable row level security;
alter table conferencia_item enable row level security;
create policy leitura on conferencia_dia  for select using (pode_conferir(loja_id));
create policy leitura on conferencia_item for select using (pode_conferir(loja_id));

-- Refaz a conferência das fotos dos últimos p_dias (e de qualquer foto ainda não conferida).
create or replace function conferir_saldos(p_dias int default 3) returns int
language plpgsql security definer set search_path = lojas as $$
declare n int;
begin
  drop table if exists _par, _vend, _conta;
  create temp table _par on commit drop as
  select * from (
    select loja_id, data, tirada_em,
           lag(data)      over (partition by loja_id order by data) as anterior,
           lag(tirada_em) over (partition by loja_id order by data) as anterior_em
    from saldo_foto where completa
  ) f
  where anterior is not null
    and (data >= current_date - p_dias
         or not exists (select 1 from conferencia_dia c where c.loja_id = f.loja_id and c.data = f.data));

  delete from conferencia_dia c using _par p where c.loja_id = p.loja_id and c.data = p.data;

  create temp table _vend on commit drop as
  select p.loja_id, p.data, vi.sku_id, sum(vi.quantidade)::int as qtd
  from _par p
  join venda v on v.loja_id = p.loja_id and not v.cancelada
              and v.vendido_em >= p.anterior_em and v.vendido_em < p.tirada_em
  join venda_item vi on vi.venda_id = v.id
  group by 1, 2, 3;

  create temp table _conta on commit drop as
  with pecas as (
    select p.loja_id, p.data, p.anterior, s.sku_id from _par p join saldo_use s on s.loja_id = p.loja_id and s.data = p.anterior
    union
    select p.loja_id, p.data, p.anterior, s.sku_id from _par p join saldo_use s on s.loja_id = p.loja_id and s.data = p.data
    union
    select p.loja_id, p.data, p.anterior, d.sku_id from _par p join _vend d on d.loja_id = p.loja_id and d.data = p.data
  )
  select c.loja_id, c.data, c.sku_id,
         coalesce(a.quantidade, 0) as saldo_anterior, coalesce(d.qtd, 0) as vendido, coalesce(h.quantidade, 0) as saldo_atual
  from pecas c
  left join saldo_use a on a.loja_id = c.loja_id and a.data = c.anterior and a.sku_id = c.sku_id
  left join saldo_use h on h.loja_id = c.loja_id and h.data = c.data and h.sku_id = c.sku_id
  left join _vend d     on d.loja_id = c.loja_id and d.data = c.data and d.sku_id = c.sku_id;

  insert into conferencia_dia (loja_id, data, anterior, pecas_com_diferenca, entraram_sem_compra_lida,
                               sairam_sem_venda, skus_negativos, pecas_negativas)
  select p.loja_id, p.data, p.anterior,
         (select count(*) from _conta c where c.loja_id = p.loja_id and c.data = p.data
            and c.saldo_atual <> c.saldo_anterior - c.vendido),
         (select coalesce(sum(c.saldo_atual - (c.saldo_anterior - c.vendido)), 0) from _conta c
           where c.loja_id = p.loja_id and c.data = p.data and c.saldo_atual > c.saldo_anterior - c.vendido),
         (select coalesce(sum((c.saldo_anterior - c.vendido) - c.saldo_atual), 0) from _conta c
           where c.loja_id = p.loja_id and c.data = p.data and c.saldo_atual < c.saldo_anterior - c.vendido),
         (select count(*) from saldo_use s where s.loja_id = p.loja_id and s.data = p.data and s.quantidade < 0),
         (select coalesce(-sum(s.quantidade), 0) from saldo_use s where s.loja_id = p.loja_id and s.data = p.data and s.quantidade < 0)
  from _par p;

  insert into conferencia_item (loja_id, data, sku_id, saldo_anterior, vendido, saldo_atual)
  select loja_id, data, sku_id, saldo_anterior, vendido, saldo_atual
  from _conta where saldo_atual <> saldo_anterior - vendido;

  select count(*) into n from _par;
  return n;
end $$;

-- Leitura do painel: peças que não bateram, com o produto.
create or replace view conferencia_saldo with (security_invoker = true) as
select c.loja_id, c.data, d.anterior, c.sku_id,
       p.referencia_use as referencia, p.descricao, s.cor, s.tamanho,
       c.saldo_anterior, c.vendido, c.saldo_anterior - c.vendido as saldo_esperado, c.saldo_atual,
       c.saldo_atual - (c.saldo_anterior - c.vendido) as diferenca
from conferencia_item c
join conferencia_dia d on d.loja_id = c.loja_id and d.data = c.data
join sku s on s.id = c.sku_id
join produto p on p.id = s.produto_id;

-- Peças com saldo negativo na última foto (vendidas sem entrada lançada na USE).
create or replace view saldo_negativo with (security_invoker = true) as
select s.loja_id, s.data, s.sku_id, p.referencia_use as referencia, p.descricao, k.cor, k.tamanho, s.quantidade
from saldo_use s
join (select loja_id, max(data) as data from saldo_foto where completa group by loja_id) u
  on u.loja_id = s.loja_id and u.data = s.data
join sku k on k.id = s.sku_id
join produto p on p.id = k.produto_id
where s.quantidade < 0 and pode_conferir(s.loja_id);

revoke all on function pode_conferir(smallint) from public;
grant execute on function pode_conferir(smallint) to authenticated, service_role;
revoke all on function conferir_saldos(int) from public, authenticated, anon;
grant execute on function conferir_saldos(int) to service_role;
grant select on conferencia_dia, conferencia_item, conferencia_saldo, saldo_negativo to authenticated, service_role;

-- 08:30 de Brasília (11:30 UTC), depois da janela do importador (05:00–07:50).
select cron.unschedule('conferir-saldos') where exists (select 1 from cron.job where jobname = 'conferir-saldos');
select cron.schedule('conferir-saldos', '30 11 * * *', $$select lojas.conferir_saldos()$$);

select conferir_saldos(60);
