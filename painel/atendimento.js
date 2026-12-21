// Tela das vendedoras: conversas do WhatsApp da loja + sugestões de resposta.
// A IA nunca envia: a vendedora copia, ajusta e manda pelo WhatsApp da loja.
// Sem config.js (ou com ?demo na URL) usa dados fictícios.
import { criarAtendimentoDemo } from './atendimento-demo.js?v=20261221d';
import { montarGaleria } from './galeria.js?v=20261221b';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  nova: 'Nova', aguardando_loja: 'Precisa de resposta', aguardando_cliente: 'Esperando a cliente',
  venda_feita: 'Venda feita', encerrada: 'Encerrada',
};
const PENDENTES = new Set(['nova', 'aguardando_loja']);
const SITUACAO = { enviada: '✓ enviada', entregue: '✓✓ entregue', lida: '✓✓ lida', falhou: '⚠ falhou' };
const JANELA_MS = 24 * 3600000;
const INTERVALO = 15000;          // atualiza a lista a cada 15 s (só com a aba visível)

let fonte;
let lojas = [];
let conversas = [];
let atual = null;                 // conversa aberta
let sugestaoAtual = null;         // { id, sugestoes }
let usada = null;                 // índice da sugestão usada no texto
let modelos = [];                 // avisos de utilidade aprovados (ativos)
let papelAtual = null;
let galeria = null;               // galeria das peças (aberta pelo botão "Fotos da peça")

const hora = (s) => {
  const d = new Date(s);
  const hoje = new Date().toDateString() === d.toDateString();
  return hoje ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
};
const final4 = (wa) => (wa ? `final ${String(wa).slice(-4)}` : '');
const nomeDe = (c) => c.contato?.nome_perfil || `Cliente ${final4(c.contato?.wa_id)}`;
const nomeLoja = (id) => lojas.find((l) => l.id === id)?.nome ?? `Loja ${id}`;

// ---------- Início ----------
async function iniciar() {
  const demo = new URLSearchParams(location.search).has('demo');
  let config = null;
  if (!demo) {
    try { config = (await import('./config.js')).default; } catch { config = null; }
  }
  if (config) {
    const { criarAtendimentoSupabase } = await import('./atendimento-supabase.js?v=20261221d');
    fonte = criarAtendimentoSupabase(config);
  } else {
    fonte = criarAtendimentoDemo();
    $('#selo-demo').hidden = false;
  }

  const sessao = await fonte.sessao();
  if (!sessao) return mostrarLogin();
  $('#quem').textContent = sessao.email;
  if (fonte.modo === 'real') $('#btn-sair').hidden = false;

  const papel = await fonte.papel().catch(() => null);
  if (!papel || papel === 'integracao') { $('#tela-negada').hidden = false; return; }
  papelAtual = papel;

  lojas = await fonte.lojas();
  if (papel === 'gestor' && lojas.length > 1) {
    $('#f-loja').hidden = false;
    $('#f-loja').insertAdjacentHTML('beforeend', lojas.map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join(''));
  }
  await carregarModelos();
  if (papel === 'gestor') $('#btn-avisos').hidden = false;
  $('#atendimento').hidden = false;
  ligarEventos();
  await carregarLista();
  setInterval(() => { if (!document.hidden) atualizar(); }, INTERVALO);
}

function mostrarLogin() {
  $('#tela-login').hidden = false;
  $('#form-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('#form-login button');
    btn.disabled = true;
    try {
      await fonte.entrar($('#email').value.trim());
      $('#login-msg').textContent = 'Se o e-mail estiver cadastrado, o link chega em instantes. Abra pelo mesmo navegador.';
    } catch (e) {
      $('#login-msg').textContent = `Não foi possível enviar: ${e.message}`;
    } finally { btn.disabled = false; }
  });
}

function ligarEventos() {
  $('#btn-sair').addEventListener('click', async () => { await fonte.sair(); location.reload(); });
  $('#f-status').addEventListener('change', desenharLista);
  $('#f-loja').addEventListener('change', desenharLista);
  $('#lista').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-id]');
    if (b) abrir(Number(b.dataset.id));
  });
  // No celular a lista e a conversa se revezam na tela.
  $('#btn-lista').addEventListener('click', () => { $('#atendimento').classList.remove('com-chat'); window.scrollTo(0, 0); });
  $('#chat-status').addEventListener('change', async (ev) => {
    try {
      await fonte.mudarStatus(atual.id, ev.target.value);
      atual.status = ev.target.value;
      desenharLista();
    } catch (e) { alert(e.message); ev.target.value = atual.status; }
  });
  $('#btn-sugerir').addEventListener('click', pedirSugestao);
  $('#sugestoes').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-i]');
    if (!b) return;
    const i = Number(b.dataset.i);
    const texto = sugestaoAtual.sugestoes[i].texto;
    $('#texto').value = texto;
    usada = i;
    if (b.dataset.acao === 'copiar') copiar();
    else $('#texto').focus();
  });
  $('#btn-copiar').addEventListener('click', copiar);
  $('#btn-enviar').addEventListener('click', enviar);
  $('#modelo-sel').addEventListener('change', desenharCamposModelo);
  $('#modelo-campos').addEventListener('input', desenharPreviaModelo);
  $('#btn-enviar-modelo').addEventListener('click', enviarModelo);
  $('#btn-avisos').addEventListener('click', abrirAvisos);
  $('#btn-fotos').addEventListener('click', abrirGaleria);
  $('#btn-fechar-galeria').addEventListener('click', () => $('#dlg-galeria').close());
  $('#dlg-galeria').addEventListener('close', () => galeria?.fechar());
  $('#btn-voltar').addEventListener('click', fecharAvisos);
  $('#lista-avisos').addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-nome]');
    if (b) alternarAviso(b.dataset.nome, b.dataset.ligar === '1', b);
  });
}

// Avisos que a vendedora pode usar (só os ligados).
async function carregarModelos() {
  modelos = await fonte.modelos().catch(() => []);
  $('#modelo-sel').innerHTML = modelos.map((m) => `<option value="${esc(m.nome)}">${esc(m.titulo)}</option>`).join('');
}

// ---------- Gestor: ligar/desligar avisos ----------
async function abrirAvisos() {
  $('#atendimento').hidden = true;
  $('#tela-avisos').hidden = false;
  $('#avisos-msg').textContent = '';
  await desenharAvisos();
}

async function fecharAvisos() {
  $('#tela-avisos').hidden = true;
  $('#atendimento').hidden = false;
  await carregarModelos();
  if (atual) { $('#aviso-modelo').hidden = true; atualizarBotaoEnviar(); }
}

async function desenharAvisos() {
  let todos;
  try { todos = await fonte.todosModelos(); }
  catch (e) { $('#lista-avisos').innerHTML = `<li class="erro">Não foi possível ler os avisos: ${esc(e.message)}</li>`; return; }
  $('#lista-avisos').innerHTML = todos.map((m) => `
    <li>
      <div class="cab">
        <strong>${esc(m.titulo)}</strong>
        <code>${esc(m.nome)}</code>
        <span class="tag ${m.ativo ? 'ligado' : 'desligado'}">${m.ativo ? 'Ligado' : 'Desligado'}</span>
        <button class="btn ${m.ativo ? 'btn-sec' : ''}" data-nome="${esc(m.nome)}" data-ligar="${m.ativo ? '0' : '1'}">${m.ativo ? 'Desligar' : 'Ligar'}</button>
      </div>
      <p class="corpo">${esc(m.corpo)}</p>
      <p class="nota">Quando usar: ${esc(m.quando_usar)}${m.observacao ? ` <strong>Atenção:</strong> ${esc(m.observacao)}` : ''}</p>
    </li>`).join('') || '<li class="vazio">Nenhum aviso cadastrado.</li>';
}

async function alternarAviso(nome, ligar, botao) {
  if (ligar && !confirm(`Ligar o aviso "${nome}"?\n\nSó ligue se a Meta já APROVOU este modelo, com o mesmo nome e texto, na categoria UTILIDADE. Se não estiver aprovado, o envio vai falhar.`)) return;
  botao.disabled = true;
  try {
    await fonte.ligarModelo(nome, ligar);
    $('#avisos-msg').textContent = ligar ? `"${nome}" ligado: já aparece para as vendedoras.` : `"${nome}" desligado.`;
    await desenharAvisos();
  } catch (e) {
    $('#avisos-msg').textContent = `Não foi possível mudar: ${e.message}`;
    botao.disabled = false;
  }
}

// ---------- Aviso (mensagem modelo de utilidade) ----------
const modeloAtual = () => modelos.find((m) => m.nome === $('#modelo-sel').value);

function preencher(v) {
  if (v.preencher === 'nome_cliente') return (atual.contato?.nome_perfil ?? '').trim().split(/\s+/)[0] ?? '';
  if (v.preencher === 'loja') return nomeLoja(atual.loja_id);
  return '';
}

function desenharCamposModelo() {
  const m = modeloAtual();
  if (!m) return;
  $('#modelo-quando').textContent = `Quando usar: ${m.quando_usar}${m.observacao ? ` ${m.observacao}` : ''}`;
  $('#modelo-campos').innerHTML = m.variaveis.map((v, i) => `
    <label for="mv-${i}">${esc(v.rotulo)}</label>
    <input id="mv-${i}" data-i="${i}" maxlength="200" value="${esc(preencher(v))}" placeholder="ex.: ${esc(v.exemplo)}">`).join('');
  $('#modelo-msg').textContent = '';
  desenharPreviaModelo();
}

const valoresModelo = () => [...document.querySelectorAll('#modelo-campos input')].map((i) => i.value.trim());

function desenharPreviaModelo() {
  const m = modeloAtual();
  if (!m) return;
  const vals = valoresModelo();
  $('#modelo-previa').textContent = m.corpo.replace(/\{\{(\d+)\}\}/g, (_, n) => vals[n - 1] || `[${m.variaveis[n - 1]?.rotulo ?? '?'}]`);
}

function atualizarAvisoModelo() {
  const c = atual;
  const ult = c?.ultima_msg_cliente_em ? new Date(c.ultima_msg_cliente_em).getTime() : 0;
  const mostrar = !!c && !c.contato?.opt_out && ult > 0 && Date.now() - ult >= JANELA_MS;
  const estava = !$('#aviso-modelo').hidden;
  $('#aviso-modelo').hidden = !mostrar;
  $('#modelo-sem').hidden = modelos.length > 0;
  $('#modelo-form').hidden = modelos.length === 0;
  if (mostrar && !estava && modelos.length) desenharCamposModelo();
}

async function enviarModelo() {
  const m = modeloAtual();
  const vals = valoresModelo();
  if (vals.some((v) => !v)) { $('#modelo-msg').textContent = 'Preencha todos os campos.'; return; }
  const conversa = atual;
  const btn = $('#btn-enviar-modelo');
  btn.disabled = true;
  $('#modelo-msg').textContent = 'Enviando…';
  try {
    await fonte.enviarModelo(conversa.id, m.nome, vals);
    if (atual?.id !== conversa.id) return;
    $('#modelo-msg').textContent = 'Aviso enviado. Se a cliente responder, a conversa abre de novo por 24 horas.';
    await carregarLista();
    atual = conversas.find((c) => c.id === conversa.id) ?? atual;
    $('#chat-status').value = atual.status;
    await desenharMensagens();
    for (const ms of [3000, 6000]) setTimeout(() => { if (atual?.id === conversa.id) desenharMensagens(); }, ms);
  } catch (e) {
    $('#modelo-msg').textContent = `Não enviado: ${e.message}`;
  } finally { btn.disabled = false; }
}

// Pode enviar pelo painel? (o servidor confere de novo; aqui é só para avisar antes)
function bloqueioEnvio(c) {
  if (c.contato?.opt_out) return 'A cliente pediu para sair: não dá para enviar pelo painel.';
  const ult = c.ultima_msg_cliente_em ? new Date(c.ultima_msg_cliente_em).getTime() : 0;
  if (Date.now() - ult >= JANELA_MS) {
    return 'Passaram 24 horas desde a última mensagem da cliente: texto livre só pelo celular da loja (use Copiar), ou mande um aviso abaixo.';
  }
  return null;
}

function atualizarBotaoEnviar() {
  const motivo = atual ? bloqueioEnvio(atual) : null;
  $('#btn-enviar').disabled = !!motivo;
  $('#envio-aviso').hidden = !motivo;
  $('#envio-aviso').textContent = motivo ?? '';
  atualizarAvisoModelo();
}

async function enviar() {
  const texto = $('#texto').value.trim();
  if (!texto) { $('#copiar-msg').textContent = 'Escreva a mensagem antes de enviar.'; return; }
  const btn = $('#btn-enviar');
  const conversa = atual;
  btn.disabled = true;
  $('#copiar-msg').textContent = 'Enviando…';
  try {
    await fonte.enviar(conversa.id, texto, usada != null ? sugestaoAtual?.id : null, usada);
    if (atual?.id !== conversa.id) return;
    $('#texto').value = '';
    $('#sugestoes').innerHTML = '';
    sugestaoAtual = null; usada = null;
    $('#copiar-msg').textContent = 'Enviado.';
    await carregarLista();
    atual = conversas.find((c) => c.id === conversa.id) ?? atual;
    $('#chat-status').value = atual.status;
    await desenharMensagens();
    // A Meta avisa "entregue" e "lida" em seguida: olha de novo daqui a pouco.
    for (const ms of [3000, 6000]) setTimeout(() => { if (atual?.id === conversa.id) desenharMensagens(); }, ms);
  } catch (e) {
    $('#copiar-msg').textContent = `Não enviado: ${e.message}`;
  } finally { atualizarBotaoEnviar(); }
}

// ---------- Fotos da peça (galeria) ----------
// A vendedora bipa a etiqueta ou busca a peça e manda a foto/vídeo direto na conversa aberta.
function abrirGaleria() {
  const conversa = atual;
  const motivo = bloqueioEnvio(conversa);
  $('#dlg-galeria-para').textContent = motivo
    ? `Para ${nomeDe(conversa)}: ${motivo.replace('texto livre', 'foto e vídeo')}`
    : `Mandar para ${nomeDe(conversa)}`;
  galeria = montarGaleria($('#galeria-atd'), {
    fonte, papel: papelAtual,
    aoMandar: motivo ? null : async (m, legenda) => {
      await fonte.enviarMidia(conversa.id, m.id, legenda);
      if (atual?.id === conversa.id) {
        await carregarLista();
        atual = conversas.find((c) => c.id === conversa.id) ?? atual;
        await desenharMensagens();
      }
    },
  });
  $('#dlg-galeria').showModal();
  galeria.focar();
}

// ---------- Lista ----------
async function carregarLista() {
  try {
    conversas = await fonte.conversas();
  } catch (e) {
    $('#lista').innerHTML = `<li class="erro">Não foi possível ler as conversas: ${esc(e.message)}</li>`;
    return;
  }
  desenharLista();
}

async function atualizar() {
  await carregarLista();
  if (!atual) return;
  const nova = conversas.find((c) => c.id === atual.id);
  if (!nova) return;
  atual = nova;
  atualizarBotaoEnviar();
  await desenharMensagens();       // também traz "entregue"/"lida" das mensagens enviadas
}

function desenharLista() {
  const filtro = $('#f-status').value;
  const loja = Number($('#f-loja').value) || null;
  const visiveis = conversas.filter((c) =>
    (!loja || c.loja_id === loja) &&
    (filtro === '' || (filtro === 'pendentes' ? PENDENTES.has(c.status) : c.status === filtro)));
  const variasLojas = new Set(conversas.map((c) => c.loja_id)).size > 1;
  $('#lista').innerHTML = visiveis.length ? visiveis.map((c) => `
    <li><button data-id="${c.id}" ${atual?.id === c.id ? 'aria-current="true"' : ''}>
      <span class="nome">${esc(nomeDe(c))}</span>
      <span class="hora">${c.ultima_msg_em ? hora(c.ultima_msg_em) : ''}</span>
      <span class="linha2">
        <span class="previa">${esc(c.previa)}</span>
        ${c.contato?.opt_out ? '<span class="tag critico">Saiu</span>' : ''}
        ${c.nao_lidas ? `<span class="nao-lidas" aria-label="${c.nao_lidas} não lidas">${c.nao_lidas}</span>` : ''}
      </span>
      <span class="linha2 nota">${esc(STATUS[c.status])}${variasLojas ? ` · ${esc(nomeLoja(c.loja_id))}` : ''}</span>
    </button></li>`).join('')
    : `<li class="vazio">${filtro === 'pendentes' ? 'Nenhuma conversa esperando resposta.' : 'Nenhuma conversa aqui.'}</li>`;
}

// ---------- Conversa ----------
async function abrir(id) {
  atual = conversas.find((c) => c.id === id);
  sugestaoAtual = null; usada = null;
  $('#sugestoes').innerHTML = '';
  $('#sugerir-msg').textContent = '';
  $('#copiar-msg').textContent = '';
  $('#texto').value = '';
  $('#chat-vazio').hidden = true;
  $('#chat').hidden = false;
  $('#atendimento').classList.add('com-chat');
  $('#chat-nome').textContent = nomeDe(atual);
  $('#chat-sub').textContent = [final4(atual.contato?.wa_id), nomeLoja(atual.loja_id)].filter(Boolean).join(' · ');
  $('#chat-status').value = atual.status;
  $('#aviso-modelo').hidden = true;          // redesenha os campos com a cliente nova
  atualizarBotaoEnviar();
  await desenharMensagens();
  desenharFicha();
  if (atual.nao_lidas) {
    fonte.marcarLida(atual.id).then(() => { atual.nao_lidas = 0; desenharLista(); }).catch(() => {});
  }
  desenharLista();
}

async function desenharMensagens() {
  const alvo = $('#mensagens');
  let msgs;
  try { msgs = await fonte.mensagens(atual.id); }
  catch (e) { alvo.innerHTML = `<div class="erro">${esc(e.message)}</div>`; return; }
  const noFim = alvo.scrollHeight - alvo.scrollTop - alvo.clientHeight < 40 || alvo.dataset.conversa !== String(atual.id);
  alvo.dataset.conversa = atual.id;
  let dia = '';
  alvo.innerHTML = msgs.map((m) => {
    const d = new Date(m.enviada_em).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
    const sep = d !== dia ? `<div class="dia-sep">${esc(d)}</div>` : '';
    dia = d;
    const quem = m.direcao === 'entrada' ? '' : (m.origem === 'app' ? 'pelo celular da loja · ' : 'pelo painel · ');
    const sit = m.status_envio ? ` <span class="situacao ${m.status_envio}">${SITUACAO[m.status_envio]}</span>` : '';
    const falha = m.status_envio === 'falhou'
      ? `<span class="falha">Não chegou${m.erro_envio ? `: ${esc(m.erro_envio)}` : ''}. Mande pelo celular da loja.</span>` : '';
    const midia = m.tipo === 'image' ? '📷 ' : m.tipo === 'video' ? '🎬 ' : '';
    return `${sep}<div class="msg-balao ${m.direcao}${m.status_envio === 'falhou' ? ' falhou' : ''}">${midia}${esc(m.texto ?? (midia ? '' : '[sem texto]'))}${falha}<span class="meta">${quem}${new Date(m.enviada_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}${sit}</span></div>`;
  }).join('') || '<div class="vazio">Sem mensagens.</div>';
  if (noFim) alvo.scrollTop = alvo.scrollHeight;
}

async function desenharFicha() {
  const f = $('#ficha');
  f.hidden = false;
  const c = atual.contato ?? {};
  const ultCli = atual.ultima_msg_cliente_em ? new Date(atual.ultima_msg_cliente_em) : null;
  const fecha = ultCli ? new Date(ultCli.getTime() + 86400000) : null;
  const janela = fecha && fecha > new Date()
    ? `Aberta até ${fecha.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
    : 'Fechada (pela API, só com mensagem modelo aprovada)';
  f.innerHTML = `
    <section>
      <h3>${esc(nomeDe(atual))}</h3>
      ${c.opt_out ? '<div class="alerta critico">Pediu para sair. Não mande oferta nem novidade.</div>' : ''}
      <dl>
        <dt>WhatsApp</dt><dd>${esc(final4(c.wa_id))}</dd>
        <dt>Cadastro no CRM</dt><dd class="nota">Ainda não ligado. A ligação só será feita quando a vendedora confirmar quem é a cliente.</dd>
        <dt>Janela de 24 h</dt><dd>${esc(janela)}</dd>
      </dl>
    </section>
    <section id="ficha-loja"><h3>${esc(nomeLoja(atual.loja_id))}</h3><p class="nota">Carregando…</p></section>`;
  const info = await fonte.infoLoja(atual.loja_id).catch(() => null);
  const campos = [['Endereço', info?.endereco], ['Horário', info?.horario], ['Troca', info?.politica_troca], ['Pagamento', info?.formas_pagamento], ['Entrega', info?.entrega]];
  $('#ficha-loja').innerHTML = `<h3>${esc(nomeLoja(atual.loja_id))}</h3>` + (info
    ? `<dl>${campos.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
    : '<p class="nota">Dados da loja ainda não cadastrados. A IA não vai citar horário nem endereço.</p>');
}

// ---------- Sugestões ----------
async function pedirSugestao() {
  const btn = $('#btn-sugerir');
  const conversaId = atual.id;
  btn.disabled = true;
  $('#sugerir-msg').textContent = 'Lendo a conversa e conferindo o estoque…';
  $('#sugestoes').innerHTML = '';
  try {
    const r = await fonte.sugerir(conversaId);
    if (atual?.id !== conversaId) return;           // trocou de conversa no meio
    sugestaoAtual = r;
    usada = null;
    $('#sugerir-msg').textContent = r.demo ? 'Modo demonstração: sugestões sem IA.' : '';
    $('#sugestoes').innerHTML =
      (r.alerta ? `<div class="alerta">${esc(r.alerta)}</div>` : '') +
      r.sugestoes.map((s, i) => `
        <div class="sugestao">
          <p>${esc(s.texto)}</p>
          <span class="motivo">${esc(s.motivo)}</span>
          <div class="acoes">
            <button class="btn-link" data-i="${i}" data-acao="copiar">Copiar</button>
            <button class="btn-link" data-i="${i}" data-acao="editar">Editar antes</button>
          </div>
        </div>`).join('');
  } catch (e) {
    $('#sugerir-msg').textContent = `Não foi possível sugerir: ${e.message}`;
  } finally { btn.disabled = false; }
}

async function copiar() {
  const texto = $('#texto').value.trim();
  if (!texto) { $('#copiar-msg').textContent = 'Nada para copiar.'; return; }
  try {
    await navigator.clipboard.writeText(texto);
    $('#copiar-msg').textContent = 'Copiado. Cole no WhatsApp da loja e envie por lá.';
  } catch {
    $('#texto').select();
    $('#copiar-msg').textContent = 'Selecionei o texto: use Ctrl+C para copiar.';
  }
  if (sugestaoAtual && usada != null) fonte.marcarUsada(sugestaoAtual.id, usada).catch(() => {});
}

iniciar().catch((e) => {
  document.body.insertAdjacentHTML('beforeend', `<div class="cartao erro">Erro ao abrir: ${esc(e.message)}</div>`);
});
