# Estoque central e margem de lojas físicas de moda

Banco central das lojas físicas de uma confecção. O PDV das lojas continua fazendo cadastro,
entrada de mercadoria e venda. Este sistema recebe cópias desses dados e acrescenta o que o PDV não tem:

- **custo de chegada** de cada peça comprada em SP (valor da nota + frete + impostos de entrada, rateados);
- **margem, markup e lucro realizado** por peça, marca, fornecedor e loja;
- giro, peças paradas e visão das lojas juntas;
- uma API para outros sistemas (CRM e o atendimento por WhatsApp);
- **atendimento por WhatsApp assistido**: a IA sugere respostas com estoque e preço reais, a vendedora decide.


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
    0004_atendimento_whatsapp.sql  números, contatos, conversas, mensagens e sugestões do WhatsApp
    0005_envio_pelo_painel.sql     envio pelo painel e situação de cada mensagem (enviada, entregue, lida, falhou)
    0006_modelos_utilidade.sql     avisos de utilidade (mensagens modelo) para depois das 24 horas
  functions/
    whatsapp-webhook/         recebe as mensagens da API oficial do WhatsApp (Meta)
    sugerir/                  sugere respostas com Claude, consultando o banco com o login da vendedora
    enviar/                   envia pela API oficial a resposta que a vendedora escreveu
  tests/
    permissoes.sql            cria dados fictícios, testa cada papel e desfaz tudo
    atendimento.sql           mesmo esquema, para as conversas do WhatsApp
    envio.sql                 mesmo esquema, para o envio pelo painel
    modelos.sql               mesmo esquema, para os avisos de utilidade
painel/                     páginas web (HTML + JS, sem build)
  index.html                painel dos gestores
  atendimento.html          tela das vendedoras (WhatsApp)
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

## Atendimento por WhatsApp (assistido)

Regra de ouro: **a IA nunca envia nada**. Ela sugere 2 ou 3 respostas quando a vendedora clica em
"Sugerir resposta"; a vendedora ajusta e ela mesma clica em **Enviar** (ou copia e manda pelo celular).

- **Receber mensagens** (`functions/whatsapp-webhook`): só a API oficial da Meta (Cloud API). Confere a
  assinatura `X-Hub-Signature-256` com o App Secret; sem o segredo configurado, recusa tudo. Grava as
  mensagens das clientes e, no modo coexistência, as que a loja manda pelo app do celular
  (`smb_message_echoes`). Mensagem repetida é ignorada; número que não é de nenhuma loja só vai para o log.
  Publicar com *Verify JWT* desligado (quem protege é a assinatura).
- **Sugerir** (`functions/sugerir`): modelo `claude-sonnet-5-5` (troque com o segredo `MODELO_SUGESTAO`),
  esforço baixo, saída em JSON, *fallback* do servidor ligado (`fallbacks: "default"`) para o caso de recusa,
  e cache do texto fixo. A IA só cita preço, tamanho e estoque que vieram das consultas ao banco, feitas
  com o login da vendedora. Limite de 6 pedidos por minuto por pessoa. Tudo fica registrado em `sugestao`
  (textos, consultas feitas, tokens). Sem `ANTHROPIC_API_KEY`, roda em **modo demonstração** (sem IA,
  sem custo). Também publicada com *Verify JWT* desligado: a própria função confere o login.
- **Quem vê**: gestor vê todas as lojas; gerente e vendedora só a própria. Ninguém insere mensagem pela
  tela, e a ligação com o cadastro do CRM só será feita com confirmação da vendedora (nunca pelo telefone
  sozinho). Quem escreve SAIR, PARAR ou STOP fica marcado e a tela avisa para não mandar oferta.
- **Enviar** (`functions/enviar`): só uma pessoa logada envia, só para conversa da própria loja. O servidor
  recusa se a cliente pediu para sair ou se passaram 24 horas desde a última mensagem dela (fora da janela
  a Meta só aceita mensagem modelo aprovada; por enquanto a vendedora responde pelo celular). Limite de 20
  envios por minuto por pessoa. A mensagem fica gravada com quem enviou; a situação (enviada → entregue →
  lida, ou falhou com o motivo) chega pelo webhook e nunca volta atrás. Sem `META_ACCESS_TOKEN`, recusa
  com aviso. Publicada com *Verify JWT* desligado: a própria função confere o login. No modo coexistência
  o que sai pela API não volta como eco, então não duplica.
- **Avisos depois das 24 horas** (mensagens modelo, tabela `modelo_mensagem`): só da categoria **utilidade**
  (peça separada, encomenda que chegou, troca pronta, retomar atendimento). Marketing fica de fora de
  propósito. Só vai para quem já escreveu para a loja e não pediu para sair. A tela preenche nome da cliente
  e loja, mostra como a mensagem vai chegar, e o servidor confere os campos (sem quebra de linha, até 200
  caracteres). Cada modelo nasce **desligado**; só aparece depois de aprovado na Meta e ligado por um gestor.
- **Segredos** (Edge Functions → Secrets, nunca no código): `META_APP_SECRET`, `META_VERIFY_TOKEN`,
  `META_ACCESS_TOKEN` (token permanente de usuário do sistema, com `whatsapp_business_messaging`),
  `ANTHROPIC_API_KEY`. Opcional: `META_GRAPH_VERSION` (padrão `v23.0`).
- **Tela**: `painel/atendimento.html` (com `?demo` mostra duas lojas e clientes fictícios).

Teste do banco: `supabase/tests/atendimento.sql`. Resultado esperado (11/12/2026):

```
nova=nova/1 repetida=ignorada msgs=1 apos_resposta=aguardando_cliente/0 cliente_voltou=aguardando_loja
opt_out=true contatos=1 conversas=2 numero_desconhecido=recusado
gestor:          whatsapp_numero=2 conversa=2 mensagem=5 contato=1 sugestao=2 status_loja1=1 vincular_crm=NEGADO inserir_msg=NEGADO registrar=NEGADO
vendedora_loja1: whatsapp_numero=1 conversa=1 mensagem=4 contato=1 sugestao=1 status_loja1=1 (resto NEGADO)
gerente_loja2:   whatsapp_numero=1 conversa=1 mensagem=1 contato=1 sugestao=1 status_loja1=0 (resto NEGADO)
anon:            tudo NEGADO
```

Teste dos avisos: `supabase/tests/modelos.sql`. Resultado esperado (11/12/2026):

```
modelos=4 ativos=0 marketing=recusado envio_modelo=template/pedido_separado envio_livre=text/-
vendedora: le=4 ligar=NEGADO mudar_texto=NEGADO criar=NEGADO
gestor: ligar=1
anon: le=NEGADO
```

Teste do envio: `supabase/tests/envio.sql`. Resultado esperado (11/12/2026):

```
envio=api/enviada conversa=aguardando_cliente/0 repetido=ignorado volta_atras=false final=lida
falha=falhou (131047: fora da janela) entrada_intacta=true
vendedora: le_status=lida NEGADO NEGADO NEGADO
```

Falta para ligar de verdade: verificação do Meta Business, número de cada loja na API (coexistência com o
app do celular), cadastrar `whatsapp_numero` e `loja_info`, criar as contas das vendedoras e pôr a chave
da Anthropic e o token da Meta nos segredos.

### Cadastrar os avisos na Meta

No Gerenciador do WhatsApp → Modelos de mensagem → Criar modelo, para cada linha de `modelo_mensagem`:

1. Categoria **Utilidade**; nome **exatamente** igual à coluna `nome` (ex.: `pedido_separado`); idioma
   **Português (BR)** (`pt_BR`).
2. Corpo igual à coluna `corpo`, com `{{1}}`, `{{2}}`… e os exemplos da coluna `variaveis`.
3. Depois de **aprovado**, um gestor liga no painel: botão **Avisos** (só aparece para gestor) → **Ligar**.
   O banco só deixa gestor mudar; a vendedora vê apenas os avisos ligados. Na demonstração:
   `atendimento.html?demo&papel=gestor`.
   Se a Meta mudar a categoria para marketing, **não ligue**: reescreva sem tom de oferta e mande de novo.

Custo: cerca de R$ 0,035 por aviso entregue (e grátis se a janela ainda estiver aberta). Respostas dentro
das 24 horas são de serviço: 1.000 grátis por número por mês, depois cerca de R$ 0,035 cada. O que a
vendedora manda pelo app do celular (coexistência) continua grátis.

## Próximos passos

1. Importador do PDV (API, hub ou arquivo diário), conforme o que o fornecedor do PDV oferecer.
2. Ligar o painel ao banco: expor o esquema, cadastrar os gestores e hospedar a página.
3. Recalcular o custo congelado das vendas quando um gestor completar o frete de uma compra antiga.
4. Conferência diária: saldo calculado × saldo do PDV.
5. WhatsApp: ligar o número oficial de cada loja e testar as sugestões e o envio de verdade.
6. Cadastrar e aprovar os 4 avisos de utilidade na Meta e ligá-los pelo botão **Avisos**.
