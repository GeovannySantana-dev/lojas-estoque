-- Teste da entrada por número (migração 0016). Dados FICTÍCIOS; termina com erro de propósito e desfaz tudo.
do $$
declare
  l9 smallint; u_vend uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid(); r text := ''; t record; i int; q text;
begin
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste"}]');
  select id into l9 from lojas.loja where codigo_use = '901';
  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', '901@teste.invalid'), (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil (user_id, papel, loja_id, usuario, nome, trocar_senha) values (u_vend, 'vendedora', l9, 901, 'Ana Teste', true);
  insert into lojas.perfil values (u_gest, 'gestor', null);

  for i in 1..5 loop select * into t from lojas.tentativa_acesso(901); end loop;
  r := r || format('5a tentativa bloqueado=%s', t.bloqueado);
  select * into t from lojas.tentativa_acesso(901);
  r := r || format(E'\n6a bloqueado=%s min=%s', t.bloqueado, (select round(extract(epoch from bloqueado_ate - now()) / 60) from lojas.perfil where usuario = 901));
  update lojas.perfil set bloqueado_ate = now() - interval '1 second' where usuario = 901;
  for i in 1..5 loop select * into t from lojas.tentativa_acesso(901); end loop;
  r := r || format(E'\n10a min=%s', (select round(extract(epoch from bloqueado_ate - now()) / 60) from lojas.perfil where usuario = 901));
  perform lojas.acesso_ok(u_vend);
  r := r || format(E'\napos acertar erros=%s livre=%s', (select erros_senha from lojas.perfil where usuario = 901), (select bloqueado_ate is null from lojas.perfil where usuario = 901));
  r := r || format(E'\nnumero inexistente linhas=%s', (select count(*) from lojas.tentativa_acesso(999)));

  -- Vendedora com senha provisória: sem papel e sem dados. Depois de trocar: vendedora. Desligada: sem papel.
  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || format(E'\nprovisoria papel=%s loja=%s produtos=%s', coalesce(lojas.papel_atual(), '-'), coalesce(lojas.loja_atual()::text, '-'), (select count(*) from lojas.produto));
  r := r || format(E'\nmeu_acesso=%s equipe=%s', (select format('%s %s %s', usuario, nome, trocar_senha) from lojas.meu_acesso()), (select count(*) from lojas.equipe()));
  foreach q in array array['select 1 from lojas.perfil', 'select 1 from lojas.segredo_acesso', 'update lojas.perfil set papel = ''gestor''',
                           'select lojas.tentativa_acesso(901)', format('select lojas.acesso_ok(%L)', u_vend)] loop
    begin execute q; r := r || E'\nPASSOU: ' || q;
    exception when insufficient_privilege then r := r || E'\nNEGADO: ' || left(q, 40); end;
  end loop;
  reset role;
  update lojas.perfil set trocar_senha = false where usuario = 901;
  set local role authenticated;
  r := r || format(E'\ntrocada papel=%s loja_ok=%s ve_produtos=%s', lojas.papel_atual(), lojas.loja_atual() = l9, (select count(*) > 0 from lojas.produto));
  reset role;
  update lojas.perfil set ativo = false where usuario = 901;
  set local role authenticated;
  r := r || format(E'\ndesligada papel=%s produtos=%s', coalesce(lojas.papel_atual(), '-'), (select count(*) from lojas.produto));
  reset role;
  r := r || format(E'\ndesligada tentativa linhas=%s', (select count(*) from lojas.tentativa_acesso(901)));

  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || format(E'\ngestor papel=%s equipe=%s', lojas.papel_atual(), (select string_agg(usuario || ' ' || nome, ',') from lojas.equipe()));
  reset role;
  begin insert into lojas.perfil (user_id, papel, usuario, nome) values (gen_random_uuid(), 'gestor', 902, 'X'); r := r || E'\nPASSOU gestor com numero';
  exception when check_violation then r := r || E'\nNEGADO: gestor com numero'; end;
  raise exception E'RESULTADO (desfeito):\n%', r;
end $$;
