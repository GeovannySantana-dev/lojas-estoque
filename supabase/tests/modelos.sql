-- Teste dos modelos de utilidade (migração 0006). Dados FICTÍCIOS; termina com erro de propósito e desfaz tudo.
do $$
declare
  l1 smallint; c1 bigint; m bigint; n int;
  u_vend uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid(); r text := '';
begin
  r := 'modelos=' || (select count(*) from lojas.modelo_mensagem)
    || ' ativos=' || (select count(*) from lojas.modelo_mensagem where ativo);
  -- Marketing não entra
  begin
    insert into lojas.modelo_mensagem (nome, categoria, titulo, quando_usar, corpo, variaveis)
    values ('promo', 'marketing', 'x', 'x', 'x', '[]');
    r := r || ' marketing=ACEITO(FALHA)';
  exception when check_violation then r := r || ' marketing=recusado';
  end;

  -- Envio com modelo fica marcado como template
  insert into lojas.loja (codigo_use, nome) values ('T1','Loja Teste 1') returning id into l1;
  insert into lojas.whatsapp_numero values ('PNID-T1', l1, 'teste');
  perform lojas.registrar_mensagem('PNID-T1','5500000000001','Cliente Teste','wamid.E1','entrada','cliente','text','Oi', now() - interval '2 days');
  select id into c1 from lojas.conversa where loja_id = l1;
  m := lojas.registrar_envio(c1, 'wamid.M1', 'Olá, Cliente! A peça X está separada…', null, 'pedido_separado');
  r := r || ' envio_modelo=' || (select tipo || '/' || modelo from lojas.mensagem where id = m);
  m := lojas.registrar_envio(c1, 'wamid.M2', 'texto', null);
  r := r || ' envio_livre=' || (select tipo || '/' || coalesce(modelo, '-') from lojas.mensagem where id = m);

  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid'),
    (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l1), (u_gest, 'gestor', null);

  -- Vendedora lê, mas não liga modelo nem cria
  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: le=' || (select count(*) from lojas.modelo_mensagem);
  update lojas.modelo_mensagem set ativo = true where nome = 'pedido_separado';
  get diagnostics n = row_count;
  r := r || ' ligar=' || case when n = 0 then 'NEGADO' else 'ACEITO(FALHA)' end;
  begin
    update lojas.modelo_mensagem set corpo = 'outro' where nome = 'pedido_separado';
    r := r || ' mudar_texto=ACEITO(FALHA)';
  exception when insufficient_privilege then r := r || ' mudar_texto=NEGADO';
  end;
  begin
    insert into lojas.modelo_mensagem (nome, titulo, quando_usar, corpo, variaveis) values ('x','x','x','x','[]');
    r := r || ' criar=ACEITO(FALHA)';
  exception when insufficient_privilege then r := r || ' criar=NEGADO';
  end;
  reset role;

  -- Gestor liga depois de aprovado na Meta
  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update lojas.modelo_mensagem set ativo = true where nome = 'pedido_separado';
  get diagnostics n = row_count;
  r := r || E'\ngestor: ligar=' || n;
  reset role;

  -- anon não vê
  set local role anon;
  begin
    perform count(*) from lojas.modelo_mensagem;
    r := r || E'\nanon: le=ACEITO(FALHA)';
  exception when insufficient_privilege then r := r || E'\nanon: le=NEGADO';
  end;
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
