-- Galeria de fotos e vídeos das peças, para a vendedora mandar à cliente (21/12/2026).
-- As fotos valem para o MODELO (referência) e a COR: todos os tamanhos usam as mesmas.
-- Arquivos no Storage (pasta privada "pecas"); a tabela peca_midia diz de qual peça é cada arquivo.
-- Toda a equipe vê; gestor e gerente cadastram e apagam. Enviar à cliente passa pela função "enviar".
set search_path = lojas, public;

-- ---------- Armazenamento ----------
-- 16 MB é o limite de vídeo da API do WhatsApp (foto: 5 MB, só JPEG/PNG; o painel converte e reduz antes de subir).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pecas', 'pecas', false, 16777216, array['image/jpeg', 'image/png', 'video/mp4'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

create or replace function lojas.cuida_galeria() returns boolean
language sql stable security definer set search_path = lojas as $$
  select papel_atual() in ('gestor', 'gerente')
$$;
revoke execute on function lojas.cuida_galeria() from public, anon;
grant execute on function lojas.cuida_galeria() to authenticated, service_role;

drop policy if exists pecas_ver on storage.objects;
drop policy if exists pecas_subir on storage.objects;
drop policy if exists pecas_apagar on storage.objects;
create policy pecas_ver on storage.objects for select to authenticated
  using (bucket_id = 'pecas' and lojas.papel_atual() in ('gestor', 'gerente', 'vendedora'));
create policy pecas_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'pecas' and lojas.cuida_galeria());
create policy pecas_apagar on storage.objects for delete to authenticated
  using (bucket_id = 'pecas' and lojas.cuida_galeria());

-- ---------- Fotos e vídeos ----------
create table if not exists peca_midia (
  id            bigserial primary key,
  produto_id    int not null references produto(id),
  cor           text,                         -- como está na USE; vazio = vale para todas as cores do modelo
  tipo          text not null check (tipo in ('foto', 'video')),
  caminho       text not null unique,         -- caminho no Storage (pasta "pecas")
  mime          text not null,
  bytes         int,
  ordem         smallint not null default 0,
  nome_original text,
  enviado_por   uuid default auth.uid(),
  criado_em     timestamptz not null default now()
);
create index if not exists peca_midia_produto_idx on peca_midia (produto_id, cor);
alter table peca_midia enable row level security;
drop policy if exists leitura on peca_midia;
drop policy if exists cadastro on peca_midia;
drop policy if exists apagar on peca_midia;
drop policy if exists ordenar on peca_midia;
create policy leitura  on peca_midia for select using ((select papel_atual()) in ('gestor', 'gerente', 'vendedora'));
create policy cadastro on peca_midia for insert with check ((select cuida_galeria()));
create policy ordenar  on peca_midia for update using ((select cuida_galeria())) with check ((select cuida_galeria()));
create policy apagar   on peca_midia for delete using ((select cuida_galeria()));
revoke all on peca_midia from public, anon, authenticated;
grant select, insert, delete on peca_midia to authenticated;
grant update (ordem, cor) on peca_midia to authenticated;
grant usage on sequence peca_midia_id_seq to authenticated;
grant all on peca_midia to service_role;
grant usage, select on sequence peca_midia_id_seq to service_role;

-- Código de etiqueta que a busca não achou sozinha: gestor ou gerente liga uma vez à peça e cor.
create table if not exists peca_codigo (
  codigo      text primary key,
  produto_id  int not null references produto(id),
  cor         text,
  criado_por  uuid default auth.uid(),
  criado_em   timestamptz not null default now()
);
alter table peca_codigo enable row level security;
drop policy if exists leitura on peca_codigo;
drop policy if exists cadastro on peca_codigo;
drop policy if exists apagar on peca_codigo;
create policy leitura  on peca_codigo for select using ((select papel_atual()) in ('gestor', 'gerente', 'vendedora'));
create policy cadastro on peca_codigo for insert with check ((select cuida_galeria()));
create policy apagar   on peca_codigo for delete using ((select cuida_galeria()));
revoke all on peca_codigo from public, anon, authenticated;
grant select, insert, delete on peca_codigo to authenticated;
grant all on peca_codigo to service_role;

-- Mensagem enviada com foto/vídeo da galeria.
alter table mensagem add column if not exists midia_id bigint references peca_midia(id) on delete set null;

-- ---------- Busca (campo único: bipe da etiqueta, referência, nome, marca ou cor) ----------
-- Devolve uma linha por modelo e cor, com os tamanhos, o saldo na loja de quem busca e o das outras lojas
-- (gestor: "saldo" é a soma de todas). Roda com as permissões de quem chama (RLS).
-- Referência e código da USE são números parecidos: os dois entram, o que bate exato vem primeiro.
create or replace function buscar_peca(p_texto text)
returns table (produto_id int, referencia text, descricao text, marca text, cor text,
               exato boolean, fotos int, videos int, tamanhos jsonb)
language plpgsql stable security invoker set search_path = lojas as $$
declare
  t text := btrim(coalesce(p_texto, ''));
  dig text := ltrim(regexp_replace(t, '\D', '', 'g'), '0');
  minha_loja smallint := case when papel_atual() = 'gestor' then null else loja_atual() end;
begin
  if length(t) < 2 then return; end if;
  return query
  with alvo as (
    -- 1) código de barras / código da USE (com ou sem zeros à esquerda; EAN-12/13: também sem o dígito verificador)
    select s.produto_id as pid, s.cor as pcor, true as e
    from sku s
    where t ~ '^\d+$' and (s.codigo_use = dig or s.codigo_barras = t
           or (length(t) in (12, 13) and s.codigo_use = left(dig, length(dig) - 1)))
    union
    select c.produto_id, c.cor, true from peca_codigo c where c.codigo in (t, dig)
    union
    -- 2) referência, nome, marca ou cor
    select p.id, s.cor, p.referencia_use = t
    from produto p join sku s on s.produto_id = p.id left join marca m on m.id = p.marca_id
    where (p.referencia_use ilike t || '%'
           or (select bool_and(p.descricao || ' ' || coalesce(m.nome, '') || ' ' || coalesce(s.cor, '') ilike '%' || w || '%')
               from unnest(regexp_split_to_array(t, '\s+')) w))
  ),
  grupos as (
    select a.pid, a.pcor, bool_or(a.e) as e from alvo a group by a.pid, a.pcor
    order by bool_or(a.e) desc, a.pid desc limit 40
  )
  select p.id, p.referencia_use, p.descricao, m.nome, g.pcor, g.e,
         (select count(*)::int from peca_midia pm where pm.produto_id = p.id and pm.tipo = 'foto'
            and (pm.cor is null or pm.cor is not distinct from g.pcor)),
         (select count(*)::int from peca_midia pm where pm.produto_id = p.id and pm.tipo = 'video'
            and (pm.cor is null or pm.cor is not distinct from g.pcor)),
         (select coalesce(jsonb_agg(jsonb_build_object('tamanho', x.tamanho, 'saldo', x.saldo, 'outras', x.outras) order by x.ord), '[]')
            from (select s.tamanho, min(s.id) as ord,
                         coalesce(sum(e.quantidade) filter (where minha_loja is null or e.loja_id = minha_loja), 0)::int as saldo,
                         coalesce(sum(e.quantidade) filter (where minha_loja is not null and e.loja_id <> minha_loja), 0)::int as outras
                  from sku s left join estoque_atual e on e.sku_id = s.id
                  where s.produto_id = p.id and s.cor is not distinct from g.pcor
                  group by s.tamanho) x)
  from grupos g join produto p on p.id = g.pid left join marca m on m.id = p.marca_id
  order by g.e desc, p.id desc;
end $$;
revoke execute on function buscar_peca(text) from public, anon;
grant execute on function buscar_peca(text) to authenticated, service_role;

-- Fotos e vídeos de um modelo e cor (as da cor e as que valem para todas as cores).
create or replace view peca_midia_lista with (security_invoker = true) as
select pm.id, pm.produto_id, pm.cor, pm.tipo, pm.caminho, pm.mime, pm.bytes, pm.ordem, pm.nome_original, pm.criado_em,
       p.referencia_use as referencia, p.descricao
from peca_midia pm join produto p on p.id = pm.produto_id;
revoke all on peca_midia_lista from public, anon;
grant select on peca_midia_lista to authenticated, service_role;

-- Envio de foto/vídeo: registrar_envio ganha o tipo e a mídia.
drop function if exists registrar_envio(bigint, text, text, uuid, text);
create function registrar_envio(
  p_conversa_id bigint, p_wa_message_id text, p_texto text, p_por uuid, p_modelo text default null,
  p_tipo text default null, p_midia_id bigint default null)
returns bigint language plpgsql security definer set search_path = lojas as $$
declare v_msg bigint;
begin
  insert into mensagem (conversa_id, wa_message_id, direcao, origem, tipo, texto, enviada_em, enviada_por,
                        status_envio, status_em, modelo, midia_id)
  values (p_conversa_id, p_wa_message_id, 'saida', 'api',
          coalesce(p_tipo, case when p_modelo is null then 'text' else 'template' end),
          p_texto, now(), p_por, 'enviada', now(), p_modelo, p_midia_id)
  on conflict (wa_message_id) do nothing
  returning id into v_msg;
  if v_msg is null then return null; end if;
  update conversa set ultima_msg_em = greatest(coalesce(ultima_msg_em, now()), now()), nao_lidas = 0,
         status = case when status in ('nova','aguardando_loja') then 'aguardando_cliente' else status end
  where id = p_conversa_id;
  return v_msg;
end $$;
revoke execute on function registrar_envio(bigint, text, text, uuid, text, text, bigint) from public, anon, authenticated;
grant execute on function registrar_envio(bigint, text, text, uuid, text, text, bigint) to service_role;
