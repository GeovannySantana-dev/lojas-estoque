-- Teste do envio pelo painel (migração 0005). Dados FICTÍCIOS; termina com erro de propósito e desfaz tudo.
do $$
declare
  l1 smallint; c1 bigint; m bigint; u_vend uuid := gen_random_uuid(); r text := ''; q text;
begin
  insert into lojas.loja (codigo_use, nome) values ('T1','Loja Teste 1') returning id into l1;
  insert into lojas.whatsapp_numero values ('PNID-T1', l1, 'teste');
  perform lojas.registrar_mensagem('PNID-T1','5500000000001','Cliente Teste','wamid.E1','entrada','cliente','text','Oi', now() - interval '5 min');
  select id into c1 from lojas.conversa where loja_id = l1;

  -- 1. Envio registrado: saída pela API, conversa passa a esperar a cliente
  m := lojas.registrar_envio(c1, 'wamid.S1', 'Oi! Temos sim.', null);
  r := r || 'envio=' || (select origem || '/' || status_envio from lojas.mensagem where id = m)
         || ' conversa=' || (select status || '/' || nao_lidas from lojas.conversa where id = c1);
  -- 2. Repetido não duplica
  r := r || ' repetido=' || coalesce(lojas.registrar_envio(c1, 'wamid.S1', 'x', null)::text, 'ignorado');
  -- 3. Situação só avança: entregue → lida; entregue de novo não volta
  perform lojas.atualizar_status_envio('wamid.S1', 'entregue', null, now());
  perform lojas.atualizar_status_envio('wamid.S1', 'lida', null, now());
  r := r || ' volta_atras=' || lojas.atualizar_status_envio('wamid.S1', 'entregue', null, now())
         || ' final=' || (select status_envio from lojas.mensagem where wa_message_id = 'wamid.S1');
  -- 4. Falha sempre vale e guarda o erro
  perform lojas.registrar_envio(c1, 'wamid.S2', 'Outra', null);
  perform lojas.atualizar_status_envio('wamid.S2', 'falhou', '131047: fora da janela', now());
  r := r || ' falha=' || (select status_envio || ' (' || erro_envio || ')' from lojas.mensagem where wa_message_id = 'wamid.S2');
  -- 5. Mensagem de entrada não recebe situação de envio
  r := r || ' entrada_intacta=' || (not lojas.atualizar_status_envio('wamid.E1', 'lida', null, now()));

  -- 6. Pela tela ninguém grava envio nem muda situação
  insert into auth.users (id, aud, role, email) values (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l1);
  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: le_status=' || (select status_envio from lojas.mensagem where wa_message_id = 'wamid.S1');
  foreach q in array array[
    $q$select lojas.registrar_envio(1, 'wamid.F', 'falsa', null)$q$,
    $q$select lojas.atualizar_status_envio('wamid.S2', 'lida', null, now())$q$,
    $q$update lojas.mensagem set status_envio = 'lida' where wa_message_id = 'wamid.S2'$q$] loop
    begin
      execute q;
      r := r || ' ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' NEGADO';
    end;
  end loop;
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
