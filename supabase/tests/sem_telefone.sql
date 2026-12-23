-- Teste da migração 0018 (cliente sem telefone). Dados FICTÍCIOS; termina com erro de propósito e desfaz tudo.
-- Roda como service_role, que é quem o webhook usa.
do $$
declare
  l1 smallint; l2 smallint; r text := ''; t timestamptz := now() - interval '2 hours'; a bigint; b bigint; ok boolean;
begin
  insert into lojas.loja (codigo_use, nome) values ('T1','Loja Teste 1') returning id into l1;
  insert into lojas.loja (codigo_use, nome) values ('T2','Loja Teste 2') returning id into l2;
  insert into lojas.whatsapp_numero values ('PNID-T1', l1, '+55 00 0000-0001'), ('PNID-T2', l2, '+55 00 0000-0002');
  set local role service_role;

  -- 1. Sem telefone, só BSUID; e repetida
  perform lojas.registrar_mensagem('PNID-T1',null,'Ana','w1','entrada','cliente','text','Oi',t,'BR.A1','ana.teste');
  select contato_id into a from lojas.contato_bsuid where bsuid = 'BR.A1';
  ok := a is not null and (select wa_id is null and usuario_wa = 'ana.teste' from lojas.contato where id = a)
    and lojas.registrar_mensagem('PNID-T1',null,'Ana','w1','entrada','cliente','text','Oi',t,'BR.A1','ana.teste') is null;
  r := r || ' 1_sem_telefone=' || ok;
  -- 2. Resposta pelo celular (eco) cai na mesma conversa
  perform lojas.registrar_mensagem('PNID-T1',null,null,'w2','saida','app','text','Oi Ana',t + interval '1 min','BR.A1',null);
  r := r || ' 2_eco=' || ((select count(*) from lojas.conversa where loja_id = l1) = 1);
  -- 3. Telefone aparece, sem registro anterior: mesma cliente ganha o telefone
  perform lojas.registrar_mensagem('PNID-T1','5500000000001','Ana','w3','entrada','cliente','text','Tem M?',t + interval '2 min','BR.A1',null);
  r := r || ' 3_telefone_aparece=' || ((select wa_id from lojas.contato where id = a) = '5500000000001'
    and (select count(*) from lojas.conversa where loja_id = l1) = 1);
  -- 4. Webhook antigo (sem os campos novos) segue valendo
  perform lojas.registrar_mensagem(p_phone_number_id => 'PNID-T1', p_wa_id => '5500000000002', p_nome => 'Bia', p_wa_message_id => 'w4',
    p_direcao => 'entrada', p_origem => 'cliente', p_tipo => 'text', p_texto => 'sair', p_enviada_em => t);
  select id into b from lojas.contato where wa_id = '5500000000002';
  r := r || ' 4_versao_antiga=' || (select opt_out from lojas.contato where id = b);
  -- 5. Bia volta sem telefone (registro novo) e depois o telefone aparece: une e mantém o opt-out
  perform lojas.registrar_mensagem('PNID-T1',null,'Bia','w5','entrada','cliente','text','Oi',t + interval '3 min','BR.B1','bia');
  perform lojas.registrar_mensagem('PNID-T1','5500000000002','Bia','w6','entrada','cliente','text','Oi de novo',t + interval '4 min','BR.B1','bia');
  r := r || ' 5_une=' || ((select contato_id from lojas.contato_bsuid where bsuid = 'BR.B1') = b
    and (select opt_out from lojas.contato where id = b)
    and (select count(*) from lojas.mensagem m join lojas.conversa c on c.id = m.conversa_id where c.contato_id = b) = 3
    and (select count(*) from lojas.contato where nome_perfil = 'Bia') = 1);
  -- 6. Mesma cliente na loja 2 com outro BSUID: um contato, duas conversas
  perform lojas.registrar_mensagem('PNID-T2','5500000000001','Ana','w7','entrada','cliente','text','Oi',t,'BR.A2',null);
  r := r || ' 6_duas_lojas=' || ((select contato_id from lojas.contato_bsuid where bsuid = 'BR.A2') = a
    and (select count(*) from lojas.conversa where contato_id = a) = 2);
  -- 7. BSUID de uma loja não vale na outra
  perform lojas.registrar_mensagem('PNID-T2',null,'Outra','w8','entrada','cliente','text','Oi',t,'BR.A1',null);
  r := r || ' 7_bsuid_por_loja=' || ((select contato_id from lojas.contato_bsuid where bsuid = 'BR.A1' and loja_id = l2) <> a);
  -- 8. Troca de número: contato segue o mesmo, sem mensagem nova nem janela aberta
  ok := lojas.trocar_identidade('PNID-T1','5500000000001','BR.A1','5500000000009','BR.A9');
  r := r || ' 8_troca=' || (ok and (select wa_id from lojas.contato where id = a) = '5500000000009'
    and (select contato_id from lojas.contato_bsuid where bsuid = 'BR.A9') = a
    and (select ultima_msg_cliente_em from lojas.conversa where contato_id = a and loja_id = l1) = t + interval '2 min');
  -- 9. Troca para o número que era da Bia: conversas não se misturam e a saída do número é mantida
  perform lojas.trocar_identidade('PNID-T1','5500000000009','BR.A9','5500000000002','BR.A10');
  r := r || ' 9_numero_de_outra=' || ((select wa_id is null from lojas.contato where id = b)
    and (select wa_id = '5500000000002' and opt_out from lojas.contato where id = a)
    and (select count(*) from lojas.mensagem m join lojas.conversa c on c.id = m.conversa_id where c.contato_id = b) = 3);
  -- 10. Troca com número escondido: telefone antigo sai
  perform lojas.trocar_identidade('PNID-T1',null,'BR.A10',null,'BR.A11');
  r := r || ' 10_troca_oculta=' || ((select wa_id is null from lojas.contato where id = a)
    and (select contato_id from lojas.contato_bsuid where bsuid = 'BR.A11') = a);
  -- 11. Desconhecida e sem identificação
  r := r || ' 11_desconhecida=' || (not lojas.trocar_identidade('PNID-T1','1','BR.X','2','BR.Y'));
  begin
    perform lojas.registrar_mensagem('PNID-T1',null,null,'w9','entrada','cliente','text','?',t);
    r := r || ' 12_sem_nada=ACEITO(FALHA)';
  exception when others then r := r || ' 12_sem_nada=recusado'; end;
  reset role;
  -- 13. Equipe não lê os códigos nem chama as funções
  set local role authenticated;
  begin perform 1 from lojas.contato_bsuid; r := r || ' 13_leitura=ACEITO(FALHA)';
  exception when insufficient_privilege then r := r || ' 13_leitura=NEGADO'; end;
  begin perform lojas.trocar_identidade('PNID-T1','1','2','3','4'); r := r || ' 14_troca=ACEITO(FALHA)';
  exception when insufficient_privilege then r := r || ' 14_troca=NEGADO'; end;
  reset role;
  raise exception 'RESULTADO (tudo revertido): %', r;
end $$;
