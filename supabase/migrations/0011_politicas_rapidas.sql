-- 0011 · Painel mais rápido (17/12/2026)
-- Faltavam índices nas vendas: com as regras de acesso (RLS), o banco cruzava
-- cada venda com todos os itens. Medido como gestor: resumo de 90 dias de ~6 s
-- para 0,05 s; página de 1.000 linhas do estoque de ~3 s para 0,12 s.
-- As políticas abaixo têm as MESMAS regras de antes; "(select papel_atual())"
-- faz o banco descobrir o papel de quem consulta uma vez por consulta.
set search_path = lojas, public;

create index if not exists venda_item_venda_idx on venda_item (venda_id);
create index if not exists venda_item_sku_idx   on venda_item (sku_id);
create index if not exists venda_vendido_em_idx on venda (vendido_em);
analyze venda; analyze venda_item; analyze venda_item_custo;

-- Só gestor
alter policy gestao on compra           using ((select papel_atual()) = 'gestor');
alter policy custos on compra           using ((select papel_atual()) = 'gestor') with check ((select papel_atual()) = 'gestor');
alter policy gestao on compra_item      using ((select papel_atual()) = 'gestor');
alter policy gestao on fornecedor       using ((select papel_atual()) = 'gestor');
alter policy gestao on importacao       using ((select papel_atual()) = 'gestor');
alter policy gestao on loja_despesa     using ((select papel_atual()) = 'gestor');
alter policy gestao on modelo_mensagem  using ((select papel_atual()) = 'gestor') with check ((select papel_atual()) = 'gestor');
alter policy gestao on parametro        using ((select papel_atual()) = 'gestor');
alter policy gestao on sku_custo_use    using ((select papel_atual()) = 'gestor');
alter policy gestao on venda            using ((select papel_atual()) = 'gestor');
alter policy gestao on venda_item       using ((select papel_atual()) = 'gestor');
alter policy gestao on venda_item_custo using ((select papel_atual()) = 'gestor');

-- Qualquer perfil logado
alter policy leitura on loja            using ((select papel_atual()) is not null);
alter policy leitura on loja_info       using ((select papel_atual()) is not null);
alter policy leitura on marca           using ((select papel_atual()) is not null);
alter policy leitura on modelo_mensagem using ((select papel_atual()) is not null);
alter policy leitura on produto         using ((select papel_atual()) is not null);
alter policy leitura on saldo_foto      using ((select papel_atual()) is not null);
alter policy leitura on saldo_use       using ((select papel_atual()) is not null);
alter policy leitura on sku             using ((select papel_atual()) is not null);

-- Gerente e vendedora: só a própria loja
alter policy loja on venda using (
  (select papel_atual()) in ('gerente', 'vendedora') and loja_id = (select loja_atual()));
alter policy loja on venda_item using (
  (select papel_atual()) in ('gerente', 'vendedora')
  and exists (select 1 from venda v where v.id = venda_id and v.loja_id = (select loja_atual())));
alter policy gestao on loja_info using (
  (select papel_atual()) = 'gestor'
  or ((select papel_atual()) = 'gerente' and loja_id = (select loja_atual())));
