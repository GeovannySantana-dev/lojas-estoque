-- Entrada por número de usuário + senha de 6 números (gerentes e vendedoras).
-- O número começa pelo dígito da loja: 101, 102... na loja 1; 201, 202... na loja 2.
-- Gestores continuam entrando pelo link no e-mail (veem custo, lucro e CPF).
set search_path = lojas;

alter table loja add column if not exists prefixo_usuario smallint unique check (prefixo_usuario between 1 and 9);
update loja set prefixo_usuario = codigo_use::smallint where codigo_use in ('1', '2') and prefixo_usuario is null;

alter table perfil
  add column if not exists usuario        smallint unique check (usuario between 101 and 999),
  add column if not exists nome           text,
  add column if not exists ativo          boolean not null default true,
  add column if not exists trocar_senha   boolean not null default false,
  add column if not exists erros_senha    smallint not null default 0,
  add column if not exists bloqueado_ate  timestamptz,
  add column if not exists ultimo_acesso  timestamptz,
  add constraint perfil_usuario_equipe check (usuario is null or (papel in ('gerente', 'vendedora') and nome is not null));

-- Segredo que o servidor mistura à senha de 6 números. A senha real no Auth é o resultado dessa mistura:
-- quem chamar o Auth direto, sem passar pela trava de tentativas, não consegue adivinhar nada.
create table if not exists segredo_acesso (
  unico boolean primary key default true check (unico),
  valor text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into segredo_acesso default values on conflict do nothing;
alter table segredo_acesso enable row level security;
revoke all on segredo_acesso from public, anon, authenticated;
grant select on segredo_acesso to service_role;
grant select, insert, update, delete on perfil to service_role;

-- Acesso desligado ou com senha provisória ainda não trocada = sem papel = o banco não mostra nada.
create or replace function papel_atual() returns text language sql stable security definer
set search_path = lojas as $$
  select papel from perfil where user_id = auth.uid() and ativo and not trocar_senha $$;

create or replace function loja_atual() returns smallint language sql stable security definer
set search_path = lojas as $$
  select loja_id from perfil where user_id = auth.uid() and ativo and not trocar_senha $$;

-- Quem sou eu (para o painel mostrar o nome e pedir a troca da senha provisória).
create or replace function meu_acesso() returns table (usuario smallint, nome text, trocar_senha boolean, ativo boolean)
language sql stable security definer set search_path = lojas as $$
  select usuario, nome, trocar_senha, ativo from perfil where user_id = auth.uid() $$;

-- Lista da equipe: só o gestor recebe linhas.
create or replace function equipe() returns table (
  usuario smallint, nome text, papel text, loja_id smallint, ativo boolean, trocar_senha boolean,
  bloqueado_ate timestamptz, ultimo_acesso timestamptz)
language sql stable security definer set search_path = lojas as $$
  select usuario, nome, papel, loja_id, ativo, trocar_senha, bloqueado_ate, ultimo_acesso
  from perfil where usuario is not null and papel_atual() = 'gestor' order by usuario $$;

-- Conta a tentativa ANTES de conferir a senha (com a linha travada, para tentativas simultâneas não escaparem).
-- A cada 5 erros seguidos bloqueia: 5 min, 10, 20, 40 e daí em diante 60.
create or replace function tentativa_acesso(p_usuario integer)
returns table (user_id uuid, trocar_senha boolean, bloqueado boolean)
language plpgsql security definer set search_path = lojas as $$
declare v perfil%rowtype;
begin
  select * into v from perfil p where p.usuario = p_usuario and p.ativo for update;
  if not found then return; end if;
  if v.bloqueado_ate > now() then
    return query select v.user_id, v.trocar_senha, true; return;
  end if;
  v.erros_senha := least(v.erros_senha + 1, 1000);
  update perfil p set erros_senha = v.erros_senha,
    bloqueado_ate = case when v.erros_senha % 5 = 0
      then now() + make_interval(mins => least(60, 5 * (2 ^ least(v.erros_senha / 5 - 1, 4))::int)) end
  where p.user_id = v.user_id;
  return query select v.user_id, v.trocar_senha, false;
end $$;

create or replace function acesso_ok(p_user_id uuid) returns void language sql security definer
set search_path = lojas as $$
  update perfil set erros_senha = 0, bloqueado_ate = null, ultimo_acesso = now() where user_id = p_user_id $$;

revoke all on function meu_acesso(), equipe() from public, anon;
grant execute on function meu_acesso(), equipe() to authenticated;
revoke all on function tentativa_acesso(integer), acesso_ok(uuid) from public, anon, authenticated;
grant execute on function tentativa_acesso(integer), acesso_ok(uuid) to service_role;
