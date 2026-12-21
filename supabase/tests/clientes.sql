-- Teste de clientes, RFM, pós-compra/recompra e permissões (migração 0013). Dados FICTÍCIOS;
-- termina com erro de propósito e desfaz tudo. Para testar antes de aplicar: colar a 0013 antes.
create function pg_temp.vd(cod int, dias int, cli jsonb, total numeric default 100) returns jsonb language sql as $f$
  select jsonb_build_object('codigo', cod, 'emissao', to_char(current_date - dias, 'YYYY-MM-DD') || 'T00:00:00',
    'hora', '15.00', 'valorTotal', total, 'excluido', 0, 'cliente', cli,
    'itens', jsonb_build_array(jsonb_build_object('item', '001', 'codigo', 8880001, 'referencia', 'C-REF1', 'tamanho', 'M',
      'cores', jsonb_build_array(jsonb_build_object('descricao', 'PRETO')), 'descricao', 'VESTIDO TESTE',
      'qtde', 1, 'prcVenda', total, 'valorLiquido', total)))
$f$;

do $$
declare
  l1 smallint; l2 smallint; u_vend uuid := gen_random_uuid(); u_gest uuid := gen_random_uuid();
  r text := ''; o jsonb; q text; maria int; ana int;
  c_maria jsonb := '{"loja":1,"codigo":70001,"nome":"MARIA","sobrenome":"TESTE","cpf":"123.456.789-01","telefone1":null,"telefone2":"(67) 99999-0001","email":"Maria@Teste.invalid","nascimento":null,"cadastro":"2025-03-10T00:00:00","lgpd":null}';
  c_cf    jsonb := '{"loja":1,"codigo":1,"nome":"CONSUMIDOR FINAL","cpf":"","telefone2":""}';
  c_ana   jsonb := '{"loja":2,"codigo":70002,"nome":"ANA TESTE","cpf":"98765432100","telefone2":"67999990002"}';
  c_bia   jsonb := '{"loja":1,"codigo":70003,"nome":"BIA TESTE","cpf":"11122233344","telefone2":"999990003"}';
begin
  perform lojas.use_gravar_lojas('[{"codigo":"901","nome":"Loja Teste"},{"codigo":"902","nome":"Outra Teste"}]');
  select id into l1 from lojas.loja where codigo_use = '901';
  select id into l2 from lojas.loja where codigo_use = '902';

  -- Maria: 3 compras na 901 (100, 50 e 10 dias atrás). Consumidor final: 2 compras. Bia: 1 compra há 200 dias.
  o := lojas.use_gravar_vendas('901', jsonb_build_array(
         pg_temp.vd(91001, 100, c_maria), pg_temp.vd(91002, 50, c_maria), pg_temp.vd(91003, 10, c_maria, 300),
         pg_temp.vd(91004, 3, c_cf), pg_temp.vd(91005, 2, c_cf), pg_temp.vd(91006, 200, c_bia)), null);
  r := r || format('vendas901=%s', o);
  -- Ana: 1 compra na 902 há 4 dias (pós-compra).
  perform lojas.use_gravar_vendas('902', jsonb_build_array(pg_temp.vd(92001, 4, c_ana)), null);

  select id into maria from lojas.cliente where codigo_use = '70001';
  select id into ana from lojas.cliente where codigo_use = '70002';
  r := r || format(E'\nmaria: %s | cf_generica=%s | vendas_ligadas=%s',
         (select format('%s cpf=%s tel=%s email=%s cad=%s generica=%s', nome, cpf, telefone, email, cadastrado_em, generica)
            from lojas.cliente where id = maria),
         (select generica from lojas.cliente where codigo_use = '1' and loja_cadastro = '1'),
         (select count(*) from lojas.venda v join lojas.loja l on l.id = v.loja_id
           where l.codigo_use in ('901','902') and v.cliente_id is not null));

  -- Releitura do histórico (p_so_cliente): venda que existe só ganha a cliente, itens não mudam.
  update lojas.venda set cliente_id = null where cupom_use = '91001' and loja_id = l1;
  o := lojas.use_gravar_vendas('901', jsonb_build_array(jsonb_set(pg_temp.vd(91001, 100, c_maria), '{itens}', '[]')), null, true);
  r := r || format(E'\nreleitura=%s cliente_voltou=%s itens_intactos=%s', o,
         (select cliente_id = maria from lojas.venda where cupom_use = '91001' and loja_id = l1),
         (select count(*) from lojas.venda_item vi join lojas.venda v on v.id = vi.venda_id
           where v.cupom_use = '91001' and v.loja_id = l1));

  -- RFM
  q := lojas.calcular_rfm()::text;
  r := r || format(E'\nrfm_linhas=%s %s', q,
         (select string_agg(format('%s: %s R%sF%s compras=%s int=%s recompra=%sd loja=%s', c.nome, x.segmento, x.r, x.f,
                                   x.compras, x.intervalo_dias, x.recompra_em - current_date, l.codigo_use), ' | ' order by c.nome)
            from lojas.cliente_rfm x join lojas.cliente c on c.id = x.cliente_id join lojas.loja l on l.id = x.loja_id
           where l.codigo_use in ('901','902')));

  -- Permissões
  insert into auth.users (id, aud, role, email) values
    (u_vend, 'authenticated', 'authenticated', 'vendedora@teste.invalid'),
    (u_gest, 'authenticated', 'authenticated', 'gestor@teste.invalid');
  insert into lojas.perfil values (u_vend, 'vendedora', l1), (u_gest, 'gestor', null);

  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || format(E'\nvendedora901: %s itens=%s',
         (select string_agg(format('%s cpf=%s valor=%s dias=%s', nome, coalesce(cpf, '-'), coalesce(valor::text, '-'), dias),
                            ' | ' order by nome) from lojas.cliente_painel),
         (select format('%s preco=%s', count(*), coalesce(max(valor)::text, '-')) from lojas.cliente_compra_item));
  perform lojas.registrar_contato(maria, 'recompra');
  r := r || ' contato_maria=ok';
  perform lojas.marcar_nao_contatar(maria, true);
  r := r || format(' sair_maria=%s', (select nao_contatar from lojas.cliente_painel where cliente_id = maria));
  foreach q in array array[
    format('select lojas.registrar_contato(%s, %L)', ana, 'pos_compra'),
    format('select lojas.marcar_nao_contatar(%s, false)', maria),
    'select count(*) from lojas.cliente',
    'select count(*) from lojas.cliente_rfm',
    'select count(*) from lojas.cliente_contato',
    'select lojas.calcular_rfm()'] loop
    begin execute q; r := r || ' ACEITO(FALHA)';
    exception when insufficient_privilege then r := r || ' NEGADO'; end;
  end loop;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || format(E'\ngestor: %s',
         (select string_agg(format('%s cpf=%s valor=%s m=%s recompra_feita=%s', p.nome, coalesce(p.cpf, '-'),
                                   coalesce(p.valor::text, '-'), coalesce(p.m::text, '-'), p.ultima_recompra is not null),
                            ' | ' order by p.nome)
            from lojas.cliente_painel p join lojas.loja l on l.id = p.loja_id where l.codigo_use in ('901','902')));
  perform lojas.marcar_nao_contatar(maria, false);
  r := r || format(' gestor_desfaz_sair=%s', not (select nao_contatar from lojas.cliente_painel where cliente_id = maria));
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
