-- Teste das funções de gravação do importador (migração 0007). Dados FICTÍCIOS,
-- no formato da documentação da USE; termina com erro de propósito e desfaz tudo.
do $$
declare
  l smallint; u_vend uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid();
  r text := ''; o jsonb; q text; n int;
begin
  -- Lojas
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste","cnpj":"x"},{"codigo":"902","descricao":"Outra Teste"}]');
  select id into l from lojas.loja where codigo_use = '901';
  r := r || 'lojas=' || (select count(*) from lojas.loja where codigo_use in ('901','902'));

  -- Saldos em 2 páginas: a foto só vale depois da última
  o := lojas.use_gravar_saldos('901', current_date, '[
    {"loja":901,"referencia":"T-REF1","cor":"PRETO","tamanho":"M","saldo":3,"precoCompra":40,"precoVendaAtual":129.9,"custoReal":52.5,"produto":"11","codBarra":"7890000000011","produtoCodigoUnico":"U11"},
    {"loja":901,"referencia":"T-REF1","cor":"PRETO","tamanho":"G","saldo":1,"precoVendaAtual":129.9,"custoReal":52.5,"produto":"12","codBarra":"","produtoCodigoUnico":"U12"},
    {"loja":901,"cor":"AZUL","saldo":9}]', false);
  r := r || ' pag1=' || o::text || ' visivel_antes=' || (select count(*) from lojas.estoque_atual where loja_id = l);
  perform lojas.use_gravar_saldos('901', current_date,
    '[{"referencia":"T-REF2","cor":"BEGE","tamanho":"38","saldo":2,"precoVendaAtual":"199.90","custoReal":"80","codBarra":"7890000000028"}]', true);
  r := r || ' visivel_depois=' || (select count(*) from lojas.estoque_atual where loja_id = l)
         || ' sem_barra=' || (select codigo_barras from lojas.sku where codigo_unico_use = 'U12');

  -- Produtos: completa a descrição e a marca
  perform lojas.use_gravar_produtos('[{"referencia":"T-REF1","descricao":"VESTIDO TESTE","marca":"MARCA TESTE","colecao":"VERAO","departamento":"VESTIDOS"}]');
  r := r || ' produto=' || (select descricao || '/' || coalesce(categoria,'-') from lojas.produto where referencia_use = 'T-REF1');

  -- Vendas: 2 itens, 1 desconhecido; depois a mesma venda cancelada
  o := lojas.use_gravar_vendas('901', '[{"loja":901,"codigo":5001,"emissao":"2026-12-11T00:00:00","hora":"15:42:10","valorTotal":259.8,"excluido":"N",
        "cliente":{"nome":"NAO GRAVAR","cpf":"00000000000"},
        "itens":[{"codBarra":"7890000000011","quantidade":2,"precoUnitario":129.9,"desconto":0},
                 {"codBarra":"9999999999999","quantidade":1,"precoUnitario":10}]}]', null);
  r := r || E'\nvenda1=' || o::text
         || ' custo_congelado=' || (select count(*) from lojas.venda_item_custo vc join lojas.venda_item vi on vi.id = vc.venda_item_id
                                    join lojas.venda v on v.id = vi.venda_id where v.loja_id = l)
         || ' hora=' || (select to_char(vendido_em at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI') from lojas.venda where loja_id = l);
  perform lojas.use_gravar_vendas('901', '[{"codigo":5001,"emissao":"2026-12-11","hora":"15:42:10","valorTotal":259.8,"excluido":"S",
        "itens":[{"codBarra":"7890000000011","quantidade":2,"precoUnitario":129.9}]}]', null);
  r := r || ' repetida: vendas=' || (select count(*) from lojas.venda where loja_id = l)
         || ' itens=' || (select count(*) from lojas.venda_item vi join lojas.venda v on v.id = vi.venda_id where v.loja_id = l)
         || ' cancelada=' || (select cancelada from lojas.venda where loja_id = l)
         || ' cliente_gravada=' || (select count(*) from lojas.venda_cliente vc join lojas.venda v on v.id = vc.venda_id where v.loja_id = l);

  -- Margem com o custoReal da USE (sem compras lançadas)
  r := r || ' margem=' || (select round(margem_bruta, 3) from lojas.margem_sku m join lojas.sku s on s.id = m.sku_id
                            where s.codigo_barras = '7890000000011');

  -- Formato REAL da USE (descoberta de 12/12): sem código de barras, código único em lista,
  -- marca/departamento como objeto, itens com codigo/cores/qtde/prcVenda/valorLiquido/vendedor.
  perform lojas.use_gravar_saldos('901', current_date, '[
    {"loja":"901","referencia":"R-REAL","cor":"AZUL","tamanho":"P","saldo":4,"precoVendaAtual":100,"custoReal":40,
     "produto":9990777,"codBarra":null,"produtoCodigoUnico":[]},
    {"loja":"901","referencia":"R-REAL","cor":"VERDE","tamanho":"P","saldo":1,"precoVendaAtual":100,"custoReal":40,
     "produto":9990777,"codBarra":null,"produtoCodigoUnico":[]}]', true);
  perform lojas.use_gravar_produtos('[{"referencia":"R-REAL","descricao":"BLUSA REAL","marca":{"codigo":3,"descricao":"MARCA OBJ"},
     "departamento":{"codigo":1,"descricao":"BLUSAS"},"colecao":null}]');
  o := lojas.use_gravar_vendas('901', '[{"loja":901,"codigo":7001,"emissao":"2026-12-11T00:00:00","hora":"10.05","valorTotal":180,"excluido":0,
     "cliente":{"nome":"NAO GRAVAR","cpf":"11111111111"},
     "itens":[{"item":"001","codigo":9990777,"referencia":"R-REAL","tamanho":"P","cores":[{"codigo":5,"descricao":"VERDE"}],
               "qtde":2,"prcVenda":100,"valorLiquido":180,"codigoBarra":null,"codigosUnicos":[],
               "vendedor":{"nome":"VENDEDORA X","cpf":"22222222222"}},
              {"item":"002","codigo":9990888,"referencia":"R-NOVA","tamanho":"M","cores":[{"codigo":2,"descricao":"ROSA"}],
               "descricao":"SAIA SEM SALDO","qtde":1,"prcVenda":50,"valorLiquido":50,"prcCompra":20,"codigoBarra":null}]}]', null);
  r := r || E'\nreal: skus=' || (select string_agg(codigo_barras, ',' order by codigo_barras) from lojas.sku where codigo_use = '9990777')
         || ' produto=' || (select p.descricao || '/' || coalesce(m.nome, '-') || '/' || coalesce(p.categoria, '-')
                            from lojas.produto p left join lojas.marca m on m.id = p.marca_id where p.referencia_use = 'R-REAL')
         || ' venda=' || o::text
         || ' item=' || (select string_agg(s.cor || ' q' || vi.quantidade || ' liq' || (vi.quantidade * vi.preco_unit - vi.desconto), ' + ' order by vi.id)
                         from lojas.venda_item vi join lojas.venda v on v.id = vi.venda_id join lojas.sku s on s.id = vi.sku_id
                         where v.cupom_use = '7001' and v.loja_id = l)
         || ' criado=' || coalesce((select codigo_barras || '/' || tamanho from lojas.sku where codigo_use = '9990888'), 'NAO')
         || ' hora=' || (select to_char(vendido_em at time zone 'America/Sao_Paulo', 'HH24:MI') from lojas.venda where cupom_use = '7001' and loja_id = l)
         || ' vendedora=' || (select vendedora_use from lojas.venda where cupom_use = '7001' and loja_id = l)
         || ' cancelada=' || (select cancelada from lojas.venda where cupom_use = '7001' and loja_id = l);

  -- Permissões
  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid'),
    (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l), (u_gest, 'gestor', null);

  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: estoque=' || (select count(*) from lojas.estoque_atual where loja_id = l)
         || ' custo=' || (select count(*) from lojas.sku_custo_use)
         || ' margem=' || (select count(*) from lojas.margem_sku);
  foreach q in array array[
    $q$select lojas.use_gravar_lojas('[]')$q$,
    $q$select lojas.use_gravar_saldos('901', current_date, '[]', true)$q$,
    $q$select count(*) from lojas.importador_config$q$,
    $q$select lojas.use_chamar_importador()$q$] loop
    begin execute q; r := r || ' ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' NEGADO'; end;
  end loop;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\ngestor: custo=' || (select count(*) from lojas.sku_custo_use where loja_id = l)
         || ' lucro=' || coalesce((select round(lucro_bruto, 2)::text from lojas.lucro_realizado_dia where loja_id = l), 'sem venda valida');
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
