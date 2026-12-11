-- Lojas físicas · estoque central e margem (Supabase)
-- Versão 1, 11/12/2026.
-- Princípio: o PDV continua sendo onde a loja dá entrada e vende. Este banco
-- recebe cópias do PDV (cadastro, entradas, vendas, saldos) e acrescenta o que
-- o PDV não tem: custo de chegada das compras de SP, marca/fornecedor
-- padronizados, margem, giro e a API para o CRM e o WhatsApp.
-- Ninguém digita estoque aqui: quantidade vem sempre do PDV.

create schema if not exists lojas;
set search_path = lojas, public;

-- ---------- Cadastros ----------
create table loja (
  id          smallserial primary key,
  codigo_use  text not null unique,          -- código da loja/empresa no PDV
  nome        text not null,
  ativa       boolean not null default true
);

create table marca (
  id    serial primary key,
  nome  text not null unique
);

create table fornecedor (
  id     serial primary key,
  nome   text not null,
  cnpj   text unique,                         -- só dígitos
  uf     char(2)
);

create table produto (
  id             serial primary key,
  referencia_use text not null unique,        -- referência/modelo no PDV
  descricao      text not null,
  marca_id       int references marca(id),
  fornecedor_id  int references fornecedor(id),
  colecao        text,
  categoria      text,
  criado_em      timestamptz not null default now()
);

create table sku (                             -- uma linha por tamanho × cor
  id             serial primary key,
  produto_id     int not null references produto(id),
  codigo_barras  text not null unique,         -- chave de ligação com o PDV
  tamanho        text,
  cor            text,
  preco_venda    numeric(12,2)                 -- preço vigente no PDV
);

-- ---------- Importações (auditoria e "nunca importar duas vezes") ----------
create table importacao (
  id            bigserial primary key,
  tipo          text not null check (tipo in ('cadastro','entradas','vendas','saldos')),
  origem        text not null check (origem in ('api_use','hub','arquivo')),
  arquivo_hash  text unique,                   -- sha256 do arquivo; repetido = recusado
  periodo_de    date,
  periodo_ate   date,
  linhas_lidas  int not null default 0,
  linhas_novas  int not null default 0,
  status        text not null default 'processando'
                check (status in ('processando','ok','erro','divergente')),
  detalhe       jsonb not null default '{}',
  criado_em     timestamptz not null default now()
);

-- ---------- Compras (entradas feitas no PDV + custos que só nós guardamos) ----------
create table compra (
  id               bigserial primary key,
  loja_id          smallint not null references loja(id),
  fornecedor_id    int references fornecedor(id),
  documento_use    text not null,              -- nº da entrada/NF no PDV
  data_entrada     date not null,
  valor_produtos   numeric(12,2) not null,
  frete            numeric(12,2) not null default 0,  -- informado pelos gestores
  impostos_entrada numeric(12,2) not null default 0,  -- ICMS antecipação/DIFAL
  outras_despesas  numeric(12,2) not null default 0,
  custos_conferidos boolean not null default false,   -- gestores confirmaram frete/impostos
  importacao_id    bigint references importacao(id),
  unique (loja_id, documento_use)
);

create table compra_item (
  id              bigserial primary key,
  compra_id       bigint not null references compra(id) on delete cascade,
  sku_id          int not null references sku(id),
  quantidade      int not null check (quantidade > 0),
  custo_unit_nota numeric(12,4) not null,
  unique (compra_id, sku_id)
);

-- Rateio proporcional ao valor: custo de chegada por unidade.
create view compra_item_custo with (security_invoker = true) as
select ci.*,
       ci.custo_unit_nota * (1 + (c.frete + c.impostos_entrada + c.outras_despesas)
                                 / nullif(c.valor_produtos, 0)) as custo_chegada_unit
from compra_item ci join compra c on c.id = ci.compra_id;

-- ---------- Vendas (cupons do PDV) ----------
create table venda (
  id              bigserial primary key,
  loja_id         smallint not null references loja(id),
  cupom_use       text not null,                -- nº do cupom/NFC-e
  vendido_em      timestamptz not null,
  total           numeric(12,2) not null,
  vendedora_use   text,
  forma_pagamento text,
  cancelada       boolean not null default false,
  importacao_id   bigint references importacao(id),
  unique (loja_id, cupom_use)                   -- mesma venda nunca entra duas vezes
);

create table venda_item (
  id                 bigserial primary key,
  venda_id           bigint not null references venda(id) on delete cascade,
  sku_id             int not null references sku(id),
  quantidade         int not null,              -- negativo = devolução/troca
  preco_unit         numeric(12,2) not null,
  desconto           numeric(12,2) not null default 0
);

-- Custo congelado no dia da venda: tabela própria para só a gestão enxergar.
create table venda_item_custo (
  venda_item_id      bigint primary key references venda_item(id) on delete cascade,
  custo_chegada_unit numeric(12,4) not null
);

-- Identificação da cliente fica separada e só o serviço de integração lê.
-- Vínculo com o CRM apenas por CPF exato; nunca por nome ou telefone.
create table venda_cliente (
  venda_id  bigint primary key references venda(id) on delete cascade,
  cpf       text,                               -- só dígitos, quando a cliente informou
  enviado_crm_em timestamptz
);

-- ---------- Saldos (foto diária do estoque do PDV, para conferência) ----------
create table saldo_use (
  data        date not null,
  loja_id     smallint not null references loja(id),
  sku_id      int not null references sku(id),
  quantidade  int not null,
  primary key (data, loja_id, sku_id)
);

-- ---------- Parâmetros (validar com o contador) ----------
create table parametro (
  chave  text primary key,
  valor  numeric(8,4) not null,
  nota   text
);
insert into parametro values
  ('imposto_venda_pct', 6.0,  'Simples: confirmar com o contador'),
  ('taxa_cartao_pct',   3.0,  'média das maquininhas'),
  ('comissao_pct',      0.0,  'se houver comissão de vendedora');

-- ---------- Perfis e permissões ----------
create table perfil (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  papel    text not null check (papel in ('gestor','gerente','vendedora','integracao')),
  -- gestor: sócios/donos, únicos que veem custo e margem.
  -- gerente e vendedora: só a própria loja, sem custo.
  loja_id  smallint references loja(id),
  check (papel in ('gestor','integracao') or loja_id is not null)
);

create function papel_atual() returns text language sql stable security definer
set search_path = lojas as $$ select papel from perfil where user_id = auth.uid() $$;

create function loja_atual() returns smallint language sql stable security definer
set search_path = lojas as $$ select loja_id from perfil where user_id = auth.uid() $$;

alter table loja          enable row level security;
alter table marca         enable row level security;
alter table fornecedor    enable row level security;
alter table produto       enable row level security;
alter table sku           enable row level security;
alter table importacao    enable row level security;
alter table compra        enable row level security;
alter table compra_item   enable row level security;
alter table venda         enable row level security;
alter table venda_item    enable row level security;
alter table venda_item_custo enable row level security;
alter table venda_cliente enable row level security;
alter table saldo_use     enable row level security;
alter table parametro     enable row level security;
alter table perfil        enable row level security;

-- Catálogo e saldo: todos os perfis logados leem.
create policy leitura on loja       for select using (papel_atual() is not null);
create policy leitura on marca      for select using (papel_atual() is not null);
create policy leitura on produto    for select using (papel_atual() is not null);
create policy leitura on sku        for select using (papel_atual() is not null);
create policy leitura on saldo_use  for select using (papel_atual() is not null);

-- Custo, compras, fornecedores, parâmetros, importações: só gestores.
create policy gestao on fornecedor  for select using (papel_atual() = 'gestor');
create policy gestao on compra      for select using (papel_atual() = 'gestor');
create policy gestao on compra_item for select using (papel_atual() = 'gestor');
create policy gestao on parametro   for select using (papel_atual() = 'gestor');
create policy gestao on importacao  for select using (papel_atual() = 'gestor');
-- Gestores só complementam frete/impostos de uma compra; o resto vem do PDV.
create policy custos on compra for update
  using (papel_atual() = 'gestor') with check (papel_atual() = 'gestor');
revoke update on compra from authenticated;
grant update (frete, impostos_entrada, outras_despesas, custos_conferidos) on compra to authenticated;

-- Vendas: gestores veem tudo; gerente e vendedora veem só a própria loja, sem custo.
create policy gestao on venda      for select using (papel_atual() = 'gestor');
create policy loja   on venda      for select using (papel_atual() in ('gerente','vendedora') and loja_id = loja_atual());
create policy gestao on venda_item for select using (papel_atual() = 'gestor');
create policy gestao on venda_item_custo for select using (papel_atual() = 'gestor');
create policy loja on venda_item for select using (
  papel_atual() in ('gerente','vendedora')
  and exists (select 1 from venda v where v.id = venda_id and v.loja_id = loja_atual()));
-- venda_cliente e perfil: sem política = só o service_role (importador/integração) acessa.
-- Escrita de cadastro, compras, vendas e saldos: só o importador (service_role).

-- ---------- Visões de margem (só gestores, por herdarem as políticas) ----------
create view margem_sku with (security_invoker = true) as
with custo as (
  select sku_id,
         sum(quantidade * custo_chegada_unit) / nullif(sum(quantidade), 0) as custo_medio
  from compra_item_custo group by sku_id)
select s.id as sku_id, p.descricao, m.nome as marca, f.nome as fornecedor,
       s.tamanho, s.cor, s.preco_venda, c.custo_medio,
       s.preco_venda / nullif(c.custo_medio, 0)                    as markup,
       (s.preco_venda - c.custo_medio) / nullif(s.preco_venda, 0)  as margem_bruta
from sku s join produto p on p.id = s.produto_id
left join marca m on m.id = p.marca_id
left join fornecedor f on f.id = p.fornecedor_id
left join custo c on c.sku_id = s.id;

create view lucro_realizado_dia with (security_invoker = true) as
select date_trunc('day', v.vendido_em)::date as dia, v.loja_id,
       sum(vi.quantidade * vi.preco_unit - vi.desconto)                        as receita,
       sum(vi.quantidade * vc.custo_chegada_unit)                              as custo,
       sum(vi.quantidade * vi.preco_unit - vi.desconto
           - vi.quantidade * coalesce(vc.custo_chegada_unit, 0))               as lucro_bruto,
       count(*) filter (where vc.venda_item_id is null)                        as itens_sem_custo
from venda v join venda_item vi on vi.venda_id = v.id
left join venda_item_custo vc on vc.venda_item_id = vi.id
where not v.cancelada
group by 1, 2;

-- ---------- Acesso pela API (o projeto não libera tabelas novas sozinho) ----------
revoke all on schema lojas from public, anon;
grant usage on schema lojas to authenticated, service_role;
grant select on all tables in schema lojas to authenticated;      -- filtrado pelas políticas acima
revoke all on venda_cliente, perfil from authenticated;           -- só o serviço de integração
revoke insert, update, delete, truncate, references, trigger on all tables in schema lojas from authenticated, anon;
grant update (frete, impostos_entrada, outras_despesas, custos_conferidos) on compra to authenticated;
grant all on all tables in schema lojas to service_role;
grant usage, select on all sequences in schema lojas to service_role;
revoke execute on function papel_atual(), loja_atual() from public, anon;
grant execute on function papel_atual(), loja_atual() to authenticated, service_role;
