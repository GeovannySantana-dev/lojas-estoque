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
  tests/
    permissoes.sql            cria dados fictícios, testa cada papel e desfaz tudo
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
gestor:     venda=2 compra=1 venda_item_custo=2 margem_sku=1 lucro_realizado_dia=2 update_frete=1 update_valor=NEGADO
gerente:    venda=1 compra=0 venda_item_custo=0 margem_sku=0 lucro_realizado_dia=0 update_frete=0 update_valor=NEGADO
vendedora:  igual à gerente
sem_perfil: tudo 0
anon:       tudo NEGADO
cupom duplicado recusado
```

## Licença

PolyForm Noncommercial 1.0.0 (ver `LICENSE` e `AUTHORS`). Uso comercial exige autorização do autor.

## Próximos passos

1. Importador do PDV (API, hub ou arquivo diário), conforme o que o fornecedor do PDV oferecer.
2. Painel web dos gestores (estoque, margem, compras a completar, simulador de preço).
3. Conferência diária: saldo calculado × saldo do PDV.
