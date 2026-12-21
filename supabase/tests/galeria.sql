-- Teste da galeria de fotos/vídeos das peças e da busca (migração 0015). Dados FICTÍCIOS;
-- termina com erro de propósito e desfaz tudo. Para testar antes de aplicar: colar a 0015 antes.
do $$
declare
  l1 smallint; l2 smallint; prod int; prod2 int; m1 bigint; m2 bigint; conv bigint; ct bigint;
  u_vend uuid := gen_random_uuid(); u_ger uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid();
  r text := ''; q text;
begin
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste"},{"codigo":"902","nome":"Outra Teste"}]');
  select id into l1 from lojas.loja where codigo_use = '901';
  select id into l2 from lojas.loja where codigo_use = '902';

  insert into lojas.produto (referencia_use, descricao) values ('ZT-REF77', 'VESTIDO FLORAL TESTE') returning id into prod;
  insert into lojas.produto (referencia_use, descricao) values ('ZT-REF78', 'BLUSA LISA TESTE') returning id into prod2;
  insert into lojas.sku (produto_id, codigo_barras, tamanho, cor, codigo_use) values
    (prod, 'USE-T990001', 'P', 'VERDE ZT', '990001'), (prod, 'USE-T990002', 'M', 'VERDE ZT', '990002'),
    (prod, 'USE-T990003', 'M', 'PRETO ZT', '990003'), (prod2, 'USE-T990004', 'U', 'BRANCO ZT', '990004');
  insert into lojas.saldo_foto values (l1, current_date, true, 3), (l2, current_date, true, 1);
  insert into lojas.saldo_use (data, loja_id, sku_id, quantidade)
  select current_date, l1, id, 2 from lojas.sku where codigo_use in ('990001', '990002')
  union all select current_date, l2, id, 5 from lojas.sku where codigo_use = '990001';

  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid'),
    (u_ger,  'authenticated', 'authenticated', 'gerente@teste.invalid'),
    (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l1), (u_ger, 'gerente', l1), (u_gest, 'gestor', null);

  -- Gerente cadastra: 2 fotos do verde, 1 vídeo que vale para todas as cores.
  perform set_config('request.jwt.claims', json_build_object('sub', u_ger, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into lojas.peca_midia (produto_id, cor, tipo, caminho, mime, bytes, ordem)
  values (prod, 'VERDE ZT', 'foto', 'zt/teste-1.jpg', 'image/jpeg', 1000, 1) returning id into m1;
  insert into lojas.peca_midia (produto_id, cor, tipo, caminho, mime, bytes, ordem)
  values (prod, 'VERDE ZT', 'foto', 'zt/teste-2.jpg', 'image/jpeg', 1000, 2);
  insert into lojas.peca_midia (produto_id, cor, tipo, caminho, mime, bytes)
  values (prod, null, 'video', 'zt/teste.mp4', 'video/mp4', 5000) returning id into m2;
  insert into storage.objects (bucket_id, name, owner_id) values ('pecas', 'zt/teste-1.jpg', u_ger::text);
  r := r || format('gerente: midias=%s arquivo=ok', (select count(*) from lojas.peca_midia where produto_id = prod));
  insert into lojas.peca_codigo (codigo, produto_id, cor) values ('7891234567895', prod2, 'BRANCO ZT');
  r := r || ' codigo_ligado=ok';

  -- Vendedora: vê e busca, mas não cadastra nem apaga.
  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  r := r || E'\nvendedora:';
  foreach q in array array['990002', '0000990002', '0000009900025', 'ZT-REF77', 'floral verde', 'zt-ref7', '7891234567895', 'x'] loop
    r := r || format(E'\n  [%s] %s', q, coalesce((select string_agg(format('%s %s exato=%s fotos=%s videos=%s %s',
             b.referencia, b.cor, b.exato, b.fotos, b.videos, b.tamanhos), ' | ' order by b.exato desc, b.cor)
           from lojas.buscar_peca(q) b), '(nada)'));
  end loop;
  r := r || format(E'\n  lista_verde=%s arquivo_visivel=%s',
         (select string_agg(tipo || ':' || caminho, ',' order by tipo, ordem) from lojas.peca_midia_lista
           where produto_id = prod and (cor is null or cor = 'VERDE ZT')),
         (select count(*) from storage.objects where bucket_id = 'pecas' and name = 'zt/teste-1.jpg'));
  foreach q in array array[
    format('insert into lojas.peca_midia (produto_id, tipo, caminho, mime) values (%s, %L, %L, %L)', prod, 'foto', 'zt/x.jpg', 'image/jpeg'),
    format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'pecas', 'zt/x.jpg'),
    format('insert into lojas.peca_codigo (codigo, produto_id) values (%L, %s)', '123', prod),
    format('select lojas.registrar_envio(1, %L, %L, %L::uuid, null, %L, %s)', 'wamid.zt', 'x', u_vend, 'image', m1)] loop
    begin execute q; r := r || ' ACEITO(FALHA)';
    exception when insufficient_privilege or check_violation then r := r || ' NEGADO';
              when others then if sqlerrm ~* 'row-level|permission|policy' then r := r || ' NEGADO'; else r := r || ' ERRO:' || sqlerrm; end if;
    end;
  end loop;
  -- Apagar: a política filtra (0 linhas), não dá erro.
  delete from lojas.peca_midia where id = m1;
  r := r || format(' apagou=%s', not exists (select 1 from lojas.peca_midia where id = m1));

  -- Gestor: saldo é a soma das lojas.
  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  r := r || format(E'\ngestor [990001]: %s', (select string_agg(format('%s %s', b.cor, b.tamanhos), ' | ')
                                              from lojas.buscar_peca('990001') b));
  reset role;

  -- Envio registrado com a foto (como a função "enviar" grava).
  insert into lojas.contato (wa_id, nome_perfil) values ('5500000000099', 'ZT') returning id into ct;
  insert into lojas.conversa (loja_id, contato_id) values (l1, ct) returning id into conv;
  perform lojas.registrar_envio(conv, 'wamid.zt1', 'Foto: ZT-REF77', u_vend, null, 'image', m1);
  r := r || format(E'\nenvio: %s', (select format('tipo=%s midia_ok=%s texto=%s', tipo, midia_id = m1, texto)
                                   from lojas.mensagem where wa_message_id = 'wamid.zt1'));
  raise exception E'RESULTADO (desfeito):\n%', r;
end $$;
