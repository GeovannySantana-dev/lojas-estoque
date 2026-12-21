-- Nome da loja como a cliente conhece (assinatura das mensagens sugeridas na aba Clientes), 21/12/2026.
-- O nome que vem da USE ("... - LOJA 02") continua em loja.nome; o importador não mexe nesta coluna.
set search_path = lojas;

alter table loja add column if not exists nome_cliente text;

update loja set nome_cliente = 'Vitrine'         where codigo_use = '1' and nome_cliente is null;
update loja set nome_cliente = 'Vitrine Concept' where codigo_use in ('2', '5') and nome_cliente is null;
