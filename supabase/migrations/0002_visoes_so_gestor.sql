-- As visões de margem e lucro devolviam linhas com custo vazio para gerente e
-- vendedora ("lucro" = receita). Agora só gestores (e o serviço) recebem linhas.
create or replace function lojas.pode_ver_custos() returns boolean
language sql stable set search_path = lojas as $$  -- sem security definer: current_user tem de ser quem chama
  select coalesce(papel_atual() = 'gestor', false) or current_user in ('service_role', 'postgres')
$$;
revoke execute on function lojas.pode_ver_custos() from public, anon;
grant execute on function lojas.pode_ver_custos() to authenticated, service_role;

create or replace view lojas.margem_sku with (security_invoker = true) as
with custo as (
  select sku_id,
         sum(quantidade * custo_chegada_unit) / nullif(sum(quantidade), 0) as custo_medio
  from lojas.compra_item_custo group by sku_id)
select s.id as sku_id, p.descricao, m.nome as marca, f.nome as fornecedor,
       s.tamanho, s.cor, s.preco_venda, c.custo_medio,
       s.preco_venda / nullif(c.custo_medio, 0)                    as markup,
       (s.preco_venda - c.custo_medio) / nullif(s.preco_venda, 0)  as margem_bruta
from lojas.sku s join lojas.produto p on p.id = s.produto_id
left join lojas.marca m on m.id = p.marca_id
left join lojas.fornecedor f on f.id = p.fornecedor_id
left join custo c on c.sku_id = s.id
where lojas.pode_ver_custos();

create or replace view lojas.lucro_realizado_dia with (security_invoker = true) as
select date_trunc('day', v.vendido_em)::date as dia, v.loja_id,
       sum(vi.quantidade * vi.preco_unit - vi.desconto)                        as receita,
       sum(vi.quantidade * vc.custo_chegada_unit)                              as custo,
       sum(vi.quantidade * vi.preco_unit - vi.desconto
           - vi.quantidade * coalesce(vc.custo_chegada_unit, 0))               as lucro_bruto,
       count(*) filter (where vc.venda_item_id is null)                        as itens_sem_custo
from lojas.venda v join lojas.venda_item vi on vi.venda_id = v.id
left join lojas.venda_item_custo vc on vc.venda_item_id = vi.id
where not v.cancelada and lojas.pode_ver_custos()
group by 1, 2;
