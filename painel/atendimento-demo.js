// Atendimento em modo demonstração: duas lojas, clientes e peças FICTÍCIOS.
// Nada sai do navegador; as sugestões são montadas aqui, sem IA.

const LOJAS = [{ id: 1, nome: 'Loja Centro' }, { id: 2, nome: 'Loja Shopping' }];

const CATALOGO = [
  { ref: 'VST-101', descricao: 'Vestido midi linho', preco: 289.9, estoque: { 1: { P: 2, M: 0, G: 1 }, 2: { P: 1, M: 3, G: 0 } }, cor: 'Areia' },
  { ref: 'VST-114', descricao: 'Vestido longo estampado', preco: 349.9, estoque: { 1: { P: 1, M: 2, G: 2 }, 2: { P: 0, M: 1, G: 1 } }, cor: 'Floral azul' },
  { ref: 'CAL-220', descricao: 'Calça wide alfaiataria', preco: 259.9, estoque: { 1: { '38': 2, '40': 1, '42': 0 }, 2: { '38': 0, '40': 2, '42': 1 } }, cor: 'Preto' },
  { ref: 'BLZ-305', descricao: 'Blazer acinturado', preco: 429.9, estoque: { 1: { P: 0, M: 1, G: 0 }, 2: { P: 1, M: 0, G: 1 } }, cor: 'Off-white' },
  { ref: 'BLS-410', descricao: 'Blusa de tricô canelado', preco: 159.9, estoque: { 1: { P: 3, M: 4, G: 2 }, 2: { P: 2, M: 2, G: 2 } }, cor: 'Caramelo' },
];

const INFO = {
  1: { endereco: 'Rua Fictícia, 100 — Centro', horario: 'Seg a sex 9h–18h, sáb 9h–13h', politica_troca: 'Troca em até 30 dias com etiqueta', formas_pagamento: 'Pix, cartão em até 5x', entrega: 'Motoboy no mesmo dia na cidade' },
  2: { endereco: 'Shopping Exemplo, loja 210', horario: 'Seg a sáb 10h–22h, dom 14h–20h', politica_troca: 'Troca em até 30 dias com etiqueta', formas_pagamento: 'Pix, cartão em até 5x', entrega: null },
};

const agora = Date.now();
const min = (n) => new Date(agora - n * 60000).toISOString();

let seq = 100;
const CONVERSAS = [
  { id: 1, loja_id: 1, status: 'aguardando_loja', nao_lidas: 2, contato: { id: 1, nome_perfil: 'Mariana Exemplo', wa_id: '5500000000101', opt_out: false } },
  { id: 2, loja_id: 1, status: 'aguardando_cliente', nao_lidas: 0, contato: { id: 2, nome_perfil: 'Joana Teste', wa_id: '5500000000102', opt_out: false } },
  { id: 3, loja_id: 2, status: 'nova', nao_lidas: 1, contato: { id: 3, nome_perfil: 'Bia', wa_id: null, usuario_wa: 'bia.exemplo', opt_out: false } },
  { id: 4, loja_id: 2, status: 'venda_feita', nao_lidas: 0, contato: { id: 4, nome_perfil: 'Carla Fictícia', wa_id: '5500000000104', opt_out: false } },
  { id: 5, loja_id: 1, status: 'aguardando_loja', nao_lidas: 1, contato: { id: 5, nome_perfil: null, wa_id: '5500000000105', opt_out: true } },
];

const MENSAGENS = {
  1: [
    ['entrada', 'Oi! Vi no Instagram um vestido de linho, vocês têm?', 26],
    ['saida', 'Oi, Mariana! Temos sim, o vestido midi linho 😊', 24],
    ['entrada', 'Tem no M?', 6],
    ['entrada', 'Se não tiver, qual vocês indicam?', 5],
  ],
  2: [
    ['entrada', 'Bom dia, a calça wide preta chegou no 40?', 300],
    ['saida', 'Bom dia, Joana! Chegou sim, temos 1 no 40. Quer que eu separe?', 290],
  ],
  3: [['entrada', 'Oi, vocês abrem domingo?', 3]],
  4: [                                    // mais de 24 h: janela fechada para envio pela API
    ['entrada', 'Quero o blazer off-white no G', 1800],
    ['saida', 'Separado! Pode passar até as 22h.', 1790],
    ['entrada', 'Passei aí, amei! Obrigada', 1600],
    ['saida', 'Que bom! Volte sempre 💛', 1595],
  ],
  5: [
    ['entrada', 'Quanto custa a blusa de tricô?', 400],
    ['saida', 'Oi! Custa R$ 159,90.', 395],
    ['entrada', 'SAIR', 20],
  ],
};

function montarMensagens(conversaId) {
  return (MENSAGENS[conversaId] ?? []).map(([direcao, texto, minutos], i) => ({
    id: conversaId * 1000 + i, direcao, origem: direcao === 'entrada' ? 'cliente' : 'app', texto, enviada_em: min(minutos),
  }));
}
const mensagens = Object.fromEntries(CONVERSAS.map((c) => [c.id, montarMensagens(c.id)]));

function ultimaDe(c) {
  const ms = mensagens[c.id];
  const ult = ms[ms.length - 1];
  const ultCli = [...ms].reverse().find((m) => m.direcao === 'entrada');
  return { ...c, ultima_msg_em: ult?.enviada_em, ultima_msg_cliente_em: ultCli?.enviada_em ?? null, previa: ult?.texto ?? '' };
}

const preco = (v) => `R$ ${v.toFixed(2).replace('.', ',')}`;
const IGNORAR = new Set(['voces', 'vocês', 'tem', 'quanto', 'custa', 'qual', 'indicam', 'quero', 'esse', 'essa', 'chegou', 'para']);

function sugestoesDemo(conversa) {
  const ms = mensagens[conversa.id];
  // O que a cliente escreveu desde a última resposta da loja ("Tem no M?" + "Se não tiver...").
  const iUlt = ms.map((m) => m.direcao).lastIndexOf('saida');
  const ultima = ms.slice(iUlt + 1).filter((m) => m.direcao === 'entrada').map((m) => m.texto).join('\n');
  const todas = ms.filter((m) => m.direcao === 'entrada').map((m) => m.texto).join(' ').toLowerCase();
  const nome = conversa.contato.nome_perfil?.split(' ')[0];
  const oi = nome ? `Oi, ${nome}!` : 'Oi!';
  const consultas = [];

  if (conversa.contato.opt_out) {
    return { sugestoes: [{ texto: 'Tudo bem, não vamos mais te mandar novidades por aqui. Se precisar de algo, é só chamar.', motivo: 'Confirma o pedido de saída, sem oferta' }],
      alerta: 'Cliente pediu para sair: não mandar oferta nem novidade.', consultas };
  }
  if (/domingo|abre|hor[aá]rio|funciona/.test(ultima.toLowerCase())) {
    consultas.push({ ferramenta: 'info_loja', entrada: {} });
    const info = INFO[conversa.loja_id];
    return { sugestoes: [
      { texto: `${oi} Abrimos sim: ${info.horario}. Te esperamos!`, motivo: 'Horário cadastrado da loja' },
      { texto: `${oi} Nosso horário é ${info.horario}. Quer que eu já separe alguma peça pra você ver?`, motivo: 'Responde e puxa a venda' },
    ], alerta: '', consultas };
  }
  const palavras = todas.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length > 3 && !IGNORAR.has(p));
  const tam = ultima.match(/\b(PP|P|M|G|GG|3[4-9]|4[0-8])\b/)?.[1];
  let peca = null;
  for (const p of palavras) {
    consultas.push({ ferramenta: 'buscar_pecas', entrada: { termo: p, tamanho: tam } });
    peca = CATALOGO.find((c) => c.descricao.toLowerCase().includes(p));
    if (peca) break;
  }
  if (!peca) {
    return { sugestoes: [
      { texto: `${oi} Me conta qual peça você viu que eu confiro o tamanho aqui na loja pra você.`, motivo: 'Peça não identificada' },
      { texto: `${oi} Vou conferir aqui e já te respondo, tá?`, motivo: 'Resposta segura enquanto confere' },
    ], alerta: 'Não achei a peça no catálogo. Confira antes de responder.', consultas };
  }
  const aqui = peca.estoque[conversa.loja_id];
  const outra = LOJAS.find((l) => l.id !== conversa.loja_id);
  const naOutra = peca.estoque[outra.id];
  const desc = peca.descricao.toLowerCase();
  if (tam && !aqui[tam]) {
    const temAqui = Object.entries(aqui).filter(([, q]) => q > 0).map(([t]) => t);
    const sug = [
      { texto: `${oi} No ${tam} o ${desc} acabou aqui na loja${temAqui.length ? `, mas tenho no ${temAqui.join(' e no ')}` : ''}. Quer que eu te mande as medidas pra ver se serve?`, motivo: `Sem ${tam} nesta loja; mostra os tamanhos que tem` },
    ];
    if (naOutra[tam] > 0) sug.push({ texto: `${oi} Aqui acabou o ${tam}, mas a ${outra.nome} ainda tem. Posso ver com elas pra você?`, motivo: `${outra.nome} tem ${naOutra[tam]} no ${tam}` });
    sug.push({ texto: `${oi} O ${tam} acabou nesse modelo. Tenho o vestido longo estampado no ${tam}, por ${preco(CATALOGO[1].preco)}. Te mando foto?`, motivo: 'Oferece alternativa com estoque' });
    return { sugestoes: sug, alerta: `Sem ${tam} do ${peca.descricao} nesta loja.`, consultas };
  }
  const tamanhos = Object.entries(aqui).filter(([, q]) => q > 0).map(([t]) => t);
  return { sugestoes: [
    { texto: `${oi} Temos sim o ${desc} na cor ${peca.cor.toLowerCase()}${tam ? ` no ${tam}` : `, nos tamanhos ${tamanhos.join(', ')}`}, por ${preco(peca.preco)}. Quer que eu separe?`, motivo: 'Peça com saldo nesta loja' },
    { texto: `${oi} Tenho sim! Quer que eu te mande umas fotos dele no corpo?`, motivo: 'Puxa a conversa' },
  ], alerta: '', consultas };
}

// Os mesmos avisos de utilidade da migração 0006 (na demonstração, três já "aprovados").
const nomeC = { rotulo: 'Nome da cliente', exemplo: 'Mariana', preencher: 'nome_cliente' };
const lojaV = { rotulo: 'Loja', exemplo: 'Loja Centro', preencher: 'loja' };
const MODELOS = [
  { nome: 'encomenda_chegou', titulo: 'Encomenda chegou',
    quando_usar: 'A cliente encomendou uma peça (tamanho ou cor que faltava) e ela chegou.',
    corpo: 'Olá, {{1}}! A peça que você encomendou, {{2}}, chegou na {{3}} e fica reservada até {{4}}. Responda esta mensagem se quiser combinar a retirada.',
    variaveis: [nomeC, { rotulo: 'Peça', exemplo: 'blazer off-white G' }, lojaV, { rotulo: 'Reservada até', exemplo: 'sexta, 20/12' }],
    observacao: 'Só para encomenda que a cliente pediu. Aviso de "voltou ao estoque" sem pedido é marketing.', ativo: true },
  { nome: 'pedido_separado', titulo: 'Peça separada',
    quando_usar: 'A cliente pediu para separar uma peça e a reserva está pronta.',
    corpo: 'Olá, {{1}}! A peça {{2}} está separada para você na {{3}} até {{4}}. Qualquer dúvida, é só responder esta mensagem.',
    variaveis: [nomeC, { rotulo: 'Peça', exemplo: 'vestido midi linho M' }, lojaV, { rotulo: 'Separada até', exemplo: 'sábado, 14/12' }],
    observacao: null, ativo: true },
  { nome: 'retorno_atendimento', titulo: 'Retomar atendimento',
    quando_usar: 'A cliente perguntou algo, a loja não respondeu em 24 h e agora tem a resposta.',
    corpo: 'Olá, {{1}}! Aqui é da {{2}}, sobre a sua pergunta: {{3}}. Responda esta mensagem para continuarmos o atendimento.',
    variaveis: [nomeC, lojaV, { rotulo: 'Assunto', exemplo: 'o vestido midi no tamanho M' }],
    observacao: 'Pode ser reclassificado como marketing pela Meta. Nunca colocar preço, desconto ou novidade no assunto.', ativo: false },
  { nome: 'troca_disponivel', titulo: 'Troca pronta',
    quando_usar: 'A troca que a cliente pediu já pode ser retirada.',
    corpo: 'Olá, {{1}}! A troca da peça {{2}} já pode ser retirada na {{3}}. Traga o cupom da compra ou mostre esta mensagem no caixa.',
    variaveis: [nomeC, { rotulo: 'Peça', exemplo: 'calça pantalona preta 40' }, lojaV], observacao: null, ativo: true },
];

// ---------- Galeria (demonstração) ----------
// Fotos fictícias desenhadas aqui mesmo (quadro colorido com o nome da peça); nada é salvo.
const TONS = { Areia: '#d8c3a5', 'Floral azul': '#7d9cc4', Preto: '#3b3b3b', 'Off-white': '#efe9de', Caramelo: '#b07945' };
const midiasDemo = new Map();      // "ref|cor" -> [{...}]
let seqMidia = 1;
function desenhoDemo(texto, cor, n) {
  const c = document.createElement('canvas');
  c.width = 600; c.height = 800;
  const g = c.getContext('2d');
  g.fillStyle = TONS[cor] ?? '#c9b8a6'; g.fillRect(0, 0, 600, 800);
  g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(40, 640, 520, 120);
  g.fillStyle = '#34352f'; g.font = 'bold 34px system-ui'; g.fillText(texto, 60, 690);
  g.font = '26px system-ui'; g.fillText(`${cor} · foto ${n} (fictícia)`, 60, 735);
  return c.toDataURL('image/jpeg', 0.85);
}
function garantirMidiasDemo(p) {
  const k = `${p.ref}|${p.cor}`;
  if (!midiasDemo.has(k)) {
    const qtd = p.ref === 'BLZ-305' ? 0 : p.ref === 'CAL-220' ? 1 : 3;
    midiasDemo.set(k, Array.from({ length: qtd }, (_, i) => ({
      id: seqMidia++, produto_id: CATALOGO.indexOf(p) + 1, cor: p.cor, tipo: 'foto', caminho: `demo/${k}/${i + 1}.jpg`,
      mime: 'image/jpeg', bytes: 90000, ordem: i + 1, nome_original: `${p.ref}_${i + 1}.jpg`, referencia: p.ref, descricao: p.descricao,
      url: desenhoDemo(p.descricao, p.cor, i + 1) })));
  }
  return midiasDemo.get(k);
}
const demoPapel = () => new URLSearchParams(location.search).get('papel') === 'gestor' ? 'gestor' : 'vendedora';

export function criarAtendimentoDemo() {
  return {
    modo: 'demo',
    // ?demo&entrar mostra a tela de entrada; ?demo&trocar, a criação da senha.
    async sessao() {
      const q = new URLSearchParams(location.search);
      return q.has('entrar') ? null : { nome: '101 · Vendedora de exemplo', trocarSenha: q.has('trocar') };
    },
    async entrarNumero() { throw new Error('Demonstração: a entrada não funciona aqui.'); },
    async trocarSenha() { throw new Error('Demonstração: a troca não funciona aqui.'); },
    async entrar() {},
    async sair() {},
    // ?demo&papel=gestor mostra a tela como gestor (botão Avisos).
    async papel() { return demoPapel(); },
    async lojas() { return LOJAS; },
    async conversas() {
      return CONVERSAS.map(ultimaDe).sort((a, b) => b.ultima_msg_em.localeCompare(a.ultima_msg_em));
    },
    async mensagens(conversaId) { return mensagens[conversaId] ?? []; },
    async infoLoja(lojaId) { return INFO[lojaId] ?? null; },
    async marcarLida(conversaId) { CONVERSAS.find((c) => c.id === conversaId).nao_lidas = 0; },
    async mudarStatus(conversaId, status) { CONVERSAS.find((c) => c.id === conversaId).status = status; },
    async sugerir(conversaId) {
      await new Promise((r) => setTimeout(r, 700));
      const c = CONVERSAS.find((x) => x.id === conversaId);
      const r = sugestoesDemo(c);
      const ultCli = ultimaDe(c).ultima_msg_cliente_em;
      return { id: ++seq, demo: true, ...r, opt_out: c.contato.opt_out,
        janela_24h_aberta: ultCli ? Date.now() - new Date(ultCli).getTime() < 86400000 : false };
    },
    async marcarUsada() {},
    // Simula o envio: mesmas recusas do servidor; depois "entregue" e "lida" chegam sozinhos.
    async enviar(conversaId, texto) {
      await new Promise((r) => setTimeout(r, 500));
      const c = CONVERSAS.find((x) => x.id === conversaId);
      if (c.contato.opt_out) throw new Error('A cliente pediu para sair. Não dá para enviar pelo painel.');
      const ultCli = ultimaDe(c).ultima_msg_cliente_em;
      if (!ultCli || Date.now() - new Date(ultCli).getTime() >= 86400000) {
        throw new Error('Passaram 24 horas desde a última mensagem da cliente. Use um aviso (mensagem modelo) ou responda pelo celular da loja.');
      }
      const m = { id: ++seq, direcao: 'saida', origem: 'api', texto, enviada_em: new Date().toISOString(), status_envio: 'enviada' };
      mensagens[conversaId].push(m);
      if (['nova', 'aguardando_loja'].includes(c.status)) c.status = 'aguardando_cliente';
      c.nao_lidas = 0;
      setTimeout(() => { m.status_envio = 'entregue'; }, 2000);
      setTimeout(() => { m.status_envio = 'lida'; }, 5000);
      return { ok: true, id: m.id };
    },
    async buscarPeca(texto) {
      const t = texto.trim().toLowerCase();
      if (t.length < 2) return [];
      return CATALOGO.map((p, i) => ({ p, i, cod: String(80000 + i) }))
        .filter(({ p, cod }) => cod === t.replace(/^0+/, '') || p.ref.toLowerCase().startsWith(t)
          || t.split(/\s+/).every((w) => `${p.descricao} ${p.cor}`.toLowerCase().includes(w)))
        .map(({ p, i, cod }) => {
          const fotos = garantirMidiasDemo(p);
          const minha = demoPapel() === 'gestor' ? null : 1;
          const tams = Object.keys(p.estoque[1]);
          return { produto_id: i + 1, referencia: p.ref, descricao: p.descricao, marca: 'Marca Exemplo', cor: p.cor,
            exato: cod === t.replace(/^0+/, '') || p.ref.toLowerCase() === t,
            fotos: fotos.filter((m) => m.tipo === 'foto').length, videos: fotos.filter((m) => m.tipo === 'video').length,
            tamanhos: tams.map((tm) => ({ tamanho: tm,
              saldo: minha ? p.estoque[1][tm] : p.estoque[1][tm] + p.estoque[2][tm], outras: minha ? p.estoque[2][tm] : 0 })) };
        });
    },
    async midias(produtoId) { return [...garantirMidiasDemo(CATALOGO[produtoId - 1])]; },
    async pecasPorReferencia(refs) {
      return CATALOGO.map((p, i) => ({ id: i + 1, referencia: p.ref, descricao: p.descricao, cores: [p.cor] }))
        .filter((p) => refs.includes(p.referencia));
    },
    async subirMidia({ produtoId, cor, tipo, arquivo, mime, nomeOriginal }) {
      await new Promise((r) => setTimeout(r, 300));
      const p = CATALOGO[produtoId - 1];
      garantirMidiasDemo(p).push({ id: seqMidia++, produto_id: produtoId, cor: cor ?? p.cor, tipo, caminho: `demo/${seqMidia}`,
        mime, bytes: arquivo.size, ordem: 99, nome_original: nomeOriginal, referencia: p.ref, descricao: p.descricao,
        url: URL.createObjectURL(arquivo) });
    },
    async apagarMidia(m) {
      for (const lista of midiasDemo.values()) { const i = lista.findIndex((x) => x.id === m.id); if (i >= 0) lista.splice(i, 1); }
    },
    async ligarCodigo() {},
    async enviarMidia(conversaId, midiaId, legenda) {
      await new Promise((r) => setTimeout(r, 500));
      const c = CONVERSAS.find((x) => x.id === conversaId);
      if (c.contato.opt_out) throw new Error('A cliente pediu para sair. Não dá para enviar pelo painel.');
      const ultCli = ultimaDe(c).ultima_msg_cliente_em;
      if (!ultCli || Date.now() - new Date(ultCli).getTime() >= 86400000) {
        throw new Error('Passaram 24 horas desde a última mensagem da cliente: foto ou vídeo só vai dentro das 24 horas.');
      }
      const midia = [...midiasDemo.values()].flat().find((m) => m.id === midiaId);
      const m = { id: ++seq, direcao: 'saida', origem: 'api', tipo: midia?.tipo === 'video' ? 'video' : 'image',
        texto: legenda || `Foto: ${midia?.descricao} (ref. ${midia?.referencia})`, enviada_em: new Date().toISOString(), status_envio: 'enviada' };
      mensagens[conversaId].push(m);
      if (['nova', 'aguardando_loja'].includes(c.status)) c.status = 'aguardando_cliente';
      setTimeout(() => { m.status_envio = 'entregue'; }, 2000);
      return { ok: true, id: m.id };
    },
    async modelos() { return MODELOS.filter((m) => m.ativo); },
    async todosModelos() { return MODELOS; },
    async ligarModelo(nome, ativo) { MODELOS.find((m) => m.nome === nome).ativo = ativo; },
    async enviarModelo(conversaId, nome, vals) {
      await new Promise((r) => setTimeout(r, 500));
      const c = CONVERSAS.find((x) => x.id === conversaId);
      if (c.contato.opt_out) throw new Error('A cliente pediu para sair. Não dá para enviar pelo painel.');
      const mod = MODELOS.find((x) => x.nome === nome);
      if (vals.length !== mod.variaveis.length || vals.some((v) => !v)) throw new Error(`Preencha os ${mod.variaveis.length} campos do modelo.`);
      const texto = mod.corpo.replace(/\{\{(\d+)\}\}/g, (_, n) => vals[n - 1]);
      const m = { id: ++seq, direcao: 'saida', origem: 'api', texto, enviada_em: new Date().toISOString(), status_envio: 'enviada' };
      mensagens[conversaId].push(m);
      c.nao_lidas = 0;
      setTimeout(() => { m.status_envio = 'entregue'; }, 2000);
      setTimeout(() => { m.status_envio = 'lida'; }, 5000);
      return { ok: true, id: m.id };
    },
  };
}
