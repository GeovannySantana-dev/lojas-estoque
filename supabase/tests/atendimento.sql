-- Teste do atendimento por WhatsApp (migração 0004).
-- Dados FICTÍCIOS; o bloco termina com erro de propósito e desfaz tudo.
do $$
declare
  l1 smallint; l2 smallint; c1 bigint; c2 bigint; n bigint; m bigint;
  u_gestor uuid := gen_random_uuid(); u_vend uuid := gen_random_uuid(); u_ger2 uuid := gen_random_uuid();
  r text := '';
  papel record; q text;
begin
  insert into lojas.loja (codigo_use, nome) values ('T1','Loja Teste 1') returning id into l1;
  insert into lojas.loja (codigo_use, nome) values ('T2','Loja Teste 2') returning id into l2;
  insert into lojas.whatsapp_numero values ('PNID-T1', l1, '+55 00 0000-0001'), ('PNID-T2', l2, '+55 00 0000-0002');

  -- 1. Cliente escreve na loja 1
  m := lojas.registrar_mensagem('PNID-T1','5500000000001','Cliente Teste','wamid.T1','entrada','cliente','text','Oi, tem o vestido no M?', now() - interval '10 min');
  select id into c1 from lojas.conversa where loja_id = l1;
  r := r || 'nova=' || (select status || '/' || nao_lidas from lojas.conversa where id = c1);
  -- 2. Webhook repetido: não duplica
  r := r || ' repetida=' || coalesce(lojas.registrar_mensagem('PNID-T1','5500000000001','Cliente Teste','wamid.T1','entrada','cliente','text','Oi, tem o vestido no M?', now() - interval '10 min')::text, 'ignorada')
       || ' msgs=' || (select count(*) from lojas.mensagem where conversa_id = c1);
  -- 3. Vendedora responde pelo app (eco da coexistência)
  perform lojas.registrar_mensagem('PNID-T1','5500000000001',null,'wamid.T2','saida','app','text','Temos sim! Te mando foto.', now() - interval '8 min');
  r := r || ' apos_resposta=' || (select status || '/' || nao_lidas from lojas.conversa where id = c1);
  -- 4. Cliente volta
  perform lojas.registrar_mensagem('PNID-T1','5500000000001',null,'wamid.T3','entrada','cliente','text','Obrigada', now() - interval '5 min');
  r := r || ' cliente_voltou=' || (select status from lojas.conversa where id = c1);
  -- 5. Opt-out
  perform lojas.registrar_mensagem('PNID-T1','5500000000001',null,'wamid.T4','entrada','cliente','text',' sair ', now());
  r := r || ' opt_out=' || (select opt_out from lojas.contato where wa_id = '5500000000001');
  -- 6. A mesma cliente na loja 2 = outra conversa, mesmo contato
  perform lojas.registrar_mensagem('PNID-T2','5500000000001',null,'wamid.T5','entrada','cliente','text','Oi', now());
  select id into c2 from lojas.conversa where loja_id = l2;
  r := r || ' contatos=' || (select count(*) from lojas.contato) || ' conversas=' || (select count(*) from lojas.conversa);
  -- 7. Número desconhecido é recusado
  begin
    perform lojas.registrar_mensagem('PNID-X','5500000000009',null,'wamid.X','entrada','cliente','text','?', now());
    r := r || ' numero_desconhecido=ACEITO(FALHA)';
  exception when others then r := r || ' numero_desconhecido=recusado';
  end;
  insert into lojas.sugestao (conversa_id, modelo, textos) values (c1, 'teste', '[{"texto":"a"}]'), (c2, 'teste', '[{"texto":"b"}]');

  insert into auth.users (id, aud, role, email) values
    (u_gestor,'authenticated','authenticated','gestor@teste.invalid'),
    (u_vend,'authenticated','authenticated','vendedora1@teste.invalid'),
    (u_ger2,'authenticated','authenticated','gerente2@teste.invalid');
  insert into lojas.perfil values (u_gestor,'gestor',null), (u_vend,'vendedora',l1), (u_ger2,'gerente',l2);

  for papel in select * from (values ('gestor', u_gestor), ('vendedora_loja1', u_vend), ('gerente_loja2', u_ger2), ('anon', null::uuid)) t(nome, uid) loop
    r := r || E'\n' || papel.nome || ':';
    perform set_config('request.jwt.claims',
      json_build_object('sub', papel.uid, 'role', case when papel.uid is null then 'anon' else 'authenticated' end)::text, true);
    execute 'set local role ' || case when papel.uid is null then 'anon' else 'authenticated' end;
    foreach q in array array['whatsapp_numero','conversa','mensagem','contato','sugestao','loja_info'] loop
      begin
        execute format('select count(*) from lojas.%I', q) into n;
        r := r || ' ' || q || '=' || n;
      exception when insufficient_privilege then r := r || ' ' || q || '=NEGADO';
      end;
    end loop;
    begin
      execute format('update lojas.conversa set status = %L where id = %s', 'venda_feita', c1);
      get diagnostics n = row_count; r := r || ' status_loja1=' || n;
    exception when insufficient_privilege then r := r || ' status_loja1=NEGADO';
    end;
    begin
      execute format('update lojas.contato set cliente_crm = %L, vinculo_em = now()', 'X');
      get diagnostics n = row_count; r := r || ' vincular_crm=' || n;
    exception when insufficient_privilege then r := r || ' vincular_crm=NEGADO';
    end;
    begin
      execute format('insert into lojas.mensagem (conversa_id, wa_message_id, direcao, origem, texto, enviada_em) values (%s, %L, %L, %L, %L, now())', c1, 'wamid.F', 'saida', 'api', 'falsa');
      r := r || ' inserir_msg=ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' inserir_msg=NEGADO';
    end;
    begin
      execute $q$select lojas.registrar_mensagem('PNID-T1','1','x','wamid.Y','entrada','cliente','text','x', now())$q$;
      r := r || ' registrar=ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' registrar=NEGADO';
    end;
    reset role;
  end loop;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
