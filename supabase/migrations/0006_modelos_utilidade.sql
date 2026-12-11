-- 0006 · Mensagens modelo de utilidade (11/12/2026)
-- Fora da janela de 24 h a Meta só entrega mensagem modelo aprovada. Aqui ficam só modelos de
-- UTILIDADE (algo que a cliente pediu ou espera: peça separada, encomenda que chegou, troca pronta).
-- Marketing (promoção, novidade) fica de fora de propósito: custa ~10x mais e exige consentimento.
-- Cada modelo é criado e aprovado no Gerenciador do WhatsApp com o MESMO nome e texto; só depois
-- de aprovado um gestor marca "ativo" e ele aparece na tela.

set search_path = lojas, public;

create table lojas.modelo_mensagem (
  nome        text primary key,                    -- igual ao nome cadastrado na Meta
  categoria   text not null default 'utilidade' check (categoria = 'utilidade'),
  idioma      text not null default 'pt_BR',
  titulo      text not null,                       -- como aparece para a vendedora
  quando_usar text not null,
  corpo       text not null,                       -- com {{1}}, {{2}}… na ordem das variáveis
  variaveis   jsonb not null,                      -- [{rotulo, exemplo, preencher?: nome_cliente|loja}]
  ativo       boolean not null default false,      -- só depois de aprovado na Meta
  observacao  text
);

alter table lojas.mensagem add column modelo text references lojas.modelo_mensagem(nome);

insert into lojas.modelo_mensagem (nome, titulo, quando_usar, corpo, variaveis, observacao) values
('pedido_separado', 'Peça separada',
 'A cliente pediu para separar uma peça e a reserva está pronta.',
 'Olá, {{1}}! A peça {{2}} está separada para você na {{3}} até {{4}}. Qualquer dúvida, é só responder esta mensagem.',
 '[{"rotulo":"Nome da cliente","exemplo":"Mariana","preencher":"nome_cliente"},
   {"rotulo":"Peça","exemplo":"vestido midi linho M"},
   {"rotulo":"Loja","exemplo":"Loja Centro","preencher":"loja"},
   {"rotulo":"Separada até","exemplo":"sábado, 14/12"}]', null),
('encomenda_chegou', 'Encomenda chegou',
 'A cliente encomendou uma peça (tamanho ou cor que faltava) e ela chegou.',
 'Olá, {{1}}! A peça que você encomendou, {{2}}, chegou na {{3}} e fica reservada até {{4}}. Responda esta mensagem se quiser combinar a retirada.',
 '[{"rotulo":"Nome da cliente","exemplo":"Mariana","preencher":"nome_cliente"},
   {"rotulo":"Peça","exemplo":"blazer off-white G"},
   {"rotulo":"Loja","exemplo":"Loja Centro","preencher":"loja"},
   {"rotulo":"Reservada até","exemplo":"sexta, 20/12"}]',
 'Só para encomenda que a cliente pediu. Aviso de "voltou ao estoque" sem pedido é marketing.'),
('troca_disponivel', 'Troca pronta',
 'A troca que a cliente pediu já pode ser retirada.',
 'Olá, {{1}}! A troca da peça {{2}} já pode ser retirada na {{3}}. Traga o cupom da compra ou mostre esta mensagem no caixa.',
 '[{"rotulo":"Nome da cliente","exemplo":"Mariana","preencher":"nome_cliente"},
   {"rotulo":"Peça","exemplo":"calça pantalona preta 40"},
   {"rotulo":"Loja","exemplo":"Loja Shopping","preencher":"loja"}]', null),
('retorno_atendimento', 'Retomar atendimento',
 'A cliente perguntou algo, a loja não respondeu em 24 h e agora tem a resposta.',
 'Olá, {{1}}! Aqui é da {{2}}, sobre a sua pergunta: {{3}}. Responda esta mensagem para continuarmos o atendimento.',
 '[{"rotulo":"Nome da cliente","exemplo":"Mariana","preencher":"nome_cliente"},
   {"rotulo":"Loja","exemplo":"Loja Centro","preencher":"loja"},
   {"rotulo":"Assunto","exemplo":"o vestido midi no tamanho M"}]',
 'Pode ser reclassificado como marketing pela Meta. Nunca colocar preço, desconto ou novidade no assunto.');

-- Grava o envio (troca a versão da 0005: agora diz qual modelo foi usado).
drop function lojas.registrar_envio(bigint, text, text, uuid);
create function lojas.registrar_envio(
  p_conversa_id bigint, p_wa_message_id text, p_texto text, p_por uuid, p_modelo text default null)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare v_msg bigint;
begin
  insert into mensagem (conversa_id, wa_message_id, direcao, origem, tipo, texto, enviada_em, enviada_por,
                        status_envio, status_em, modelo)
  values (p_conversa_id, p_wa_message_id, 'saida', 'api', case when p_modelo is null then 'text' else 'template' end,
          p_texto, now(), p_por, 'enviada', now(), p_modelo)
  on conflict (wa_message_id) do nothing
  returning id into v_msg;
  if v_msg is null then return null; end if;
  update conversa set ultima_msg_em = greatest(coalesce(ultima_msg_em, now()), now()), nao_lidas = 0,
         status = case when status in ('nova','aguardando_loja') then 'aguardando_cliente' else status end
  where id = p_conversa_id;
  return v_msg;
end $$;
revoke execute on function lojas.registrar_envio(bigint, text, text, uuid, text) from public, anon, authenticated;
grant execute on function lojas.registrar_envio(bigint, text, text, uuid, text) to service_role;

-- Permissões: a equipe lê; só gestor liga/desliga (depois de aprovado na Meta).
alter table lojas.modelo_mensagem enable row level security;
create policy leitura on lojas.modelo_mensagem for select using (papel_atual() is not null);
create policy gestao  on lojas.modelo_mensagem for update using (papel_atual() = 'gestor') with check (papel_atual() = 'gestor');
revoke all on lojas.modelo_mensagem from public, anon, authenticated;
grant select on lojas.modelo_mensagem to authenticated;
grant update (ativo) on lojas.modelo_mensagem to authenticated;
grant all on lojas.modelo_mensagem to service_role;
