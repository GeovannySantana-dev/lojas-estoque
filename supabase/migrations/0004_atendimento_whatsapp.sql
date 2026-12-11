-- 0004 · Atendimento por WhatsApp assistido (11/12/2026)
-- Conversas chegam pela Cloud API da Meta (coexistência): mensagens das clientes
-- e cópias do que a vendedora manda pelo app. A IA só sugere; nada sai sozinho.
-- Regras: não unir cliente por telefone (vínculo com o CRM só com confirmação),
-- telefone não é consentimento de marketing, opt-out ("SAIR") é respeitado.

set search_path = lojas, public;

-- Número de WhatsApp de cada loja (phone_number_id da Meta).
create table lojas.whatsapp_numero (
  phone_number_id text primary key,
  loja_id   smallint not null references lojas.loja(id),
  exibicao  text                                   -- ex.: +55 67 9xxxx-xxxx
);

-- Informações que a IA pode citar.
create table lojas.loja_info (
  loja_id        smallint primary key references lojas.loja(id),
  endereco       text,
  horario        text,
  politica_troca text,
  formas_pagamento text,
  entrega        text
);

-- Pessoa do outro lado (um telefone). Global: a mesma cliente pode falar com as duas lojas.
create table lojas.contato (
  id              bigserial primary key,
  wa_id           text not null unique,             -- telefone no formato da Meta (só dígitos)
  nome_perfil     text,                             -- nome do perfil do WhatsApp
  cliente_crm     text,                             -- id da cliente no CRM, só após confirmação
  vinculo_por     uuid references auth.users(id),
  vinculo_em      timestamptz,
  opt_out         boolean not null default false,   -- pediu para não receber mensagens da loja
  opt_out_em      timestamptz,
  check ((cliente_crm is null) = (vinculo_em is null))
);

create table lojas.conversa (
  id                    bigserial primary key,
  loja_id               smallint not null references lojas.loja(id),
  contato_id            bigint not null references lojas.contato(id),
  status                text not null default 'nova'
                        check (status in ('nova','aguardando_loja','aguardando_cliente','venda_feita','encerrada')),
  ultima_msg_em         timestamptz,
  ultima_msg_cliente_em timestamptz,                -- abre a janela de 24 h da API
  nao_lidas             int not null default 0,
  unique (loja_id, contato_id)
);

create table lojas.mensagem (
  id             bigserial primary key,
  conversa_id    bigint not null references lojas.conversa(id) on delete cascade,
  wa_message_id  text not null unique,              -- a mesma mensagem nunca entra duas vezes
  direcao        text not null check (direcao in ('entrada','saida')),
  origem         text not null check (origem in ('cliente','app','api')),
  tipo           text not null default 'text',
  texto          text,
  enviada_em     timestamptz not null,
  enviada_por    uuid references auth.users(id),    -- quando enviada pelo painel
  recebida_em    timestamptz not null default now()
);
create index on lojas.mensagem (conversa_id, enviada_em);

create table lojas.sugestao (
  id           bigserial primary key,
  conversa_id  bigint not null references lojas.conversa(id) on delete cascade,
  pedida_por   uuid references auth.users(id),
  criada_em    timestamptz not null default now(),
  modelo       text not null,
  demo         boolean not null default false,      -- sem IA (modo demonstração)
  textos       jsonb not null,                      -- [{texto, motivo}]
  consultas    jsonb not null default '[]',         -- ferramentas usadas (auditoria)
  usada_indice int,                                 -- qual a vendedora usou
  uso          jsonb                                -- tokens, para acompanhar o custo
);

-- Grava uma mensagem vinda do webhook. Só o serviço chama. Devolve o id da mensagem
-- (ou null se ela já existia). Mensagem "SAIR" da cliente registra o opt-out.
create or replace function lojas.registrar_mensagem(
  p_phone_number_id text, p_wa_id text, p_nome text, p_wa_message_id text,
  p_direcao text, p_origem text, p_tipo text, p_texto text, p_enviada_em timestamptz)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare
  v_loja smallint; v_contato bigint; v_conversa bigint; v_msg bigint;
begin
  select loja_id into v_loja from whatsapp_numero where phone_number_id = p_phone_number_id;
  if v_loja is null then
    raise exception 'número % não cadastrado em whatsapp_numero', p_phone_number_id;
  end if;

  insert into contato (wa_id, nome_perfil) values (p_wa_id, p_nome)
  on conflict (wa_id) do update set nome_perfil = coalesce(excluded.nome_perfil, contato.nome_perfil)
  returning id into v_contato;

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
revoke execute on function lojas.registrar_mensagem from public, anon, authenticated;
grant execute on function lojas.registrar_mensagem to service_role;

-- ---------- Permissões ----------
alter table lojas.whatsapp_numero enable row level security;
alter table lojas.loja_info       enable row level security;
alter table lojas.contato         enable row level security;
alter table lojas.conversa        enable row level security;
alter table lojas.mensagem        enable row level security;
alter table lojas.sugestao        enable row level security;

-- Gestor vê todas as lojas; gerente e vendedora, só a própria.
create or replace function lojas.ve_loja(p_loja smallint) returns boolean
language sql stable set search_path = lojas as $$
  select papel_atual() = 'gestor' or (papel_atual() in ('gerente','vendedora') and p_loja = loja_atual())
$$;
revoke execute on function lojas.ve_loja(smallint) from public, anon;
grant execute on function lojas.ve_loja(smallint) to authenticated, service_role;

create policy leitura on lojas.loja_info       for select using (papel_atual() is not null);
create policy leitura on lojas.whatsapp_numero for select using (ve_loja(loja_id));
create policy leitura on lojas.conversa        for select using (ve_loja(loja_id));
create policy leitura on lojas.mensagem        for select using (
  exists (select 1 from lojas.conversa c where c.id = conversa_id and ve_loja(c.loja_id)));
create policy leitura on lojas.sugestao        for select using (
  exists (select 1 from lojas.conversa c where c.id = conversa_id and ve_loja(c.loja_id)));
create policy leitura on lojas.contato         for select using (
  exists (select 1 from lojas.conversa c where c.contato_id = contato.id and ve_loja(c.loja_id)));

-- O que a equipe pode mudar pela tela: status/lidas da conversa e qual sugestão usou.
create policy equipe on lojas.conversa for update using (ve_loja(loja_id)) with check (ve_loja(loja_id));
create policy equipe on lojas.sugestao for update using (
  exists (select 1 from lojas.conversa c where c.id = conversa_id and ve_loja(c.loja_id)));
-- Gerente e gestor editam as informações da loja que a IA cita.
create policy gestao on lojas.loja_info for update using (
  papel_atual() = 'gestor' or (papel_atual() = 'gerente' and loja_id = loja_atual()));

revoke all on lojas.whatsapp_numero, lojas.loja_info, lojas.contato, lojas.conversa,
              lojas.mensagem, lojas.sugestao from public, anon, authenticated;
grant select on lojas.whatsapp_numero, lojas.loja_info, lojas.contato, lojas.conversa,
                lojas.mensagem, lojas.sugestao to authenticated;
grant update (status, nao_lidas) on lojas.conversa to authenticated;
grant update (usada_indice) on lojas.sugestao to authenticated;
grant update (endereco, horario, politica_troca, formas_pagamento, entrega) on lojas.loja_info to authenticated;
grant all on lojas.whatsapp_numero, lojas.loja_info, lojas.contato, lojas.conversa,
             lojas.mensagem, lojas.sugestao to service_role;
grant usage, select on all sequences in schema lojas to service_role;
