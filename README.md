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
| Gerente de loja | Catálogo, preço, saldo e vendas da própria loja; clientes da loja (nome, telefone, RFM) | Custo, margem, lucro, compras, outras lojas, CPF e gasto das clientes |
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
    0007_importador_use.sql        importador da API da USE: fotos de saldo, custo da USE, agenda e teto de créditos
    0008_importador_formato_real.sql  ajustes ao formato real da API (sem código de barras, hora "12.41" etc.)
    0009_conferencia_saldo.sql     conferência diária do saldo (foto anterior − vendas × foto do dia)
    0012_entradas_use.sql          notas de entrada da USE viram compras; margem usa compra só depois de conferida
    0013_clientes_rfm.sql          clientes das vendas, RFM diário, listas de pós-compra e recompra, registro de contato
    0014_nome_loja_cliente.sql     nome da loja como a cliente conhece (assinatura das mensagens sugeridas)
    0015_galeria_pecas.sql         galeria de fotos/vídeos por modelo e cor, busca por bipe ou texto, envio de mídia
    0016_acesso_por_numero.sql     entrada por número + senha de 6 números, com trava de tentativas
    0017_permissao_entradas.sql    permissão que faltava para o importador gravar as notas de entrada
    0018_cliente_sem_telefone.sql  cliente que esconde o telefone (código da Meta por loja) e troca de número
  functions/
    whatsapp-webhook/         recebe as mensagens da API oficial do WhatsApp (Meta)
    sugerir/                  sugere respostas com Claude, consultando o banco com o login da vendedora
    enviar/                   envia pela API oficial a resposta que a vendedora escreveu
    acesso/                   entrada por número, troca de senha e cadastro da equipe
    conectar/                 liga o número da loja pela janela oficial da Meta (só gestor)
    importar-use/             lê a API da USE (lojas, saldos, produtos, vendas, notas de entrada) e grava no banco
    use-simulador/            SÓ PARA TESTE: imita a API da USE com dados fictícios (não fica publicado)
  tests/
    permissoes.sql            cria dados fictícios, testa cada papel e desfaz tudo
    atendimento.sql           mesmo esquema, para as conversas do WhatsApp
    envio.sql                 mesmo esquema, para o envio pelo painel
    modelos.sql               mesmo esquema, para os avisos de utilidade
    importador.sql            mesmo esquema, para as funções de gravação do importador
    conferencia.sql           mesmo esquema, para a conferência de saldo e quem pode vê-la
    entradas.sql              mesmo esquema, para a gravação das notas de entrada
    clientes.sql              mesmo esquema, para clientes, RFM e quem vê CPF e valores
    acesso.sql                mesmo esquema, para a trava de tentativas e a senha provisória
    entradas_importador.sql   grava notas com o papel do importador, como na rodada real
    sem_telefone.sql          mesmo esquema, para cliente sem telefone e troca de número
    galeria.sql               mesmo esquema, para a galeria, a busca e quem cadastra fotos
painel/                     páginas web (HTML + JS, sem build)
  index.html                painel dos gestores
  atendimento.html          tela das vendedoras (WhatsApp)
  galeria.html              galeria das peças: busca por bipe, fotos, vídeos e importação em lote
  conectar.html             conexão do WhatsApp da loja
publicar/empacotar.py       monta o pacote do painel e recusa se achar chave secreta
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
- **Conferência de saldo**: o que não bateu entre duas fotos do saldo do PDV, dia a dia, e as peças
  com saldo negativo (veja abaixo).
- **Importações**: histórico das leituras de dados do PDV.
- **Clientes**: quem chamar hoje (pós-compra e recompra), mapa RFM e lista de clientes (veja abaixo).
  É a única aba que gerente e vendedora veem, só com as clientes da própria loja.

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
- **Cliente sem telefone**: quem usa nome de usuário no WhatsApp pode chegar sem número, só com um código da Meta
  (BSUID) que vale para uma empresa. Ele fica em `contato_bsuid`, por loja, e só o servidor o lê; o `enviar` usa o
  telefone quando existe e, sem ele, o código (campo `recipient`). Se depois o telefone aparecer no mesmo aviso, a
  conversa se junta. Aviso de troca de número atualiza o contato sem virar mensagem; se o número era de outra
  cliente, as conversas não se misturam e o pedido de saída do número continua valendo.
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

## Importador da USE

A função `importar-use` lê a API da USE (DSConnect) **só para leitura** e grava no banco. Roda sozinha,
uma vez por dia, de madrugada (pg_cron chama a cada 10 minutos entre 05:00 e 07:50 de Brasília até a
rodada do dia terminar). Cada rodada faz, em ordem:

1. **Lojas** (`/api/v1/lojas`): cria ou atualiza as lojas pelo código da USE.
2. **Saldos** de cada loja (`/api/v2/saldos`): uma "foto" do estoque do dia, só das peças com saldo (o
   cadastro inteiro costuma ter dezenas de milhares de linhas por loja e gastaria crédito à toa). A foto só passa a valer
   quando a última página chega, então o painel nunca mostra uma leitura pela metade. Grava também o
   `custoReal` da USE (só gestores veem), usado na margem enquanto não houver compra lançada.
3. **Produtos alterados** (`/api/v1/produtos-data-ultima-alteracao`): descrição, marca, coleção.
4. **Vendas** de cada loja (`/api/v1/vendas`): cupom, itens e cancelamentos. O custo da peça é congelado
   na hora: o `custoReal` da foto de saldo ou, se a peça já não tem saldo, o preço de compra que a venda
   traz. Peça vendida que não está na foto vira SKU a partir da própria venda. **O cliente da venda não
   é gravado, nem o CPF da vendedora (só o nome).**
5. **Notas de entrada** de cada loja (`/api/v1/entradas-estoque`): cada linha é um item de nota
   (fornecedor, documento, série, produto, cor, tamanho, quantidade e preço de compra). Vira uma compra
   por nota (loja + número/série + fornecedor) com os itens somados por peça, e aparece na aba
   **Compras** para os gestores completarem frete e impostos. Na primeira vez lê o mesmo histórico das
   vendas; depois, os últimos 7 dias, porque a nota pode ser lançada dias depois. Ler de novo não
   duplica: as linhas ficam em `entrada_linha` e os itens são refeitos a partir delas. Se as entradas
   falharem, o resto da rodada não é afetado (o erro fica anotado na tarefa).

A margem só usa o custo das compras **depois que os gestores conferem** a compra; até lá continua no
custo informado pelo PDV. O custo congelado das vendas não muda.

A API não manda código de barras: a peça é identificada por código do produto + cor
(`USE-<código>-<cor>`).

A primeira rodada lê os produtos alterados no último ano e 90 dias de vendas; as seguintes leem só o que
mudou desde a rodada anterior.

**Créditos.** Cada chamada à USE gasta crédito (1 por chamada, 5 nas listas de vendas, mais 1 a cada
100 KB). A rodada conta tudo e **para** se passar do teto (`teto_creditos_dia`, 400; na primeira rodada
`teto_primeira_rodada`, 1500). Com poucas lojas, a primeira rodada fica na casa das centenas de créditos
e a diária perto de 100, quase tudo na foto de saldo.
O portal da USE é a conta oficial; a contagem do importador é uma estimativa.

**Segurança.** A chave fica só nos segredos do Supabase (`USE_API_KEY`). A função só aceita chamadas
com o código interno guardado na tabela `importador_config` (que nenhum login enxerga) e só chama a USE
rodando em São Paulo, porque a USE recusa tráfego de fora do Brasil.

**Configuração** (tabela `lojas.importador_config`, editar pelo editor SQL):

| Chave | Para quê |
|---|---|
| `ligado` | `true` liga a rodada diária (começa `false`) |
| `teto_creditos_dia` / `teto_primeira_rodada` | limite de créditos por rodada |
| `historico_vendas_dias` | quantos dias de vendas a primeira rodada traz |
| `url_funcao` | endereço da função `importar-use` do projeto |

**Para ligar:**

1. Na USE (portal DSConnect), pegar a chave de API e colocar em *Edge Functions → Secrets* como
   `USE_API_KEY`.
2. Rodar a descoberta, que gasta uns 10 créditos e guarda só os **nomes** dos campos (nenhum dado):
   `select lojas.use_chamar_importador('descoberta');` e conferir em `lojas.importacao`.
3. Conferidos os campos, `update lojas.importador_config set valor = 'true' where chave = 'ligado';`.
4. Acompanhar pela aba **Importações** do painel ou por `lojas.importacao` (tipo `rodada`).

Testado em 12/12/2026 de ponta a ponta com o `use-simulador` (2 lojas, 1.500 saldos, 300 produtos,
30 vendas cada): primeira rodada, rodada do dia seguinte, rodada repetida no mesmo dia, venda cancelada,
item desconhecido, teto de créditos e chamadas sem código (recusadas). Tudo apagado depois. Na primeira
rodada com dados reais, a soma dos itens bateu centavo a centavo com o total de cada venda.

## Conferência de saldo

Todo dia, depois da rodada do importador, um agendamento do pg_cron (`conferir-saldos`) roda
`lojas.conferir_saldos()`, que compara as duas últimas fotos completas do saldo de cada loja:

```
esperado = saldo na foto anterior − peças vendidas entre as duas fotos (vendas não canceladas)
diferença = saldo na foto do dia − esperado
```

As fotos são tiradas de madrugada, fora do horário das lojas, então nenhuma venda fica no meio da foto.
O resultado fica guardado em `conferencia_dia` (resumo por loja e dia) e `conferencia_item` (só as peças
que não bateram), e o painel só lê as visões `conferencia_saldo` e `saldo_negativo`. Calcular na hora
em cada abertura do painel levava alguns segundos; guardado, a leitura é imediata.

- **Diferença positiva**: a peça apareceu sem compra lida (transferência entre lojas, troca, devolução,
  entrada que o importador ainda não lê).
- **Diferença negativa**: a peça sumiu sem venda (transferência, ajuste de inventário, perda).
- **Saldo negativo**: o PDV vendeu uma peça que nunca teve entrada lançada. Corrigir no PDV.

Quem vê: gestores (todas as lojas) e o gerente da própria loja. Vendedoras não veem. Só quantidades,
nada de custo. A função só roda pelo agendamento (`service_role`); usuários logados só leem.
`select lojas.conferir_saldos(60);` refaz os últimos 60 dias.

## Clientes: RFM, pós-compra e recompra

Cada venda do PDV traz a ficha da cliente. O importador grava a cliente (`cliente`: nome, CPF, telefone,
e-mail, nascimento, cidade e bairro; endereço, RG e limite de crédito não são gravados) e liga a venda a ela
(`venda.cliente_id`). "Consumidor final" e venda sem CPF nem telefone ficam fora do RFM.

Todo dia às 8h45 (`calcular_rfm()`, pg_cron `calcular-rfm`) cada cliente que comprou nos últimos 12 meses ganha:

- **R** (recência): última compra até 30 dias = 5, 31–60 = 4, 61–120 = 3, 121–240 = 2, mais = 1.
- **F** (frequência): dias com compra em 12 meses: 1, 2, 3, 4–5, 6 ou mais.
- **M** (valor): quintis do gasto em 12 meses (só gestores veem).
- **Grupo**: Campeãs, Fiéis, Novas, Promissoras, Precisam de atenção, Não pode perder, Em risco, Hibernando, Perdidas.
- **Recompra prevista**: última compra + intervalo médio entre as compras dela (entre 30 e 120 dias);
  quem comprou uma vez só, 45 dias depois.

Listas da aba Clientes (os números ficam em `parametro`):

- **Pós-compra**: comprou há 3 a 10 dias e ninguém chamou depois dessa compra.
- **Hora da recompra**: a data prevista chegou (ou chega em até 3 dias), com até 60 dias de atraso, e ninguém
  chamou para recompra nos últimos 30 dias.

O painel **não envia nada**: o botão abre o WhatsApp com uma mensagem sugerida e a vendedora decide se manda.
A mensagem assina com o nome que a cliente conhece da loja da última compra dela (`loja.nome_cliente`).
"Já chamei" grava em `cliente_contato` (`registrar_contato`) e tira a cliente da lista; "Não quer receber"
(`marcar_nao_contatar`) tira de todas as listas, e só um gestor desfaz. O painel lê pelas visões
`cliente_painel` e `cliente_compra_item`, que filtram pela loja da última compra e escondem CPF e valores de
quem não é gestor; as tabelas não têm política e ninguém logado lê direto.

Histórico: o modo `releitura` do importador relê 12 meses de vendas uma vez (venda que já existe só ganha a
cliente; itens e custo congelado não mudam), com teto próprio (`teto_releitura`, padrão 1200 créditos).

## Galeria das peças (fotos e vídeos para mandar às clientes)

Fotos e vídeos ficam no Storage do Supabase (pasta privada `pecas`) e a tabela `peca_midia` diz de qual
**modelo e cor** é cada arquivo; todos os tamanhos usam as mesmas fotos. Arquivo sem cor vale para todas as cores.

- **Busca num campo só** (`buscar_peca`): bipe da etiqueta com leitor USB (ele "digita" o número e aperta Enter),
  câmera do celular (onde o navegador lê código de barras), código, referência, nome, marca ou cor. Um bipe que
  acha um modelo e cor só abre a peça direto. Mostra o estoque por tamanho na loja de quem busca e nas outras.
- **Etiqueta que a busca não acha**: gestor ou gerente liga o código à peça uma vez (`peca_codigo`).
- **Quem faz o quê**: toda a equipe vê e usa; gestor e gerente cadastram, importam e apagam (no banco e no Storage).
- **Tela Galeria** (`galeria.html`): busca, Copiar (cola com Ctrl+V no WhatsApp), Compartilhar (celular), Baixar;
  importação em lote pelo nome do arquivo ou da pasta (`REFERENCIA_COR_1.jpg`, `REFERENCIA/frente.jpg`).
  Fotos viram JPEG de até 1600 px; vídeo só MP4 até 16 MB (limites da API do WhatsApp).
- **No Atendimento**: botão **Fotos da peça** abre a galeria e **Mandar** envia a foto/vídeo na conversa pela API
  oficial (função `enviar` com `midia_id`: a Meta baixa por um link assinado de 1 hora). Só dentro das 24 horas.

## Acesso da equipe (número + senha de 6 números)

- Gerentes e vendedoras entram com um número que começa pelo dígito da loja (101, 102... e 201, 202...).
  Gestores entram pelo link no e-mail.
- O gestor cadastra na aba **Equipe**. A senha provisória é sorteada no servidor e aparece uma vez; no primeiro
  acesso a pessoa cria a dela. Até trocar, ou se for desligada, o banco não mostra nada (`papel_atual()` nulo).
- 5 erros seguidos travam o número por 5 minutos, depois 10, 20, 40 e 60.
- A senha real no Auth é um HMAC da senha de 6 números com um segredo que só o servidor lê, então não dá para
  tentar senhas direto no Auth, sem passar pela trava.
- Telas de exemplo: `index.html?demo&entrar` e `?demo&trocar`.

## Publicar o painel

O painel é estático. `python publicar/empacotar.py` monta um zip com as páginas, o `config.js` (só a chave pública)
e os cabeçalhos de segurança, pronto para uma hospedagem como a Cloudflare Pages. Recusa se achar algo com cara de
chave secreta.

## Próximos passos

1. Acompanhar as primeiras rodadas diárias e o gasto de créditos no portal da USE.
2. Cadastrar as gerentes e vendedoras para usarem o painel publicado.
3. Recalcular o custo congelado das vendas quando um gestor completar o frete de uma compra antiga.
4. Conferência de saldo: combinar com as gerentes o que fazer com os saldos negativos do PDV e
   separar o que é transferência entre lojas.
5. WhatsApp: ligar o número oficial de cada loja e testar as sugestões e o envio de verdade.
6. Cadastrar e aprovar os 4 avisos de utilidade na Meta e ligá-los pelo botão **Avisos**.
