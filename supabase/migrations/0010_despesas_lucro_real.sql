-- 0010 · Despesas de cada loja e lucro real (17/12/2026)
-- Os valores abaixo são de EXEMPLO: troque pelas médias reais de cada loja.
-- Lucro real da peça = (venda × (1 − variáveis) − custo × (1 + entrada)) ÷ venda − fixas.
-- Tudo aqui é só para gestores (custo, despesa e lucro).
set search_path = lojas, public;

create table if not exists loja_despesa (
  loja_id        smallint primary key references loja(id),
  fixas_mes      numeric(12,2) not null,   -- despesas fixas em R$ por mês (aluguel, salários…)
  fixas_pct      numeric(6,4)  not null,   -- fixas ÷ faturamento previsto do ano
  variaveis_pct  numeric(6,4)  not null,   -- sobre a venda: Simples, cartão, premiação
  entrada_pct    numeric(6,4)  not null,   -- sobre o custo: ICMS de entrada + frete
  referencia     text,                     -- de onde vieram os números
  atualizado_em  timestamptz not null default now(),
  check (fixas_mes >= 0 and fixas_pct >= 0 and variaveis_pct >= 0 and entrada_pct >= 0),
  check (fixas_pct + variaveis_pct < 1)
);
alter table loja_despesa enable row level security;
drop policy if exists gestao on loja_despesa;
create policy gestao on loja_despesa for select using (papel_atual() = 'gestor');
revoke all on loja_despesa from public, anon, authenticated;
grant select on loja_despesa to authenticated;
grant all on loja_despesa to service_role;

insert into loja_despesa (loja_id, fixas_mes, fixas_pct, variaveis_pct, entrada_pct, referencia)
select l.id, v.fixas_mes, v.fixas_pct, v.variaveis_pct, v.entrada_pct,
       'Valores de exemplo'
from (values ('1', 30000.00, 0.3000, 0.1000, 0.0500),
             ('2', 35000.00, 0.3300, 0.1100, 0.0500),
             ('5', 40000.00, 0.2800, 0.0900, 0.0500))
     as v(codigo_use, fixas_mes, fixas_pct, variaveis_pct, entrada_pct)
join loja l on l.codigo_use = v.codigo_use
on conflict (loja_id) do update set
  fixas_mes = excluded.fixas_mes, fixas_pct = excluded.fixas_pct,
  variaveis_pct = excluded.variaveis_pct, entrada_pct = excluded.entrada_pct,
  referencia = excluded.referencia, atualizado_em = now();

-- Régua do diagnóstico (mesma da planilha).
insert into parametro values
  ('giro_alto_mes',  1,  'peças vendidas por mês, por modelo, para contar como giro alto'),
  ('lucro_bom_pct', 15,  'lucro real da peça a partir do qual a margem é boa')
on conflict (chave) do nothing;

-- Vendas por dia, loja e modelo, com o custo congelado no dia da venda.
create or replace view lucro_produto_dia with (security_invoker = true) as
select date_trunc('day', v.vendido_em)::date as dia, v.loja_id,
       p.id as produto_id, p.referencia_use, p.descricao,
       sum(vi.quantidade)                                            as pecas,
       sum(vi.quantidade * vi.preco_unit - vi.desconto)              as receita,
       sum(vi.quantidade * vc.custo_chegada_unit)                    as custo,
       count(*) filter (where vc.venda_item_id is null)              as itens_sem_custo
from venda v
join venda_item vi on vi.venda_id = v.id
join sku s         on s.id = vi.sku_id
join produto p     on p.id = s.produto_id
left join venda_item_custo vc on vc.venda_item_id = vi.id
where not v.cancelada and pode_ver_custos()
group by 1, 2, 3, 4, 5;

revoke all on lucro_produto_dia from public, anon;
grant select on lucro_produto_dia to authenticated, service_role;
