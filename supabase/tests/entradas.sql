-- Teste da gravação das notas de entrada (migração 0012). Dados FICTÍCIOS, no formato da
-- documentação da USE (/api/v1/entradas-estoque); termina com erro de propósito e desfaz tudo.
-- Para testar antes de aplicar: colar a migração 0012 inteira antes deste bloco, no mesmo script.
do $$
declare
  l1 smallint; l2 smallint; u_vend uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid();
  r text := ''; o jsonb; q text; pag1 jsonb; pag2 jsonb; c_a bigint;
begin
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste"},{"codigo":"902","nome":"Outra Teste"}]');
  select id into l1 from lojas.loja where codigo_use = '901';
  select id into l2 from lojas.loja where codigo_use = '902';

  -- Peça que já existe (veio da foto de saldo), com custoReal 50 e preço 100.
  perform lojas.use_gravar_saldos('901', current_date, '[
    {"loja":"901","referencia":"E-REF1","cor":"PRETO","tamanho":"M","saldo":2,"precoVendaAtual":100,"custoReal":50,"produto":8880001,"codBarra":null}]', true);

  -- Nota A (com chave), dividida em 2 páginas: 2 linhas da mesma peça + 1 peça nova + 1 estorno.
  pag1 := '[
    {"fornecedorLoja":1,"fornecedorCodigo":77,"fornecedor":"FORNECEDOR TESTE LTDA","lojaEmissao":0,"lojaDestino":901,
     "dateEmi":"2026-12-18T00:00:00","dataEntrada":"2026-12-19T00:00:00","documento":5501,"produtoLoja":1,"produto":8880001,
     "descricao":"VESTIDO TESTE","tamanho":"M","referencia":"E-REF1","cor1":"PRETO","qtde":3,"venda":100,"compra":40,
     "chaveNfe":"35261200000000000000550010000055011000000001","serieNf":1,"modeloNf":"55","item":1},
    {"fornecedorLoja":1,"fornecedorCodigo":77,"fornecedor":"FORNECEDOR TESTE LTDA","lojaDestino":901,
     "dateEmi":"2026-12-18T00:00:00","dataEntrada":"2026-12-19T00:00:00","documento":5501,"produto":8880001,
     "tamanho":"M","referencia":"E-REF1","cor1":"PRETO","qtde":1,"compra":44,
     "chaveNfe":"35261200000000000000550010000055011000000001","serieNf":1,"item":2}]';
  pag2 := '[
    {"fornecedorLoja":1,"fornecedorCodigo":77,"fornecedor":"FORNECEDOR TESTE LTDA","lojaDestino":901,
     "dateEmi":"2026-12-18T00:00:00","dataEntrada":"2026-12-19T00:00:00","documento":5501,"produto":8880002,
     "descricao":"SAIA NOVA TESTE","tamanho":"P","referencia":"E-REF2","cor1":"BEGE","qtde":2,"venda":80,"compra":30,
     "chaveNfe":"35261200000000000000550010000055011000000001","serieNf":1,"item":3},
    {"fornecedorCodigo":77,"lojaDestino":901,"documento":5501,"produto":8880002,"referencia":"E-REF2","cor1":"BEGE",
     "tamanho":"P","qtde":0,"compra":30,"chaveNfe":"35261200000000000000550010000055011000000001","item":4}]';
  o := lojas.use_gravar_entradas('901', pag1, null);
  r := r || 'pag1=' || o::text;
  o := lojas.use_gravar_entradas('901', pag2, null);
  r := r || E'\npag2=' || o::text;
  select id into c_a from lojas.compra where loja_id = l1 and chave_nfe like '3526120000%';
  r := r || E'\nnotaA: ' || (select documento_use || ' em ' || data_entrada || ' emit ' || data_emissao || ' valor=' || valor_produtos
                               || ' forn=' || (select nome || '/' || codigo_use from lojas.fornecedor f where f.id = c.fornecedor_id)
                               from lojas.compra c where c.id = c_a)
         || ' itens=' || (select string_agg(s.referencia || ' q' || ci.quantidade || ' @' || ci.custo_unit_nota, ', ' order by s.referencia)
                          from lojas.compra_item ci join lojas.sku k on k.id = ci.sku_id
                          join (select p.id, p.referencia_use as referencia from lojas.produto p) s on s.id = k.produto_id
                          where ci.compra_id = c_a);

  -- Lida de novo no dia seguinte (janela de 7 dias): nada duplica.
  perform lojas.use_gravar_entradas('901', pag1, null);
  perform lojas.use_gravar_entradas('901', pag2, null);
  r := r || E'\nrelida: compras=' || (select count(*) from lojas.compra where loja_id = l1)
         || ' pecas=' || (select sum(quantidade) from lojas.compra_item where compra_id = c_a)
         || ' valor=' || (select valor_produtos from lojas.compra where id = c_a);

  -- Nota B sem chave, para a loja 902 (destino), consultada pela 901.
  o := lojas.use_gravar_entradas('901', '[
    {"fornecedorLoja":1,"fornecedorCodigo":88,"fornecedor":"OUTRO FORNECEDOR","lojaDestino":902,"dataEntrada":"2026-12-20T00:00:00",
     "documento":"123","serieNf":"2","produto":8880001,"referencia":"E-REF1","cor1":"PRETO","tamanho":"M","qtde":5,"compra":41,"item":1}]', null);
  r := r || E'\nnotaB: ' || (select loja_id::text || '=' || (l2)::text || ' ' || chave_entrada || ' valor=' || valor_produtos
                               from lojas.compra where loja_id = l2);

  -- Linha sem referência e sem produto: não grava, aparece em "faltando".
  o := lojas.use_gravar_entradas('901', '[{"fornecedorCodigo":77,"documento":"999","qtde":1,"compra":10,"item":1}]', null);
  r := r || E'\nsem_peca=' || o::text;

  -- Margem: antes de conferir, custoReal da USE (50 → 0,5); conferida com frete, custo da compra.
  r := r || E'\nmargem_antes=' || (select round(margem_bruta, 3) from lojas.margem_sku m join lojas.sku s on s.id = m.sku_id
                                   where s.codigo_use = '8880001');
  update lojas.compra set frete = 10, custos_conferidos = true where id = c_a;
  r := r || ' margem_conferida=' || (select round(margem_bruta, 3) || ' custo=' || round(custo_medio, 2)
                                     from lojas.margem_sku m join lojas.sku s on s.id = m.sku_id where s.codigo_use = '8880001');

  -- Permissões
  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid'),
    (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l1), (u_gest, 'gestor', null);

  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: compras=' || (select count(*) from lojas.compra_resumo);
  foreach q in array array[
    $q$select lojas.use_gravar_entradas('901', '[]', null)$q$,
    $q$select count(*) from lojas.entrada_linha$q$] loop
    begin execute q; r := r || ' ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' NEGADO'; end;
  end loop;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\ngestor: ' || (select string_agg(documento_use || ' ' || fornecedor || ' ' || pecas || 'pc ' || valor_produtos, ' | ' order by documento_use)
                               from lojas.compra_resumo where loja_id in (l1, l2));
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
