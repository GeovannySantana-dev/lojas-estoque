-- 0003 · Visões do painel dos gestores (11/12/2026)
-- Só leitura. Tudo com security_invoker: valem as políticas de quem consulta,
-- e o que tem custo ainda passa por pode_ver_custos() (só gestor e serviço).

-- Saldo mais recente de cada loja (última foto diária do PDV).
-- Sem custo: qualquer perfil logado vê, como na tabela saldo_use.
create or replace view lojas.estoque_atual with (security_invoker = true) as
select s.loja_id, s.sku_id, s.quantidade, s.data
from lojas.saldo_use s
join (select loja_id, max(data) as data from lojas.saldo_use group by loja_id) u
  on u.loja_id = s.loja_id and u.data = s.data;

-- Giro e valor do estoque por loja e tamanho/cor: só gestores.
create or replace view lojas.giro_sku with (security_invoker = true) as
with vendas as (
  select v.loja_id, vi.sku_id,
         sum(vi.quantidade) filter (where v.vendido_em >= now() - interval '30 days') as vendidos_30d,
         sum(vi.quantidade) filter (where v.vendido_em >= now() - interval '90 days') as vendidos_90d,
         max(v.vendido_em)  filter (where vi.quantidade > 0)                          as ultima_venda
  from lojas.venda v join lojas.venda_item vi on vi.venda_id = v.id
  where not v.cancelada
  group by 1, 2)
select e.loja_id, l.nome as loja, e.sku_id, p.id as produto_id, p.referencia_use,
       m.descricao, m.marca, m.fornecedor, m.tamanho, m.cor,
       e.quantidade as saldo, e.data as saldo_em,
       coalesce(vd.vendidos_30d, 0) as vendidos_30d,
       coalesce(vd.vendidos_90d, 0) as vendidos_90d,
       vd.ultima_venda,
       m.preco_venda, m.custo_medio, m.margem_bruta,
       e.quantidade * m.custo_medio as valor_custo,
       e.quantidade * m.preco_venda as valor_venda,
       case when coalesce(vd.vendidos_30d, 0) > 0
            then round(e.quantidade / (vd.vendidos_30d / 30.0)) end as cobertura_dias
from lojas.estoque_atual e
join lojas.loja l       on l.id = e.loja_id
join lojas.sku s        on s.id = e.sku_id
join lojas.produto p    on p.id = s.produto_id
join lojas.margem_sku m on m.sku_id = e.sku_id
left join vendas vd     on vd.loja_id = e.loja_id and vd.sku_id = e.sku_id
where lojas.pode_ver_custos();

-- Compras com o acréscimo de frete/impostos sobre o valor dos produtos: só gestores.
create or replace view lojas.compra_resumo with (security_invoker = true) as
select c.id, c.loja_id, l.nome as loja, c.documento_use, c.data_entrada,
       f.nome as fornecedor, f.uf,
       c.valor_produtos, c.frete, c.impostos_entrada, c.outras_despesas, c.custos_conferidos,
       (c.frete + c.impostos_entrada + c.outras_despesas) / nullif(c.valor_produtos, 0) as acrescimo_pct,
       coalesce(sum(ci.quantidade), 0) as pecas,
       count(ci.id)                    as itens
from lojas.compra c
join lojas.loja l            on l.id = c.loja_id
left join lojas.fornecedor f on f.id = c.fornecedor_id
left join lojas.compra_item ci on ci.compra_id = c.id
where lojas.pode_ver_custos()
group by c.id, l.nome, f.nome, f.uf;

revoke all on lojas.estoque_atual, lojas.giro_sku, lojas.compra_resumo from public, anon;
grant select on lojas.estoque_atual, lojas.giro_sku, lojas.compra_resumo to authenticated, service_role;

-- O painel pergunta quem está logado.
grant execute on function lojas.papel_atual() to authenticated;
