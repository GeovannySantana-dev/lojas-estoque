-- Clientes que escondem o telefone (nome de usuário do WhatsApp).
-- A Meta pode mandar a mensagem sem telefone, só com o BSUID: um código da cliente que vale para
-- uma empresa (portfólio). A mesma cliente pode ter um BSUID em cada loja, por isso ficam em tabela própria.
-- Regra: BSUID e telefone no MESMO aviso da Meta são a mesma conta do WhatsApp. Nada é unido por nome.

alter table lojas.contato alter column wa_id drop not null;
alter table lojas.contato add column if not exists usuario_wa text;   -- @ da cliente; ela pode trocar, não identifica

create table if not exists lojas.contato_bsuid (
  loja_id       smallint not null references lojas.loja(id),
  bsuid         text not null,
  contato_id    bigint not null references lojas.contato(id) on delete cascade,
  atualizado_em timestamptz not null default now(),
  primary key (loja_id, bsuid),
  unique (loja_id, contato_id)
);
create index if not exists contato_bsuid_contato_idx on lojas.contato_bsuid (contato_id);
alter table lojas.contato_bsuid enable row level security;
revoke all on lojas.contato_bsuid from public, anon, authenticated;
grant select, insert, update, delete on lojas.contato_bsuid to service_role;

-- Junta dois registros da mesma conta (chegou sem telefone e depois o telefone apareceu).
create or replace function lojas._unir_contatos(p_de bigint, p_para bigint) returns void
language plpgsql security definer set search_path = lojas as $$
declare c record; v_dest bigint;
begin
  if p_de = p_para then return; end if;
  for c in select * from conversa where contato_id = p_de loop
    select id into v_dest from conversa where loja_id = c.loja_id and contato_id = p_para;
    if v_dest is null then
      update conversa set contato_id = p_para where id = c.id;
    else
      update mensagem set conversa_id = v_dest where conversa_id = c.id;
      update sugestao set conversa_id = v_dest where conversa_id = c.id;
      update conversa d set
        status = case when coalesce(c.ultima_msg_em, '-infinity') > coalesce(d.ultima_msg_em, '-infinity') then c.status else d.status end,
        ultima_msg_em = greatest(d.ultima_msg_em, c.ultima_msg_em),
        ultima_msg_cliente_em = greatest(d.ultima_msg_cliente_em, c.ultima_msg_cliente_em),
        nao_lidas = d.nao_lidas + c.nao_lidas
      where d.id = v_dest;
      delete from conversa where id = c.id;
    end if;
  end loop;
  delete from contato_bsuid a where a.contato_id = p_de
    and exists (select 1 from contato_bsuid b where b.contato_id = p_para and b.loja_id = a.loja_id);
  update contato_bsuid set contato_id = p_para where contato_id = p_de;
  update contato d set
    nome_perfil = coalesce(d.nome_perfil, o.nome_perfil),
    usuario_wa  = coalesce(d.usuario_wa, o.usuario_wa),
    cliente_crm = case when d.cliente_crm is null then o.cliente_crm else d.cliente_crm end,
    vinculo_por = case when d.cliente_crm is null then o.vinculo_por else d.vinculo_por end,
    vinculo_em  = case when d.cliente_crm is null then o.vinculo_em  else d.vinculo_em  end,
    opt_out     = d.opt_out or o.opt_out,               -- quem pediu para sair continua fora
    opt_out_em  = coalesce(d.opt_out_em, o.opt_out_em)
  from contato o where d.id = p_para and o.id = p_de;
  delete from contato where id = p_de;
end $$;

-- Passa o telefone para p_contato. Se outro registro o tinha (dona antiga do número), ele fica com o
-- histórico e perde o telefone; as conversas NÃO se misturam. O pedido de saída do número é mantido.
create or replace function lojas._dar_telefone(p_contato bigint, p_wa_id text) returns void
language plpgsql security definer set search_path = lojas as $$
declare v_saiu boolean; v_em timestamptz;
begin
  update contato set wa_id = null where wa_id = p_wa_id and id <> p_contato
  returning opt_out, opt_out_em into v_saiu, v_em;
  update contato set wa_id = p_wa_id, opt_out = opt_out or coalesce(v_saiu, false),
         opt_out_em = coalesce(opt_out_em, v_em)
  where id = p_contato;
end $$;

create or replace function lojas._contato_de(p_loja smallint, p_wa_id text, p_bsuid text, p_nome text, p_usuario text)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare v_bs bigint; v_tel bigint; v_id bigint; v_wa text;
begin
  if p_wa_id is null and p_bsuid is null then raise exception 'mensagem sem telefone e sem BSUID'; end if;
  if p_bsuid is not null then
    select contato_id into v_bs from contato_bsuid where loja_id = p_loja and bsuid = p_bsuid;
  end if;
  if p_wa_id is not null then select id into v_tel from contato where wa_id = p_wa_id; end if;

  v_id := coalesce(v_bs, v_tel);
  if v_bs is not null and p_wa_id is not null and v_tel is distinct from v_bs then
    select wa_id into v_wa from contato where id = v_bs;
    if v_wa is null and v_tel is not null then
      perform _unir_contatos(v_bs, v_tel); v_id := v_tel;   -- o telefone apareceu: mesma conta
    else
      perform _dar_telefone(v_bs, p_wa_id);                 -- telefone novo da mesma conta
    end if;
  end if;

  if v_id is null then
    insert into contato (wa_id, nome_perfil, usuario_wa) values (p_wa_id, p_nome, p_usuario)
    on conflict (wa_id) do update set nome_perfil = coalesce(excluded.nome_perfil, contato.nome_perfil)
    returning id into v_id;
  else
    update contato set nome_perfil = coalesce(p_nome, nome_perfil), usuario_wa = coalesce(p_usuario, usuario_wa)
    where id = v_id and (nome_perfil is distinct from coalesce(p_nome, nome_perfil)
                      or usuario_wa is distinct from coalesce(p_usuario, usuario_wa));
  end if;

  if p_bsuid is not null then
    delete from contato_bsuid where loja_id = p_loja and contato_id = v_id and bsuid <> p_bsuid;
    insert into contato_bsuid (loja_id, bsuid, contato_id) values (p_loja, p_bsuid, v_id)
    on conflict (loja_id, bsuid) do update set contato_id = excluded.contato_id, atualizado_em = now()
      where contato_bsuid.contato_id <> excluded.contato_id;
  end if;
  return v_id;
end $$;

-- Mesma função de antes, com dois campos novos no fim (opcionais: a versão antiga do webhook segue valendo).
drop function if exists lojas.registrar_mensagem(text, text, text, text, text, text, text, text, timestamptz);
create or replace function lojas.registrar_mensagem(
  p_phone_number_id text, p_wa_id text, p_nome text, p_wa_message_id text,
  p_direcao text, p_origem text, p_tipo text, p_texto text, p_enviada_em timestamptz,
  p_bsuid text default null, p_usuario text default null)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare
  v_loja smallint; v_contato bigint; v_conversa bigint; v_msg bigint;
begin
  select loja_id into v_loja from whatsapp_numero where phone_number_id = p_phone_number_id;
  if v_loja is null then
    raise exception 'número % não cadastrado em whatsapp_numero', p_phone_number_id;
  end if;
  -- Repetida: sai antes de mexer no contato (um aviso antigo reenviado não desfaz uma troca de número).
  if exists (select 1 from mensagem where wa_message_id = p_wa_message_id) then return null; end if;

  v_contato := _contato_de(v_loja, nullif(p_wa_id, ''), nullif(p_bsuid, ''), p_nome, nullif(p_usuario, ''));

  insert into conversa (loja_id, contato_id) values (v_loja, v_contato)
  on conflict (loja_id, contato_id) do update set loja_id = excluded.loja_id
  returning id into v_conversa;

  insert into mensagem (conversa_id, wa_message_id, direcao, origem, tipo, texto, enviada_em)
  values (v_conversa, p_wa_message_id, p_direcao, p_origem, coalesce(p_tipo, 'text'), p_texto, p_enviada_em)
  on conflict (wa_message_id) do nothing
  returning id into v_msg;

  if v_msg is null then return null; end if;   -- repetida: nada muda

  if p_direcao = 'entrada' then
    update conversa set ultima_msg_em = greatest(coalesce(ultima_msg_em, p_enviada_em), p_enviada_em),
           ultima_msg_cliente_em = greatest(coalesce(ultima_msg_cliente_em, p_enviada_em), p_enviada_em),
           nao_lidas = nao_lidas + 1,
           status = case when status in ('aguardando_cliente','encerrada','venda_feita') then 'aguardando_loja'
                         when status = 'nova' then 'nova' else status end
    where id = v_conversa;
    if upper(trim(coalesce(p_texto, ''))) in ('SAIR', 'PARAR', 'STOP') then
      update contato set opt_out = true, opt_out_em = p_enviada_em where id = v_contato and not opt_out;
    end if;
  else
    update conversa set ultima_msg_em = greatest(coalesce(ultima_msg_em, p_enviada_em), p_enviada_em),
           nao_lidas = 0,
           status = case when status in ('nova','aguardando_loja') then 'aguardando_cliente' else status end
    where id = v_conversa;
  end if;
  return v_msg;
end $$;

-- Aviso da Meta de que a cliente trocou de número ou de BSUID. Não é mensagem dela: não abre a janela
-- de 24 h nem conta como não lida. Devolve false se a cliente não era conhecida.
create or replace function lojas.trocar_identidade(
  p_phone_number_id text, p_wa_antigo text, p_bsuid_antigo text, p_wa_novo text, p_bsuid_novo text)
returns boolean language plpgsql security definer set search_path = lojas as $$
declare v_loja smallint; v_id bigint;
begin
  select loja_id into v_loja from whatsapp_numero where phone_number_id = p_phone_number_id;
  if v_loja is null then
    raise exception 'número % não cadastrado em whatsapp_numero', p_phone_number_id;
  end if;
  select contato_id into v_id from contato_bsuid where loja_id = v_loja and bsuid = p_bsuid_antigo;
  if v_id is null then select id into v_id from contato where wa_id = p_wa_antigo; end if;
  if v_id is null then return false; end if;

  if nullif(p_wa_novo, '') is not null then
    perform _dar_telefone(v_id, p_wa_novo);
  elsif nullif(p_bsuid_novo, '') is not null and p_bsuid_novo is distinct from p_bsuid_antigo then
    update contato set wa_id = null where id = v_id;      -- número novo escondido: o antigo não é mais dela
  end if;
  if nullif(p_bsuid_novo, '') is not null then
    delete from contato_bsuid where loja_id = v_loja and contato_id = v_id and bsuid <> p_bsuid_novo;
    insert into contato_bsuid (loja_id, bsuid, contato_id) values (v_loja, p_bsuid_novo, v_id)
    on conflict (loja_id, bsuid) do nothing;
  end if;
  return true;
end $$;

revoke execute on function lojas._unir_contatos(bigint, bigint), lojas._dar_telefone(bigint, text),
  lojas._contato_de(smallint, text, text, text, text),
  lojas.registrar_mensagem(text, text, text, text, text, text, text, text, timestamptz, text, text),
  lojas.trocar_identidade(text, text, text, text, text) from public, anon, authenticated;
grant execute on function
  lojas.registrar_mensagem(text, text, text, text, text, text, text, text, timestamptz, text, text),
  lojas.trocar_identidade(text, text, text, text, text) to service_role;
notify pgrst, 'reload schema';
