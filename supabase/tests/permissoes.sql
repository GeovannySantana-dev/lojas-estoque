-- Teste de permissões do banco de estoque das lojas.
-- Cria dados FICTÍCIOS, testa o que cada papel enxerga e desfaz tudo:
-- o bloco termina com um erro de propósito, que reverte a transação inteira.
-- O resultado aparece na mensagem do erro ("RESULTADO ...").
do $$
declare
  u_gestor uuid := gen_random_uuid();
  u_gerente uuid := gen_random_uuid();
  u_vend uuid := gen_random_uuid();
  u_sem uuid := gen_random_uuid();
  l1 smallint; l2 smallint; s1 int; c1 bigint; v1 bigint; v2 bigint; vi1 bigint; vi2 bigint;
  r text := '';
  n bigint;
  q text;
  papel record;
begin
  insert into lojas.loja (codigo_use, nome) values ('T1','Loja Teste 1') returning id into l1;
  insert into lojas.loja (codigo_use, nome) values ('T2','Loja Teste 2') returning id into l2;
  insert into lojas.marca (nome) values ('Marca Teste');
  insert into lojas.fornecedor (nome, cnpj, uf) values ('Fornecedor Teste', '00000000000000', 'SP');
  insert into lojas.produto (referencia_use, descricao, marca_id, fornecedor_id)
    values ('REF-T', 'Vestido teste', (select id from lojas.marca limit 1), (select id from lojas.fornecedor limit 1));
  insert into lojas.sku (produto_id, codigo_barras, tamanho, cor, preco_venda)
    values ((select id from lojas.produto limit 1), '0000000000001', 'M', 'Azul', 200) returning id into s1;
  insert into lojas.compra (loja_id, documento_use, data_entrada, valor_produtos, frete, impostos_entrada)
    values (l1, 'E-1', current_date, 1000, 50, 119) returning id into c1;
  insert into lojas.compra_item (compra_id, sku_id, quantidade, custo_unit_nota) values (c1, s1, 10, 100);
  insert into lojas.venda (loja_id, cupom_use, vendido_em, total) values (l1, 'C-1', now(), 200) returning id into v1;
  insert into lojas.venda (loja_id, cupom_use, vendido_em, total) values (l2, 'C-2', now(), 200) returning id into v2;
  insert into lojas.venda_item (venda_id, sku_id, quantidade, preco_unit) values (v1, s1, 1, 200) returning id into vi1;
  insert into lojas.venda_item (venda_id, sku_id, quantidade, preco_unit) values (v2, s1, 1, 200) returning id into vi2;
  insert into lojas.venda_item_custo values (vi1, 116.9), (vi2, 116.9);
  insert into lojas.venda_cliente (venda_id, cpf) values (v1, '00000000000');
  insert into lojas.saldo_use values (current_date, l1, s1, 9);

  insert into auth.users (id, aud, role, email) values
    (u_gestor,'authenticated','authenticated','gestor@teste.invalid'),
    (u_gerente,'authenticated','authenticated','gerente@teste.invalid'),
    (u_vend,'authenticated','authenticated','vendedora@teste.invalid'),
    (u_sem,'authenticated','authenticated','semperfil@teste.invalid');
  insert into lojas.perfil values (u_gestor,'gestor',null), (u_gerente,'gerente',l1), (u_vend,'vendedora',l1);

  -- Conta duplicada: o mesmo cupom não pode entrar duas vezes.
  begin
    insert into lojas.venda (loja_id, cupom_use, vendido_em, total) values (l1, 'C-1', now(), 200);
    r := r || ' | DUPLICADO ACEITO (FALHA)';
  exception when unique_violation then r := r || ' | cupom duplicado recusado';
  end;

  for papel in select * from (values ('gestor', u_gestor), ('gerente', u_gerente), ('vendedora', u_vend), ('sem_perfil', u_sem), ('anon', null::uuid)) t(nome, uid) loop
    r := r || E'\n' || papel.nome || ':';
    perform set_config('request.jwt.claims',
      json_build_object('sub', papel.uid, 'role', case when papel.uid is null then 'anon' else 'authenticated' end)::text, true);
    execute 'set local role ' || case when papel.uid is null then 'anon' else 'authenticated' end;
    foreach q in array array['sku','saldo_use','venda','venda_item','compra','compra_item','fornecedor','venda_item_custo','margem_sku','lucro_realizado_dia','estoque_atual','giro_sku','compra_resumo','venda_cliente','perfil'] loop
      begin
        execute format('select count(*) from lojas.%I', q) into n;
        r := r || ' ' || q || '=' || n;
      exception when insufficient_privilege then r := r || ' ' || q || '=NEGADO';
      end;
    end loop;
    -- Atualizar frete (só gestor deveria conseguir; os outros afetam 0 linhas ou são negados)
    begin
      execute format('update lojas.compra set frete = 60 where id = %s', c1);
      get diagnostics n = row_count;
      r := r || ' update_frete=' || n;
    exception when insufficient_privilege then r := r || ' update_frete=NEGADO';
    end;
    -- Mudar valor dos produtos da compra: ninguém pela API
    begin
      execute format('update lojas.compra set valor_produtos = 1 where id = %s', c1);
      get diagnostics n = row_count;
      r := r || ' update_valor=' || n;
    exception when insufficient_privilege then r := r || ' update_valor=NEGADO';
    end;
    reset role;
  end loop;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
