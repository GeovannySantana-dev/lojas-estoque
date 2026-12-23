-- A 0012 criou entrada_linha sem liberar para o importador (service_role): a rodada de 22/12/2026 leu as
-- notas de entrada e não conseguiu gravar ("permission denied for table entrada_linha").
grant select, insert, update, delete on lojas.entrada_linha to service_role;
