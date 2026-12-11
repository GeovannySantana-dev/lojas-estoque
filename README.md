# Estoque central e margem de lojas físicas de moda

Banco central das lojas físicas de uma confecção. O PDV das lojas continua fazendo cadastro,
entrada de mercadoria e venda. Este sistema recebe cópias desses dados e acrescenta o que o PDV não tem:

- **custo de chegada** de cada peça comprada em SP (valor da nota + frete + impostos de entrada, rateados);
- **margem, markup e lucro realizado** por peça, marca, fornecedor e loja;
- giro, peças paradas e visão das lojas juntas;
- uma API para outros sistemas (CRM e, depois, o atendimento por WhatsApp).

Ninguém digita quantidade aqui: o estoque vem sempre do PDV, então não existem dois estoques para divergir.

> Este repositório é uma cópia de portfólio. Os dados dos testes são **fictícios** e são
> desfeitos ao fim de cada execução.

## Quem vê o quê

| Papel | Vê | Não vê |
|---|---|---|
| Gestor (sócios) | Tudo: custo, margem, lucro, compras, fornecedores. Completa frete e impostos das compras | — |
| Gerente de loja | Catálogo, preço, saldo e vendas da própria loja | Custo, margem, lucro, compras, outras lojas |
| Vendedora | O mesmo que a gerente | O mesmo que a gerente |
| Sem login | Nada | Tudo |

As regras ficam no próprio banco (Row Level Security do Postgres), não só na tela.

## Estrutura

```
supabase/
  migrations/
    0001_estoque.sql          tabelas, regras por papel, visões de margem e lucro
    0002_visoes_so_gestor.sql visões de margem/lucro só devolvem linhas a gestores
    0003_painel_gestores.sql  visões do painel: estoque atual, giro e resumo das compras
  tests/
    permissoes.sql            cria dados fictícios, testa cada papel e desfaz tudo
painel/                     painel web dos gestores (HTML + JS, sem build)
```

## Banco

- Supabase (Postgres gerenciado), região São Paulo, esquema `lojas`.
- Migrações aplicadas em ordem. Escrita só pelo importador (`service_role`); usuários logados só leem,
  e o gestor só altera frete, impostos e outras despesas de uma compra.
- Vendas nunca entram duas vezes: chave única loja + número do cupom; arquivos importados têm hash único.

## Teste de permissões

Rode `supabase/tests/permissoes.sql` no editor SQL. Ele termina com um erro **de propósito**, que desfaz
todos os dados de teste; o resultado vem na mensagem. Resultado esperado (11/12/2026):

```
gestor:     venda=2 compra=1 venda_item_custo=2 margem_sku=1 lucro_realizado_dia=2 estoque_atual=1 giro_sku=1 compra_resumo=1 update_frete=1 update_valor=NEGADO
gerente:    venda=1 compra=0 venda_item_custo=0 margem_sku=0 lucro_realizado_dia=0 estoque_atual=1 giro_sku=0 compra_resumo=0 update_frete=0 update_valor=NEGADO
vendedora:  igual à gerente
sem_perfil: tudo 0
anon:       tudo NEGADO
cupom duplicado recusado
```

## Painel dos gestores

Página estática em `painel/` (HTML, CSS e JavaScript, sem build). Abas:

- **Resumo**: receita, lucro bruto, margem e resultado estimado (descontando imposto, cartão e comissão da
  tabela `parametro`), lucro por dia, por loja e valor do estoque.
- **Estoque e giro**: saldo por produto e loja, vendas em 30 dias, cobertura em dias e situação
  (parado, acabando, excesso), com tamanhos e cores ao clicar.
- **Margem por produto**: custo de chegada, markup e margem, com meta ajustável.
- **Compras**: as entradas vindas do PDV; o gestor completa frete, impostos de entrada e outras despesas.
- **Importações**: histórico das leituras de dados do PDV.

Para ver sem banco, abra com `?demo` ou sem `config.js`: o painel usa dados **fictícios**
(`painel/dados-demo.js`). Para ligar ao banco, copie `config.example.js` para `config.js` com a URL do
projeto e a chave pública (nunca a `service_role`). Antes, o esquema `lojas` precisa estar exposto na
Data API do Supabase, e o gestor precisa existir em Authentication e na tabela `perfil`.
Login por link no e-mail, só para usuários já cadastrados.

Para rodar localmente: `python -m http.server 8010 --directory painel` e abrir http://localhost:8010.

## Licença

PolyForm Noncommercial 1.0.0 (ver `LICENSE` e `AUTHORS`). Uso comercial exige autorização do autor.

## Próximos passos

1. Importador do PDV (API, hub ou arquivo diário), conforme o que o fornecedor do PDV oferecer.
2. Ligar o painel ao banco: expor o esquema, cadastrar os gestores e hospedar a página.
3. Recalcular o custo congelado das vendas quando um gestor completar o frete de uma compra antiga.
4. Conferência diária: saldo calculado × saldo do PDV.
