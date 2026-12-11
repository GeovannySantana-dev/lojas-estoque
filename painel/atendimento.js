// Tela das vendedoras: conversas do WhatsApp da loja + sugestões de resposta.
// A IA nunca envia: a vendedora copia, ajusta e manda pelo WhatsApp da loja.
// Sem config.js (ou com ?demo na URL) usa dados fictícios.
import { criarAtendimentoDemo } from './atendimento-demo.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS = {
  nova: 'Nova', aguardando_loja: 'Precisa de resposta', aguardando_cliente: 'Esperando a cliente',
  venda_feita: 'Venda feita', encerrada: 'Encerrada',
};
const PENDENTES = new Set(['nova', 'aguardando_loja']);
const INTERVALO = 15000;          // atualiza a lista a cada 15 s (só com a aba visível)

let fonte;
let lojas = [];
let conversas = [];
let atual = null;                 // conversa aberta
let sugestaoAtual = null;         // { id, sugestoes }
let usada = null;                 // índice da sugestão usada no texto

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
    const { criarAtendimentoSupabase } = await import('./atendimento-supabase.js');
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

  lojas = await fonte.lojas();
  if (papel === 'gestor' && lojas.length > 1) {
    $('#f-loja').hidden = false;
    $('#f-loja').insertAdjacentHTML('beforeend', lojas.map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join(''));
  }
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
  if (nova && nova.ultima_msg_em !== atual.ultima_msg_em) {
    atual = nova;
    await desenharMensagens();
  }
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
  $('#chat-nome').textContent = nomeDe(atual);
  $('#chat-sub').textContent = [final4(atual.contato?.wa_id), nomeLoja(atual.loja_id)].filter(Boolean).join(' · ');
  $('#chat-status').value = atual.status;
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
  let dia = '';
  alvo.innerHTML = msgs.map((m) => {
    const d = new Date(m.enviada_em).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
    const sep = d !== dia ? `<div class="dia-sep">${esc(d)}</div>` : '';
    dia = d;
    const quem = m.direcao === 'entrada' ? '' : (m.origem === 'app' ? 'pelo celular da loja · ' : 'pela API · ');
    return `${sep}<div class="msg-balao ${m.direcao}">${esc(m.texto ?? '[sem texto]')}<span class="meta">${quem}${new Date(m.enviada_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span></div>`;
  }).join('') || '<div class="vazio">Sem mensagens.</div>';
  alvo.scrollTop = alvo.scrollHeight;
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
