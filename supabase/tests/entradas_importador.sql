-- Grava, relê e confere uma nota FICTÍCIA com o papel do importador (service_role), como na rodada real.
-- O teste entradas.sql roda como dono do banco e por isso não pegou a falta de permissão da 0012.
-- Termina com erro de propósito e desfaz tudo.
do $$
declare
  o jsonb; r text := ''; c bigint;
  pag jsonb := '[{"fornecedorLoja":1,"fornecedorCodigo":77001,"fornecedor":"FORNECEDOR TESTE LTDA","lojaDestino":901,
     "dateEmi":"2026-12-18T00:00:00","dataEntrada":"2026-12-19T00:00:00","documento":5501,"produto":8880002,
     "descricao":"SAIA TESTE","tamanho":"P","referencia":"E-REF2","cor1":"BEGE","qtde":3,"venda":80,"compra":30,
     "chaveNfe":"35261200000000000000550010000055011000000001","serieNf":1,"item":1}]';
begin
  set local role service_role;
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste"}]');
  o := lojas.use_gravar_entradas('901', pag, null);
  r := 'papel=' || current_user || ' 1a=' || o::text;
  o := lojas.use_gravar_entradas('901', pag, null);
  r := r || E'\n2a=' || o::text;
  select id into c from lojas.compra where chave_nfe = '35261200000000000000550010000055011000000001';
  r := r || E'\nvalor=' || (select valor_produtos from lojas.compra where id = c)
         || ' linhas=' || (select count(*) from lojas.entrada_linha where compra_id = c)
         || ' pecas=' || (select sum(quantidade) from lojas.compra_item where compra_id = c);
  reset role;
  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
