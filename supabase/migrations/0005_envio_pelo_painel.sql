-- 0005 · Envio pelo painel (11/12/2026)
-- A vendedora manda a resposta pelo painel, pela Cloud API oficial da Meta.
-- O envio passa pela função "enviar" (servidor), que confere loja, opt-out e janela de 24 h.
-- A Meta devolve a situação de cada mensagem (enviada, entregue, lida, falhou) pelo webhook.

set search_path = lojas, public;

alter table lojas.mensagem
  add column status_envio text check (status_envio in ('enviada','entregue','lida','falhou')),
  add column erro_envio   text,
  add column status_em    timestamptz;

-- Grava uma mensagem que acabou de sair pelo painel. Só o serviço chama.
create or replace function lojas.registrar_envio(
  p_conversa_id bigint, p_wa_message_id text, p_texto text, p_por uuid)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare v_msg bigint;
begin
  insert into mensagem (conversa_id, wa_message_id, direcao, origem, tipo, texto, enviada_em, enviada_por,
                        status_envio, status_em)
  values (p_conversa_id, p_wa_message_id, 'saida', 'api', 'text', p_texto, now(), p_por, 'enviada', now())
  on conflict (wa_message_id) do nothing
  returning id into v_msg;
  if v_msg is null then return null; end if;
  update conversa set ultima_msg_em = greatest(coalesce(ultima_msg_em, now()), now()), nao_lidas = 0,
         status = case when status in ('nova','aguardando_loja') then 'aguardando_cliente' else status end
  where id = p_conversa_id;
  return v_msg;
end $$;

-- Atualiza a situação vinda da Meta. Nunca volta atrás (lida não vira entregue),
-- mas "falhou" sempre vale. Devolve true se mudou algo.
create or replace function lojas.atualizar_status_envio(
  p_wa_message_id text, p_status text, p_erro text, p_em timestamptz)
returns boolean language plpgsql security definer set search_path = lojas as $$
declare
  ordem constant text[] := array['enviada','entregue','lida'];
  n int;
begin
  update mensagem set status_envio = p_status, erro_envio = p_erro, status_em = p_em
  where wa_message_id = p_wa_message_id and direcao = 'saida'
    and (p_status = 'falhou'
         or status_envio is null
         or (status_envio <> 'falhou'
             and array_position(ordem, p_status) > coalesce(array_position(ordem, status_envio), 0)));
  get diagnostics n = row_count;
  return n > 0;
end $$;

revoke execute on function lojas.registrar_envio(bigint, text, text, uuid) from public, anon, authenticated;
revoke execute on function lojas.atualizar_status_envio(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function lojas.registrar_envio(bigint, text, text, uuid) to service_role;
grant execute on function lojas.atualizar_status_envio(text, text, text, timestamptz) to service_role;
