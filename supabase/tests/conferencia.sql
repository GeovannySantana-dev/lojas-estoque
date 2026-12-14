-- Teste da conferência de saldo (migração 0009). Loja e peças FICTÍCIAS; termina com erro de
-- propósito e desfaz tudo. Também mostra o resumo real das lojas visto por um gestor de teste.
do $$
declare
  l smallint; s1 int; s2 int; s3 int; v bigint;
  u_gest uuid := gen_random_uuid(); u_ger uuid := gen_random_uuid(); u_vend uuid := gen_random_uuid();
  r text := '';
begin
  insert into lojas.loja (codigo_use, nome) values ('9909', 'Loja Teste Conferência') returning id into l;
  perform lojas._produto('T-CONF', 'PECA TESTE');
  insert into lojas.sku (produto_id, codigo_barras, cor, tamanho)
  select id, x, 'PRETO', 'M' from lojas.produto, (values ('T-CONF-1'), ('T-CONF-2'), ('T-CONF-3')) b(x)
  where referencia_use = 'T-CONF';
  select id into s1 from lojas.sku where codigo_barras = 'T-CONF-1';
  select id into s2 from lojas.sku where codigo_barras = 'T-CONF-2';
  select id into s3 from lojas.sku where codigo_barras = 'T-CONF-3';

  -- Foto de ontem (05:00): s1=5, s2=2. Foto de hoje (05:00): s1=3 (vendeu 2: bate),
  -- s2=-1 (vendeu 1, esperado 1: saíram 2 sem venda e ficou negativo), s3=4 (chegou sem compra lida).
  -- s1 também tem venda cancelada (não conta) e venda depois da foto de hoje (fica para amanhã).
  insert into lojas.saldo_foto (loja_id, data, completa, linhas, tirada_em) values
    (l, current_date - 1, true, 2, (current_date - 1 + time '05:00') at time zone 'America/Sao_Paulo'),
    (l, current_date,     true, 3, (current_date + time '05:00') at time zone 'America/Sao_Paulo');
  insert into lojas.saldo_use (data, loja_id, sku_id, quantidade) values
    (current_date - 1, l, s1, 5), (current_date - 1, l, s2, 2),
    (current_date, l, s1, 3), (current_date, l, s3, 4), (current_date, l, s2, -1);

  insert into lojas.venda (loja_id, cupom_use, vendido_em, total, cancelada)
  values (l, 'C1', (current_date - 1 + time '15:00') at time zone 'America/Sao_Paulo', 300, false) returning id into v;
  insert into lojas.venda_item (venda_id, sku_id, quantidade, preco_unit, desconto) values (v, s1, 2, 100, 0), (v, s2, 1, 100, 0);
  insert into lojas.venda (loja_id, cupom_use, vendido_em, total, cancelada)
  values (l, 'C2', (current_date - 1 + time '16:00') at time zone 'America/Sao_Paulo', 100, true) returning id into v;
  insert into lojas.venda_item (venda_id, sku_id, quantidade, preco_unit, desconto) values (v, s1, 1, 100, 0);
  -- Venda depois da foto de hoje: fica para a conferência de amanhã.
  insert into lojas.venda (loja_id, cupom_use, vendido_em, total, cancelada)
  values (l, 'C3', (current_date + time '10:00') at time zone 'America/Sao_Paulo', 100, false) returning id into v;
  insert into lojas.venda_item (venda_id, sku_id, quantidade, preco_unit, desconto) values (v, s1, 1, 100, 0);

  perform lojas.conferir_saldos(3);

  insert into auth.users (id, aud, role, email) values
    (u_gest, 'authenticated', 'authenticated', 'gestor-conf@teste.invalid'),
    (u_ger,  'authenticated', 'authenticated', 'gerente-conf@teste.invalid'),
    (u_vend, 'authenticated', 'authenticated', 'vendedora-conf@teste.invalid');
  insert into lojas.perfil values (u_gest, 'gestor', null), (u_ger, 'gerente', l), (u_vend, 'vendedora', l);

  -- Gestor
  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || 'gestor: ' || coalesce((select string_agg(c.descricao || ' ' || k.codigo_barras || ' ant=' || c.saldo_anterior
            || ' vend=' || c.vendido || ' esp=' || c.saldo_esperado || ' hoje=' || c.saldo_atual || ' dif=' || c.diferenca, '; ' order by k.codigo_barras)
          from lojas.conferencia_saldo c join lojas.sku k on k.id = c.sku_id where c.loja_id = l), 'nada')
       || E'\n  resumo teste: ' || (select row_to_json(d)::text from lojas.conferencia_dia d where d.loja_id = l)
       || E'\n  resumo real: ' || coalesce((select json_agg(json_build_object('loja', d.loja_id, 'dia', d.data, 'dif', d.pecas_com_diferenca,
            'entraram', d.entraram_sem_compra_lida, 'sairam', d.sairam_sem_venda, 'neg_skus', d.skus_negativos, 'neg_pecas', d.pecas_negativas)
            order by d.data, d.loja_id)::text from lojas.conferencia_dia d where d.loja_id <> l), '[]')
       || E'\n  negativos (todas as lojas): ' || (select count(*) from lojas.saldo_negativo);
  reset role;

  -- Gerente da loja de teste: só a própria loja
  perform set_config('request.jwt.claims', json_build_object('sub', u_ger, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\ngerente: linhas=' || (select count(*) from lojas.conferencia_saldo)
       || ' lojas=' || (select count(distinct loja_id) from lojas.conferencia_dia)
       || ' negativos=' || (select count(*) from lojas.saldo_negativo);
  reset role;

  -- Vendedora: nada
  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: linhas=' || (select count(*) from lojas.conferencia_saldo)
       || ' resumo=' || (select count(*) from lojas.conferencia_dia)
       || ' negativos=' || (select count(*) from lojas.saldo_negativo);
  begin perform lojas.conferir_saldos(3); r := r || ' RODOU_CONFERIR(FALHA)';
  exception when insufficient_privilege then r := r || ' conferir=NEGADO'; end;
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
