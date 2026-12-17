-- Teste das despesas e do lucro por produto (migração 0010). Usuários FICTÍCIOS;
-- termina com erro de propósito e desfaz tudo. Mostra o que cada perfil enxerga
-- e o lucro real dos últimos 30 dias calculado com as despesas de cada loja.
do $$
declare
  u_gest uuid := gen_random_uuid(); u_ger uuid := gen_random_uuid(); u_vend uuid := gen_random_uuid();
  l smallint; r text := '';
begin
  select id into l from lojas.loja where codigo_use = '1';
  insert into auth.users (id, aud, role, email) values
    (u_gest, 'authenticated', 'authenticated', 'gestor-desp@teste.invalid'),
    (u_ger,  'authenticated', 'authenticated', 'gerente-desp@teste.invalid'),
    (u_vend, 'authenticated', 'authenticated', 'vendedora-desp@teste.invalid');
  insert into lojas.perfil values (u_gest, 'gestor', null), (u_ger, 'gerente', l), (u_vend, 'vendedora', l);

  perform set_config('request.jwt.claims', json_build_object('sub', u_gest, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || 'gestor: despesas=' || (select count(*) from lojas.loja_despesa)
       || ' linhas_produto=' || (select count(*) from lojas.lucro_produto_dia)
       || E'\n  30 dias: ' || coalesce((
         select json_agg(json_build_object('loja', x.loja_id, 'receita', round(x.receita), 'custo', round(x.custo),
                 'lucro_real_pct', round(100 * ((x.receita * (1 - d.variaveis_pct) - x.custo * (1 + d.entrada_pct)) / x.receita - d.fixas_pct), 1),
                 'confere_resumo', x.receita = y.receita) order by x.loja_id)::text
         from (select loja_id, sum(receita) receita, sum(custo) custo from lojas.lucro_produto_dia
               where dia >= current_date - 29 group by 1) x
         join (select loja_id, sum(receita) receita from lojas.lucro_realizado_dia
               where dia >= current_date - 29 group by 1) y using (loja_id)
         join lojas.loja_despesa d using (loja_id)), '[]')
       || E'\n  parametros: ' || (select string_agg(chave || '=' || valor, ' ' order by chave) from lojas.parametro
                                  where chave in ('giro_alto_mes', 'lucro_bom_pct'));
  begin update lojas.loja_despesa set fixas_pct = 0 where loja_id = l; r := r || ' ALTEROU(FALHA)';
  exception when insufficient_privilege then r := r || ' alterar=NEGADO'; end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_ger, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\ngerente: despesas=' || (select count(*) from lojas.loja_despesa)
       || ' linhas_produto=' || (select count(*) from lojas.lucro_produto_dia);
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', u_vend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  r := r || E'\nvendedora: despesas=' || (select count(*) from lojas.loja_despesa)
       || ' linhas_produto=' || (select count(*) from lojas.lucro_produto_dia);
  reset role;

  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
