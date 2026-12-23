// Painel dos gestores. Sem build: abre direto no navegador.
// Sem config.js (ou com ?demo na URL) usa dados fictícios.
import { criarDemo } from './dados-demo.js?v=20261223a';
import { mostrarEntrada } from './acesso.js?v=20261223a';
import { desenharEquipe } from './equipe.js?v=20261223a';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtR = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtR0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const fmtN = new Intl.NumberFormat('pt-BR');
const reais = (v) => (v == null || Number.isNaN(v) ? '—' : fmtR.format(v));
const reais0 = (v) => (v == null || Number.isNaN(v) ? '—' : fmtR0.format(v));
const pct = (v, casas = 1) => (v == null || !Number.isFinite(v) ? '—' : `${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`);
const dataBR = (s) => (s ? new Date(s.length === 10 ? `${s}T12:00:00` : s).toLocaleDateString('pt-BR') : '—');
const isoDia = (d) => d.toISOString().slice(0, 10);
const diasAtras = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); return new Date(d.getTime() - n * 86400000); };
const num = (v) => (v == null ? null : Number(v));

let fonte;                 // camada de dados (demo ou Supabase)
const cache = {};          // resultados já lidos nesta sessão
let lojas = [];
let parametros = {};
let despesas = [];         // despesas de cada loja (só gestor)
let abaAtual = 'resumo';
let papelAtual = null;     // gestor vê tudo; gerente e vendedora, só a aba Clientes da própria loja
const abertos = new Set(); // grupos expandidos na aba Estoque
let compraEditando = null;

async function ler(chave, fn) {
  if (!(chave in cache)) cache[chave] = await fn();
  return cache[chave];
}

// ---------- Início ----------
// O PDV manda "EMPRESA - LOJA 01 - MATRIZ"; na tela basta "Loja 01 · Matriz".
function nomeCurto(nome) {
  const m = String(nome ?? '').match(/loja\s*\d+.*/i);
  return m ? m[0].toLocaleLowerCase('pt-BR').replace(/\s+-\s+/g, ' · ').replace(/(^|· )(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase('pt-BR')) : nome;
}

async function iniciar() {
  const demo = new URLSearchParams(location.search).has('demo');
  let config = null;
  if (!demo) {
    try { config = (await import('./config.js')).default; } catch { config = null; }
  }
  if (config) {
    const { criarSupabase } = await import('./dados-supabase.js?v=20261223a');
    fonte = criarSupabase(config);
  } else {
    fonte = criarDemo();
    $('#selo-demo').hidden = false;
  }

  const sessao = await fonte.sessao();
  if (!sessao || sessao.trocarSenha) return mostrarEntrada(fonte, sessao);
  $('#quem').textContent = sessao.nome;
  if (fonte.modo === 'real') $('#btn-sair').hidden = false;

  let papel;
  try { papel = await fonte.papel(); } catch (e) { return mostrarErroGeral(e); }
  if (!['gestor', 'gerente', 'vendedora'].includes(papel)) { $('#tela-negada').hidden = false; return; }
  papelAtual = papel;

  // Parâmetros e despesas são só dos gestores: para os demais o banco devolve vazio.
  [lojas, parametros, despesas] = await Promise.all([fonte.lojas(), fonte.parametros(), fonte.despesas()]);
  lojas = lojas.map((l) => ({ ...l, nome: nomeCurto(l.nome) }));
  $('#f-loja').insertAdjacentHTML('beforeend', lojas.map((l) => `<option value="${l.id}">${esc(l.nome)}</option>`).join(''));
  $('#painel').hidden = false;
  $('#cabeca').hidden = false;
  ligarEventos();
  if (papel !== 'gestor') {
    $$('.abas button').forEach((b) => { b.hidden = b.dataset.aba !== 'clientes'; });
    $('#painel').classList.add('sem-menu');
    trocarAba('clientes');
    return;
  }
  trocarAba('resumo');
  atualizarPendentes();
}

function mostrarErroGeral(e) {
  document.body.insertAdjacentHTML('beforeend', `<div class="cartao"><div class="erro">Erro ao ler o banco: ${esc(e.message)}</div></div>`);
}

function ligarEventos() {
  $$('.abas button').forEach((b) => b.addEventListener('click', () => trocarAba(b.dataset.aba)));
  ['#f-loja', '#f-periodo', '#f-situacao', '#f-meta', '#f-dia'].forEach((s) => $(s).addEventListener('change', desenhar));
  $('#f-busca').addEventListener('input', desenhar);
  $('#f-meta').addEventListener('input', desenhar);
  $('#btn-sair').addEventListener('click', async () => { await fonte.sair(); location.reload(); });
  window.addEventListener('resize', () => { if (abaAtual === 'resumo' || abaAtual === 'conferencia') desenhar(); });
}

function trocarAba(aba) {
  abaAtual = aba;
  $$('.abas button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.aba === aba)));
  $$('.aba').forEach((s) => { s.hidden = s.id !== `aba-${aba}`; });
  $$('.filtros [data-so]').forEach((l) => { l.hidden = !l.dataset.so.split(' ').includes(aba); });
  $('#f-loja').closest('label').hidden = aba === 'importacoes' || aba === 'equipe' || aba === 'margem'   // margem é do catálogo, não por loja
    || papelAtual !== 'gestor';                                                    // os demais só veem a própria loja
  $('.filtros').style.display = $$('.filtros label').some((l) => !l.hidden) ? '' : 'none';
  $('#f-busca').placeholder = aba === 'clientes' ? 'Nome ou telefone' : 'Produto, marca ou referência';
  desenhar();
}

const TITULOS = {
  resumo: 'Como estão as lojas', estoque: 'O que tem na prateleira', lucro: 'Quanto cada modelo rende',
  margem: 'Margem de cada produto', conferencia: 'O saldo bateu?', compras: 'Compras e custos de chegada', importacoes: 'Leituras do PDV',
  clientes: 'Quem chamar hoje', equipe: 'Equipe das lojas',
};

// No celular as tabelas viram cartões: cada célula leva o nome da sua coluna.
function rotularTabelas(el) {
  $$('table', el).forEach((t) => {
    const nomes = $$('thead th', t).map((th) => th.textContent.trim());
    $$('tbody tr', t).forEach((tr) => {
      let col = 0;
      [...tr.children].forEach((td) => {
        if (!td.hasAttribute('colspan')) td.dataset.rotulo = nomes[col] ?? '';
        col += Number(td.getAttribute('colspan') || 1);
      });
    });
  });
}

// manter: true guarda a rolagem das listas e tabelas (abrir uma linha, marcar "já chamei").
async function desenhar({ manter } = {}) {
  const alvo = $(`#aba-${abaAtual}`);
  const rolagem = manter === true ? $$('.tabela-wrap, .cl-lista', alvo).map((e) => e.scrollTop) : [];
  $('#cabeca h1').textContent = TITULOS[abaAtual];
  try {
    if (abaAtual === 'resumo') await desenharResumo(alvo);
    if (abaAtual === 'estoque') await desenharEstoque(alvo);
    if (abaAtual === 'lucro') await desenharLucro(alvo);
    if (abaAtual === 'margem') await desenharMargem(alvo);
    if (abaAtual === 'conferencia') await desenharConferencia(alvo);
    if (abaAtual === 'compras') await desenharCompras(alvo);
    if (abaAtual === 'importacoes') await desenharImportacoes(alvo);
    if (abaAtual === 'clientes') await desenharClientes(alvo);
    if (abaAtual === 'equipe') await desenharEquipe(alvo, { fonte, lojas, aoDesenhar: rotularTabelas });
    rotularTabelas(alvo);
    if (rolagem.length) $$('.tabela-wrap, .cl-lista', alvo).forEach((e, i) => { e.scrollTop = rolagem[i] ?? 0; });
  } catch (e) {
    alvo.innerHTML = `<div class="erro">Erro ao ler o banco: ${esc(e.message)}</div>`;
  }
}

const lojaFiltro = () => (($('#f-loja').value) ? Number($('#f-loja').value) : null);
const daLoja = (linhas) => { const l = lojaFiltro(); return l ? linhas.filter((x) => Number(x.loja_id) === l) : linhas; };
const despesaDe = (id) => despesas.find((d) => Number(d.loja_id) === Number(id));
// Despesas fixas de um período: cada dia leva fixas do mês ÷ dias daquele mês.
function fixasPeriodo(d, dias) {
  let t = 0;
  for (let i = 0; i < dias; i++) { const x = diasAtras(i); t += num(d.fixas_mes) / new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate(); }
  return t;
}
// Lucro real de um conjunto de vendas de uma loja, antes das despesas fixas.
const contribuicao = (d, receita, custo) => receita * (1 - num(d.variaveis_pct)) - custo * (1 + num(d.entrada_pct));
const nomeLoja = (id) => lojas.find((l) => Number(l.id) === Number(id))?.nome ?? `Loja ${id}`;

// ---------- Resumo ----------
async function desenharResumo(alvo) {
  const dias = Number($('#f-periodo').value);
  const desde = isoDia(diasAtras(dias - 1));
  const [lucro, giro] = await Promise.all([
    ler('lucro90', () => fonte.lucroDia(isoDia(diasAtras(89)))),
    ler('giro', () => fonte.giro()),
  ]);
  const linhas = daLoja(lucro).filter((r) => r.dia >= desde);
  const soma = (k) => linhas.reduce((t, r) => t + num(r[k] ?? 0), 0);
  const receita = soma('receita');
  const custo = soma('custo');
  const bruto = soma('lucro_bruto');
  const semCusto = soma('itens_sem_custo');

  const estoque = daLoja(giro);
  const pecas = estoque.reduce((t, r) => t + num(r.saldo), 0);
  const valorCusto = estoque.reduce((t, r) => t + (num(r.valor_custo) ?? 0), 0);
  const valorVenda = estoque.reduce((t, r) => t + num(r.valor_venda), 0);

  // Série diária com dias sem venda em zero
  const porDia = new Map();
  for (let i = dias - 1; i >= 0; i--) porDia.set(isoDia(diasAtras(i)), { dia: isoDia(diasAtras(i)), receita: 0, custo: 0, lucro: 0 });
  linhas.forEach((r) => { const d = porDia.get(r.dia); if (d) { d.receita += num(r.receita); d.custo += num(r.custo ?? 0); d.lucro += num(r.lucro_bruto); } });
  const serie = [...porDia.values()];

  const porLoja = lojas.filter((l) => !lojaFiltro() || Number(l.id) === lojaFiltro()).map((l) => {
    const ls = linhas.filter((r) => Number(r.loja_id) === Number(l.id));
    const rec = ls.reduce((t, r) => t + num(r.receita), 0);
    const lb = ls.reduce((t, r) => t + num(r.lucro_bruto), 0);
    const cus = ls.reduce((t, r) => t + num(r.custo ?? 0), 0);
    const d = despesaDe(l.id);
    const real = d ? contribuicao(d, rec, cus) - fixasPeriodo(d, dias) : null;
    return { nome: l.nome, receita: rec, lucro: lb, margem: rec ? lb / rec : null, despesas: real == null ? null : lb - real, real };
  });
  const faltaDespesa = porLoja.some((l) => l.real == null);
  const real = faltaDespesa ? null : porLoja.reduce((t, l) => t + l.real, 0);

  alvo.innerHTML = `
    <div class="blocos">
      ${bloco('Receita', reais0(receita), `${dias} dias`)}
      ${bloco('Lucro bruto', reais0(bruto), `receita − custo de chegada`)}
      ${bloco('Margem bruta', pct(receita ? bruto / receita : null), '')}
      ${bloco('Lucro real', reais0(real), faltaDespesa ? 'falta cadastrar as despesas de alguma loja' : `${pct(receita ? real / receita : null)} da receita, depois de impostos, cartão, ICMS/frete e despesas fixas`, { destaque: true })}
    </div>
    ${semCusto ? `<p class="erro">${fmtN.format(semCusto)} ${semCusto === 1 ? 'item vendido está' : 'itens vendidos estão'} sem custo de chegada (peça sem compra registrada). O lucro desses itens aparece igual à receita: confira as compras.</p>` : ''}
    <div class="lado">
    <div class="painel-caixa">
      <div class="caixa-topo">
        <h3>Lucro bruto por dia</h3>
        <button class="btn-link" id="ver-tabela">Ver como tabela</button>
      </div>
      <div id="grafico-wrap"></div>
      <div id="tabela-dias" hidden></div>
    </div>
    <div class="pilha">
      <div class="painel-caixa" id="g-receita-loja">
        <h3>Receita por loja</h3>
        ${barrasH(porLoja, { valor: (l) => l.receita, nome: (l) => l.nome, rotulo: (l) => reais0(l.receita), aria: 'Receita por loja' })}
      </div>
      <div class="painel-caixa" id="g-real-loja">
        <h3>Lucro real por loja</h3>
        ${barrasH(porLoja.filter((l) => l.real != null), { valor: (l) => l.real, nome: (l) => l.nome,
          rotulo: (l) => `${reais0(l.real)}<small>${pct(l.receita ? l.real / l.receita : null)} da receita</small>`, aria: 'Lucro real por loja' })}
      </div>
    </div>
    </div>
    <div class="lado">
    <div class="painel-caixa">
      <h3>Por loja</h3>
      <div class="tabela-wrap"><table>
        <thead><tr><th>Loja</th><th class="n">Receita</th><th class="n">Lucro bruto</th><th class="n">Margem</th><th class="n">Despesas</th><th class="n">Lucro real</th><th class="n">% real</th></tr></thead>
        <tbody>${porLoja.map((l) => `<tr><td>${esc(l.nome)}</td><td class="n">${reais0(l.receita)}</td><td class="n">${reais0(l.lucro)}</td><td class="n">${pct(l.margem)}</td>
          <td class="n">${reais0(l.despesas)}</td><td class="n">${l.real != null && l.real < 0 ? `<span class="baixa">${reais0(l.real)}</span>` : reais0(l.real)}</td>
          <td class="n">${pct(l.receita && l.real != null ? l.real / l.receita : null)}</td></tr>`).join('')}</tbody>
      </table></div>
      ${explica(`Despesas = impostos e cartão sobre a venda, ICMS e frete sobre o custo, e a parte das despesas fixas (aluguel, salários…) dos dias do período. Origem dos valores: ${esc(despesas[0]?.referencia ?? 'não cadastrada')}.`)}
    </div>
    <div class="blocos pilha">
      ${bloco('Peças em estoque', fmtN.format(pecas), estoque[0] ? `saldo do PDV em ${dataBR(estoque[0].saldo_em)}` : 'sem saldo importado')}
      ${bloco('Estoque a custo', reais0(valorCusto), 'custo de chegada')}
      ${bloco('Estoque a preço de venda', reais0(valorVenda), valorCusto ? `${(valorVenda / valorCusto).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}× o custo` : '')}
    </div>
    </div>`;

  graficoBarras($('#grafico-wrap'), serie, { altura: 320 });
  const dicaLoja = (l) => `<b>${esc(l.nome)}</b>
    <div class="l"><span>Receita</span><span>${reais0(l.receita)}</span></div>
    <div class="l"><span>Lucro bruto</span><span>${reais0(l.lucro)}</span></div>
    <div class="l"><span>Despesas</span><span>${reais0(l.despesas)}</span></div>
    <div class="l"><span>Lucro real</span><span>${reais0(l.real)}</span></div>`;
  ligarDicaH($('#g-receita-loja'), porLoja, dicaLoja);
  ligarDicaH($('#g-real-loja'), porLoja.filter((l) => l.real != null), dicaLoja);
  $('#tabela-dias').innerHTML = `<div class="tabela-wrap"><table>
    <thead><tr><th>Dia</th><th class="n">Receita</th><th class="n">Custo</th><th class="n">Lucro bruto</th><th class="n">Margem</th></tr></thead>
    <tbody>${serie.slice().reverse().map((d) => `<tr><td>${dataBR(d.dia)}</td><td class="n">${reais(d.receita)}</td><td class="n">${reais(d.custo)}</td><td class="n">${reais(d.lucro)}</td><td class="n">${pct(d.receita ? d.lucro / d.receita : null)}</td></tr>`).join('')}</tbody></table></div>`;
  $('#ver-tabela').addEventListener('click', (ev) => {
    const t = $('#tabela-dias'); const g = $('#grafico-wrap');
    t.hidden = !t.hidden; g.hidden = !t.hidden;
    ev.target.textContent = t.hidden ? 'Ver como tabela' : 'Ver como gráfico';
  });
}

function bloco(rotulo, valor, det, { destaque = false, neg = false } = {}) {
  return `<div class="bloco${destaque ? ' destaque' : ''}"><div class="rotulo">${esc(rotulo)}</div><div class="valor${neg ? ' neg' : ''}">${valor}</div>${det ? `<div class="det">${esc(det)}</div>` : ''}</div>`;
}
const explica = (texto) => `<details class="explica"><summary>Como é calculado</summary><p>${texto}</p></details>`;

// Barras deitadas (uma série, sem legenda): nome | barra a partir do zero | valor.
function barrasH(itens, { valor, nome, rotulo, aria }) {
  if (!itens.length) return '<div class="vazio">Sem dados no período.</div>';
  const vs = itens.map(valor);
  const max = Math.max(0, ...vs); const min = Math.min(0, ...vs);
  const faixa = (max - min) || 1;
  const zero = (-min / faixa) * 100;
  return `<div class="barras-h" role="list" aria-label="${esc(aria)}">${itens.map((it, i) => {
    const v = vs[i]; const larg = (Math.abs(v) / faixa) * 100;
    const esq = v >= 0 ? zero : zero - larg;
    return `<div class="bh" role="listitem" data-i="${i}">
      <span class="bh-nome" title="${esc(nome(it))}">${esc(nome(it))}</span>
      <span class="bh-trilha">${min < 0 ? `<span class="bh-zero" style="left:${zero}%"></span>` : ''}<span class="bh-barra${v < 0 ? ' neg' : ''}" style="left:${esq}%;width:${larg}%"></span></span>
      <span class="bh-valor">${rotulo(it)}</span></div>`;
  }).join('')}</div>`;
}
function ligarDicaH(wrap, itens, dica) {
  const el = $('#dica');
  $$('.bh', wrap).forEach((b) => {
    const mostrar = (ev) => {
      el.innerHTML = dica(itens[Number(b.dataset.i)]); el.hidden = false;
      el.style.left = `${Math.min(ev.clientX + 14, window.innerWidth - el.offsetWidth - 8)}px`;
      el.style.top = `${ev.clientY + 14}px`;
    };
    b.addEventListener('pointermove', mostrar);
    b.addEventListener('pointerdown', mostrar);
    b.addEventListener('pointerleave', () => { el.hidden = true; });
  });
}

// Colunas de uma série só (sem legenda); dica ao passar o mouse ou tocar.
function graficoBarras(wrap, serie, { valor = (d) => d.lucro, dica = dicaDia, aria = 'Lucro bruto por dia', moeda = true, altura = 240 } = {}) {
  serie = serie.map((d) => ({ ...d, v: valor(d) }));
  const L = Math.max(wrap.clientWidth || 600, 320);
  const A = altura;
  const m = { e: 64, d: 8, t: 10, b: 24 };
  const w = L - m.e - m.d; const h = A - m.t - m.b;
  const max = Math.max(0, ...serie.map((d) => d.v));
  const min = Math.min(0, ...serie.map((d) => d.v));
  const passo = passoBonito((max - min) / 4 || 1);
  const topo = Math.ceil(max / passo) * passo || passo;
  const base = Math.floor(min / passo) * passo;
  const y = (v) => m.t + h - ((v - base) / (topo - base)) * h;
  const largura = w / serie.length;
  const bw = Math.min(44, Math.max(2, largura - 2)); // 2px de respiro entre barras; poucas colunas não viram blocos
  const r = Math.min(4, bw / 2);
  const marcas = [];
  for (let v = base; v <= topo + 1e-9; v += passo) marcas.push(v);
  const cadaRotulo = Math.ceil(serie.length / Math.max(2, Math.floor(w / 70)));

  const barras = serie.map((d, i) => {
    const x = m.e + i * largura + (largura - bw) / 2;
    const y0 = y(0); const y1 = y(d.v);
    if (d.v === 0) return '';
    if (d.v > 0) {
      const alt = y0 - y1; const rr = Math.min(r, alt);
      return `<path class="barra" data-i="${i}" d="M${x},${y0} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + bw - rr} Q${x + bw},${y1} ${x + bw},${y1 + rr} V${y0} Z"/>`;
    }
    const alt = y1 - y0; const rr = Math.min(r, alt);
    return `<path class="barra neg" data-i="${i}" d="M${x},${y0} V${y1 - rr} Q${x},${y1} ${x + rr},${y1} H${x + bw - rr} Q${x + bw},${y1} ${x + bw},${y1 - rr} V${y0} Z"/>`;
  }).join('');

  wrap.innerHTML = `<svg class="grafico" style="height:${A}px" viewBox="0 0 ${L} ${A}" role="img" aria-label="${esc(aria)}">
    ${marcas.map((v) => `<line class="${v === 0 ? 'linha-zero' : 'linha-grade'}" x1="${m.e}" x2="${L - m.d}" y1="${y(v)}" y2="${y(v)}"/>
      <text class="eixo" x="${m.e - 8}" y="${y(v) + 4}" text-anchor="end">${moeda ? compacto(v) : fmtN.format(v)}</text>`).join('')}
    ${serie.map((d, i) => (i % cadaRotulo === 0 ? `<text class="eixo" x="${m.e + i * largura + largura / 2}" y="${A - 6}" text-anchor="middle">${d.dia.slice(8, 10)}/${d.dia.slice(5, 7)}</text>` : '')).join('')}
    ${barras}
    ${serie.map((d, i) => `<rect class="alvo" data-i="${i}" x="${m.e + i * largura}" y="${m.t}" width="${largura}" height="${h}"/>`).join('')}
  </svg>`;

  const el = $('#dica');
  $$('.alvo', wrap).forEach((alvo) => {
    const mostrar = (ev) => {
      const d = serie[Number(alvo.dataset.i)];
      $$('.barra', wrap).forEach((b) => b.classList.toggle('ativa', b.dataset.i === alvo.dataset.i));
      el.innerHTML = dica(d);
      el.hidden = false;
      const x = Math.min(ev.clientX + 14, window.innerWidth - el.offsetWidth - 8);
      el.style.left = `${x}px`; el.style.top = `${ev.clientY + 14}px`;
    };
    alvo.addEventListener('pointermove', mostrar);
    alvo.addEventListener('pointerdown', mostrar);
    alvo.addEventListener('pointerleave', () => { el.hidden = true; $$('.barra', wrap).forEach((b) => b.classList.remove('ativa')); });
  });
}

function dicaDia(d) {
  return `<b>${dataBR(d.dia)}</b>
    <div class="l"><span>Receita</span><span>${reais(d.receita)}</span></div>
    <div class="l"><span>Custo</span><span>${reais(d.custo)}</span></div>
    <div class="l"><span>Lucro bruto</span><span>${reais(d.lucro)}</span></div>
    <div class="l"><span>Margem</span><span>${pct(d.receita ? d.lucro / d.receita : null)}</span></div>`;
}

function passoBonito(bruto) {
  const p = 10 ** Math.floor(Math.log10(bruto));
  const f = bruto / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function compacto(v) {
  if (Math.abs(v) >= 1000) return `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  return `R$ ${v.toLocaleString('pt-BR')}`;
}

// ---------- Estoque e giro ----------
function situacao(g) {
  const parado = g.saldo > 0 && (!g.ultima || (Date.now() - new Date(g.ultima)) / 86400000 > 60);
  if (parado) return { chave: 'parado', html: '<span class="tag critico">● Parado</span>' };
  if (g.saldo > 0 && g.cobertura != null && g.cobertura < 15) return { chave: 'acabando', html: '<span class="tag atencao">▲ Acabando</span>' };
  if (g.saldo > 0 && g.cobertura != null && g.cobertura > 120) return { chave: 'excesso', html: '<span class="tag atencao">◆ Excesso</span>' };
  if (g.saldo <= 0) return { chave: 'zerado', html: '<span class="tag atencao">Zerado</span>' };
  return { chave: 'ok', html: '<span class="tag bom">✓ Normal</span>' };
}

function filtraBusca(linhas) {
  const b = $('#f-busca').value.trim().toLowerCase();
  if (!b) return linhas;
  return linhas.filter((r) => `${r.descricao} ${r.marca} ${r.referencia_use} ${r.fornecedor}`.toLowerCase().includes(b));
}

async function desenharEstoque(alvo) {
  const giro = filtraBusca(daLoja(await ler('giro', () => fonte.giro())));
  const grupos = new Map();
  giro.forEach((r) => {
    const k = `${r.produto_id}|${r.loja_id}`;
    const g = grupos.get(k) || { k, descricao: r.descricao, referencia: r.referencia_use, marca: r.marca, loja_id: r.loja_id,
      saldo: 0, v30: 0, v90: 0, ultima: null, valorCusto: 0, valorVenda: 0, skus: [] };
    g.saldo += num(r.saldo); g.v30 += num(r.vendidos_30d); g.v90 += num(r.vendidos_90d);
    if (r.ultima_venda && (!g.ultima || r.ultima_venda > g.ultima)) g.ultima = r.ultima_venda;
    g.valorCusto += num(r.valor_custo) ?? 0; g.valorVenda += num(r.valor_venda);
    g.skus.push(r);
    grupos.set(k, g);
  });
  let lista = [...grupos.values()].map((g) => ({ ...g, cobertura: g.v30 > 0 ? Math.round(g.saldo / (g.v30 / 30)) : null }));
  lista.forEach((g) => { g.sit = situacao(g); });
  const NOME_SIT = { parado: '● Parado', acabando: '▲ Acabando', excesso: '◆ Excesso', ok: '✓ Normal', zerado: 'Zerado' };
  const porSit = ['ok', 'acabando', 'excesso', 'parado'].map((k) => {
    const gs = lista.filter((g) => g.sit.chave === k);
    return { k, nome: NOME_SIT[k], produtos: gs.length, pecas: gs.reduce((t, g) => t + g.saldo, 0), custo: gs.reduce((t, g) => t + g.valorCusto, 0) };
  }).filter((d) => d.produtos);
  const filtro = $('#f-situacao').value;
  if (filtro) lista = lista.filter((g) => g.sit.chave === filtro);
  lista.sort((a, b) => b.valorCusto - a.valorCusto);

  const parados = lista.filter((g) => g.sit.chave === 'parado');
  alvo.innerHTML = `
    <div class="lado inverso">
    <div class="blocos pilha">
      ${bloco('Peças', fmtN.format(lista.reduce((t, g) => t + g.saldo, 0)), `${lista.length} produtos por loja`)}
      ${bloco('Valor a custo', reais0(lista.reduce((t, g) => t + g.valorCusto, 0)), '')}
      ${bloco('Parado há 60+ dias', reais0(parados.reduce((t, g) => t + g.valorCusto, 0)), `${parados.length} ${parados.length === 1 ? 'produto' : 'produtos'}, a custo`)}
    </div>
    <div class="painel-caixa" id="g-sit">
      <h3>Dinheiro parado na prateleira</h3>
      <p class="nota">Valor a custo do estoque em cada situação.</p>
      ${barrasH(porSit, { valor: (d) => d.custo, nome: (d) => d.nome, rotulo: (d) => `${reais0(d.custo)}<small>${fmtN.format(d.pecas)} peças</small>`, aria: 'Valor a custo por situação' })}
    </div>
    </div>
    <div class="painel-caixa">
      <h3>Produto a produto</h3>
      <p class="nota">Toque numa linha para ver tamanhos e cores.</p>
      ${explica('Saldo vem do PDV (última foto diária). Cobertura = quantos dias o saldo dura no ritmo de venda dos últimos 30 dias. Parado = 60 dias ou mais sem venda; acabando = menos de 15 dias de cobertura; excesso = mais de 120 dias.')}
      ${lista.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Produto</th><th>Marca</th><th>Loja</th><th class="n">Saldo</th><th class="n">Vendidas 30d</th><th class="n">Cobertura</th><th>Última venda</th><th class="n">Valor a custo</th><th>Situação</th></tr></thead>
        <tbody>${lista.map((g) => `
          <tr class="grupo" data-k="${esc(g.k)}" tabindex="0" aria-expanded="${abertos.has(g.k)}">
            <td>${esc(g.descricao)} <span class="nota">${esc(g.referencia)}</span></td><td>${esc(g.marca)}</td><td>${esc(nomeLoja(g.loja_id))}</td>
            <td class="n">${fmtN.format(g.saldo)}</td><td class="n">${fmtN.format(g.v30)}</td>
            <td class="n">${g.cobertura == null ? '—' : `${fmtN.format(g.cobertura)} dias`}</td>
            <td>${dataBR(g.ultima)}</td><td class="n">${reais0(g.valorCusto)}</td><td>${g.sit.html}</td>
          </tr>
          ${abertos.has(g.k) ? g.skus.map((s) => `<tr class="detalhe"><td colspan="3">${esc(s.tamanho)} · ${esc(s.cor)}</td>
            <td class="n">${fmtN.format(num(s.saldo))}</td><td class="n">${fmtN.format(num(s.vendidos_30d))}</td>
            <td class="n">${s.cobertura_dias == null ? '—' : `${fmtN.format(num(s.cobertura_dias))} dias`}</td>
            <td>${dataBR(s.ultima_venda)}</td><td class="n">${reais0(num(s.valor_custo))}</td><td></td></tr>`).join('') : ''}`).join('')}
        </tbody></table></div>` : '<div class="vazio">Nenhum produto com esse filtro. Sem saldo importado do PDV ainda?</div>'}
    </div>`;
  ligarDicaH($('#g-sit'), porSit, (d) => `<b>${d.nome}</b>
    <div class="l"><span>Valor a custo</span><span>${reais0(d.custo)}</span></div>
    <div class="l"><span>Peças</span><span>${fmtN.format(d.pecas)}</span></div>
    <div class="l"><span>Produtos por loja</span><span>${fmtN.format(d.produtos)}</span></div>`);
  $$('tr.grupo', alvo).forEach((tr) => {
    const alternar = () => { abertos.has(tr.dataset.k) ? abertos.delete(tr.dataset.k) : abertos.add(tr.dataset.k); desenhar({ manter: true }); };
    tr.addEventListener('click', alternar);
    tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); alternar(); } });
  });
}

// ---------- Lucro por produto ----------
const NOME_DIAG = { estrela: '★ Estrela', volume: '↻ Volume', nicho: '◆ Nicho', rever: '▲ Rever', prejuizo: '✕ Prejuízo', sem: 'Sem custo' };
const SIGNIFICADO = {
  estrela: 'Vende bem e rende bem: não deixe faltar.',
  volume: 'Rende pouco, mas vende muito: paga as contas pelo volume.',
  nicho: 'Vende pouco, mas cada venda rende: quantidade controlada.',
  rever: 'Vende pouco e rende pouco: rever preço, compra ou fornecedor.',
  prejuizo: 'No preço praticado, não paga a parte dela das despesas.',
  sem: 'Sem custo registrado: não dá para calcular.',
};
function diagnostico(lucro, giroMes) {
  if (lucro == null) return { chave: 'sem', nome: 'Sem custo', html: '<span class="tag atencao">sem custo</span>' };
  const bom = (parametros.lucro_bom_pct ?? 15) / 100;
  const alto = parametros.giro_alto_mes ?? 1;
  if (lucro < 0) return { chave: 'prejuizo', nome: 'Prejuízo', html: '<span class="tag critico">✕ Prejuízo</span>' };
  if (giroMes >= alto) {
    return lucro >= bom ? { chave: 'estrela', nome: 'Estrela', html: '<span class="tag bom">★ Estrela</span>' }
      : { chave: 'volume', nome: 'Volume', html: '<span class="tag">↻ Volume</span>' };
  }
  return lucro >= bom ? { chave: 'nicho', nome: 'Nicho', html: '<span class="tag bom">◆ Nicho</span>' }
    : { chave: 'rever', nome: 'Rever', html: '<span class="tag atencao">▲ Rever</span>' };
}

async function desenharLucro(alvo) {
  const dias = Number($('#f-periodo').value);
  const desde = isoDia(diasAtras(dias - 1));
  const chave = `lucroProduto${dias}`;
  if (!(chave in cache)) alvo.innerHTML = '<div class="painel-caixa"><div class="vazio">Calculando o lucro de cada modelo…</div></div>';
  const todas = await ler(chave, () => fonte.lucroProduto(desde));
  const linhas = filtraBusca(daLoja(todas).filter((r) => r.dia >= desde));
  const grupos = new Map();
  const lojasSemDespesa = new Set();
  for (const r of linhas) {
    const d = despesaDe(r.loja_id);
    if (!d) { lojasSemDespesa.add(nomeLoja(r.loja_id)); continue; }
    const g = grupos.get(r.produto_id) || { descricao: r.descricao, referencia_use: r.referencia_use, pecas: 0, receita: 0, custo: 0, real: 0, semCusto: 0 };
    const rec = num(r.receita); const cus = num(r.custo ?? 0);
    g.pecas += num(r.pecas); g.receita += rec; g.custo += cus; g.semCusto += num(r.itens_sem_custo);
    g.real += contribuicao(d, rec, cus) - rec * num(d.fixas_pct);
    grupos.set(r.produto_id, g);
  }
  const meses = dias / 30.44;
  const lista = [...grupos.values()].filter((g) => g.receita > 0 && g.pecas > 0).map((g) => {
    const lucro = g.semCusto ? null : g.real / g.receita;
    return { ...g, preco: g.receita / g.pecas, custoPeca: g.custo / g.pecas, lucro, giro: g.pecas / meses, diag: diagnostico(lucro, g.pecas / meses) };
  }).sort((a, b) => a.real - b.real);

  const receita = lista.reduce((t, g) => t + g.receita, 0);
  const real = lista.reduce((t, g) => t + g.real, 0);
  const porDiag = ['estrela', 'volume', 'nicho', 'rever', 'prejuizo', 'sem'].map((k) => {
    const gs = lista.filter((g) => g.diag.chave === k);
    return { k, nome: gs[0]?.diag.html ?? diagnostico(k === 'sem' ? null : -1, 0).html, modelos: gs.length, receita: gs.reduce((t, g) => t + g.receita, 0) };
  }).filter((d) => d.modelos);
  const prejuizo = porDiag.find((d) => d.k === 'prejuizo');
  const piores = lista.slice(0, 8).filter((g) => g.real < 0);

  alvo.innerHTML = `
    <div class="blocos">
      ${bloco('Receita', reais0(receita), `${dias} dias, ${fmtN.format(lista.length)} modelos`)}
      ${bloco('Lucro real', reais0(real), `${pct(receita ? real / receita : null)} da receita`, { destaque: true })}
      ${bloco('Vendido em prejuízo', reais0(prejuizo?.receita ?? 0), `${pct(receita ? (prejuizo?.receita ?? 0) / receita : null)} da receita, ${fmtN.format(prejuizo?.modelos ?? 0)} modelos`)}
    </div>
    ${lojasSemDespesa.size ? `<p class="erro">Sem despesas cadastradas, fora da conta: ${esc([...lojasSemDespesa].join(', '))}.</p>` : ''}
    <div class="duas">
      <div class="painel-caixa" id="g-diag">
        <h3>Onde está a receita</h3>
        <p class="nota">Receita do período por diagnóstico do modelo.</p>
        ${barrasH(porDiag, { valor: (d) => d.receita, nome: (d) => NOME_DIAG[d.k], rotulo: (d) => `${reais0(d.receita)}<small>${fmtN.format(d.modelos)} modelos</small>`, aria: 'Receita por diagnóstico' })}
      </div>
      <div class="painel-caixa" id="g-perdem">
        <h3>Os que mais perderam</h3>
        <p class="nota">Lucro real dos 8 modelos com o pior resultado.</p>
        ${barrasH(piores, { valor: (g) => g.real, nome: (g) => g.descricao, rotulo: (g) => reais0(g.real), aria: 'Modelos que mais perderam' })}
      </div>
    </div>
    <div class="painel-caixa">
      <h3>Diagnóstico</h3>
      <div class="tabela-wrap"><table>
        <thead><tr><th>Diagnóstico</th><th class="n">Modelos</th><th class="n">Receita</th><th class="n">% da receita</th><th>O que fazer</th></tr></thead>
        <tbody>${porDiag.map((d) => `<tr><td>${d.nome}</td><td class="n">${fmtN.format(d.modelos)}</td><td class="n">${reais0(d.receita)}</td>
          <td class="n">${pct(receita ? d.receita / receita : null)}</td><td>${esc(SIGNIFICADO[d.k])}</td></tr>`).join('')}</tbody>
      </table></div>
    </div>
    <div class="painel-caixa">
      <h3>Modelo a modelo</h3>
      <p class="nota">Os que mais perdem primeiro.</p>
      ${explica(`Lucro real = venda − impostos e cartão − custo da peça com ICMS e frete − a parte das despesas fixas da loja (% do faturamento). Custo = o da peça no dia da venda. Giro alto a partir de ${fmtN.format(parametros.giro_alto_mes ?? 1)} peça por mês; lucro bom a partir de ${fmtN.format(parametros.lucro_bom_pct ?? 15)}%. Aqui as despesas fixas entram como % do faturamento previsto do ano (como na planilha); no Resumo entram em reais por dia, por isso o total pode ser diferente.`)}
      ${lista.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Produto</th><th class="n">Peças</th><th class="n">Preço médio</th><th class="n">Custo/peça</th><th class="n">Lucro real</th><th class="n">% real</th><th class="n">Peças/mês</th><th>Diagnóstico</th></tr></thead>
        <tbody>${lista.map((g) => `<tr>
          <td>${esc(g.descricao)} <span class="nota">${esc(g.referencia_use)}</span></td>
          <td class="n">${fmtN.format(g.pecas)}</td><td class="n">${reais(g.preco)}</td><td class="n">${g.semCusto ? '—' : reais(g.custoPeca)}</td>
          <td class="n">${g.real < 0 ? `<span class="baixa">${reais(g.real)}</span>` : reais(g.real)}</td>
          <td class="n">${pct(g.lucro)}</td><td class="n">${g.giro.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</td><td>${g.diag.html}</td>
        </tr>`).join('')}</tbody></table></div>` : '<div class="vazio">Nenhuma venda no período.</div>'}
    </div>`;
  ligarDicaH($('#g-diag'), porDiag, (d) => `<b>${NOME_DIAG[d.k]}</b>
    <div class="l"><span>Receita</span><span>${reais0(d.receita)}</span></div>
    <div class="l"><span>% da receita</span><span>${pct(receita ? d.receita / receita : null)}</span></div>
    <div class="l"><span>Modelos</span><span>${fmtN.format(d.modelos)}</span></div>`);
  ligarDicaH($('#g-perdem'), piores, (g) => `<b>${esc(g.descricao)}</b>
    <div class="l"><span>Peças</span><span>${fmtN.format(g.pecas)}</span></div>
    <div class="l"><span>Preço médio</span><span>${reais(g.preco)}</span></div>
    <div class="l"><span>Custo/peça</span><span>${g.semCusto ? '—' : reais(g.custoPeca)}</span></div>
    <div class="l"><span>Lucro real</span><span>${reais(g.real)}</span></div>`);
}

// ---------- Margem por produto ----------
async function desenharMargem(alvo) {
  const linhas = filtraBusca(await ler('margem', () => fonte.margemSku()));
  const meta = Number($('#f-meta').value || 0) / 100;
  const grupos = new Map();
  linhas.forEach((r) => {
    const k = r.produto_id ?? r.descricao;
    const g = grupos.get(k) || { descricao: r.descricao, referencia: r.referencia_use, marca: r.marca, fornecedor: r.fornecedor, precos: [], custos: [] };
    g.precos.push(num(r.preco_venda));
    if (r.custo_medio != null) g.custos.push(num(r.custo_medio));
    grupos.set(k, g);
  });
  const media = (a) => (a.length ? a.reduce((t, v) => t + v, 0) / a.length : null);
  const lista = [...grupos.values()].map((g) => {
    const preco = media(g.precos.filter((p) => p != null));
    const custo = media(g.custos);
    return { ...g, preco, custo, markup: custo ? preco / custo : null, margem: custo && preco ? (preco - custo) / preco : null,
      faixa: Math.min(...g.precos) !== Math.max(...g.precos) };
  }).sort((a, b) => (a.margem ?? -1) - (b.margem ?? -1));
  const abaixo = lista.filter((g) => g.margem != null && g.margem < meta);
  const semCusto = lista.filter((g) => g.margem == null);
  const comMargem = lista.filter((g) => g.margem != null);

  alvo.innerHTML = `
    <div class="blocos">
      ${bloco('Margem média', pct(media(comMargem.map((g) => g.margem))), 'média simples dos produtos')}
      ${bloco('Abaixo da meta', fmtN.format(abaixo.length), `meta de ${pct(meta, 0)}`)}
      ${bloco('Sem custo', fmtN.format(semCusto.length), 'sem compra registrada')}
    </div>
    <div class="painel-caixa">
      <p class="nota">Custo de chegada = preço na nota + frete, impostos de entrada e outras despesas da compra, rateados pelo valor. Margem = (preço − custo) ÷ preço. Os piores primeiro.</p>
      ${lista.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Produto</th><th>Marca</th><th>Fornecedor</th><th class="n">Preço de venda</th><th class="n">Custo de chegada</th><th class="n">Markup</th><th class="n">Margem</th></tr></thead>
        <tbody>${lista.map((g) => `<tr>
          <td>${esc(g.descricao)} <span class="nota">${esc(g.referencia)}</span></td><td>${esc(g.marca)}</td><td>${esc(g.fornecedor)}</td>
          <td class="n">${g.faixa ? 'média ' : ''}${reais(g.preco)}</td><td class="n">${reais(g.custo)}</td>
          <td class="n">${g.markup == null ? '—' : `${g.markup.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}×`}</td>
          <td class="n">${g.margem == null ? '<span class="tag atencao">sem custo</span>' : g.margem < meta ? `<span class="baixa">▼ ${pct(g.margem)}</span>` : pct(g.margem)}</td>
        </tr>`).join('')}</tbody></table></div>` : '<div class="vazio">Nenhum produto. O cadastro vem do PDV.</div>'}
    </div>`;
}

// ---------- Compras ----------
async function atualizarPendentes() {
  const compras = await ler('compras', () => fonte.compras());
  const n = compras.filter((c) => !c.custos_conferidos).length;
  $('#pend').hidden = !n; $('#pend').textContent = n;
}

async function desenharCompras(alvo) {
  const compras = daLoja(await ler('compras', () => fonte.compras()))
    .slice().sort((a, b) => Number(a.custos_conferidos) - Number(b.custos_conferidos) || b.data_entrada.localeCompare(a.data_entrada));
  const pendentes = compras.filter((c) => !c.custos_conferidos);

  alvo.innerHTML = `
    <div class="painel-caixa">
      <p class="nota">A entrada é feita no PDV: loja, nota, fornecedor e valor dos produtos chegam de lá e não mudam aqui.
      Os gestores só completam o que o PDV não tem: frete, impostos de entrada (antecipação de ICMS/DIFAL) e outras despesas.
      ${pendentes.length ? `<strong>${pendentes.length} ${pendentes.length === 1 ? 'compra aguarda' : 'compras aguardam'} conferência.</strong>` : ''}</p>
      ${compras.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Entrada</th><th>Nota (PDV)</th><th>Fornecedor</th><th>Loja</th><th class="n">Peças</th><th class="n">Produtos</th><th class="n">Frete + impostos + outras</th><th class="n">Acréscimo</th><th>Custos</th><th></th></tr></thead>
        <tbody>${compras.map((c) => linhaCompra(c)).join('')}</tbody></table></div>` : '<div class="vazio">Nenhuma compra importada do PDV ainda.</div>'}
    </div>`;

  $$('[data-editar]', alvo).forEach((b) => b.addEventListener('click', () => { compraEditando = Number(b.dataset.editar); desenhar(); }));
  const form = $('#form-custos', alvo);
  if (form) ligarFormCustos(form, compras.find((c) => Number(c.id) === compraEditando));
}

function linhaCompra(c) {
  const extras = num(c.frete) + num(c.impostos_entrada) + num(c.outras_despesas);
  const linha = `<tr class="${c.custos_conferidos ? '' : 'pendente'}">
    <td>${dataBR(c.data_entrada)}</td><td>${esc(c.documento_use)}</td><td>${esc(c.fornecedor ?? '—')} ${c.uf ? `<span class="nota">${esc(c.uf)}</span>` : ''}</td>
    <td>${esc(c.loja ?? nomeLoja(c.loja_id))}</td><td class="n">${fmtN.format(num(c.pecas))}</td><td class="n">${reais(num(c.valor_produtos))}</td>
    <td class="n">${reais(extras)}</td><td class="n">${pct(num(c.acrescimo_pct))}</td>
    <td>${c.custos_conferidos ? '<span class="tag bom">✓ Conferidos</span>' : '<span class="tag atencao">▲ Pendentes</span>'}</td>
    <td><button class="btn-link" data-editar="${c.id}">${c.custos_conferidos ? 'Editar' : 'Completar custos'}</button></td></tr>`;
  if (Number(c.id) !== compraEditando) return linha;
  return `${linha}<tr class="detalhe"><td colspan="10">
    <form id="form-custos" class="form-custos">
      <label>Frete (R$)<input name="frete" type="number" min="0" step="0.01" value="${num(c.frete)}"></label>
      <label>Impostos de entrada (R$)<input name="impostos_entrada" type="number" min="0" step="0.01" value="${num(c.impostos_entrada)}"></label>
      <label>Outras despesas (R$)<input name="outras_despesas" type="number" min="0" step="0.01" value="${num(c.outras_despesas)}"></label>
      <label class="marcar"><input name="custos_conferidos" type="checkbox" ${c.custos_conferidos ? 'checked' : ''}> Custos conferidos</label>
      <div class="acoes"><button class="btn" type="submit">Salvar</button><button class="btn btn-sec" type="button" data-cancelar>Cancelar</button></div>
      <p class="previa" aria-live="polite"></p>
    </form></td></tr>`;
}

function ligarFormCustos(form, compra) {
  const previa = $('.previa', form);
  const ler = () => ({
    frete: Number(form.frete.value || 0), impostos_entrada: Number(form.impostos_entrada.value || 0),
    outras_despesas: Number(form.outras_despesas.value || 0), custos_conferidos: form.custos_conferidos.checked,
  });
  const atualizar = () => {
    const v = ler(); const extras = v.frete + v.impostos_entrada + v.outras_despesas;
    const acr = extras / num(compra.valor_produtos);
    previa.textContent = `Acréscimo de ${pct(acr)} sobre ${reais(num(compra.valor_produtos))} em produtos: uma peça de R$ 100,00 na nota passa a custar ${reais(100 * (1 + acr))}.`;
  };
  form.addEventListener('input', atualizar); atualizar();
  $('[data-cancelar]', form).addEventListener('click', () => { compraEditando = null; desenhar(); });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = ler();
    if ([v.frete, v.impostos_entrada, v.outras_despesas].some((x) => !(x >= 0))) { previa.textContent = 'Valores não podem ser negativos.'; return; }
    $('button[type=submit]', form).disabled = true;
    try {
      await fonte.salvarCustos(Number(compra.id), v);
      compraEditando = null;
      ['compras', 'margem', 'giro'].forEach((k) => delete cache[k]);
      await atualizarPendentes();
      desenhar();
    } catch (e) {
      previa.textContent = `Não salvou: ${e.message}`;
      $('button[type=submit]', form).disabled = false;
    }
  });
}

// ---------- Conferência de saldo ----------
// Foto do saldo de ontem − vendas entre as duas fotos = saldo esperado hoje. O banco faz a conta
// todo dia às 08:30 (depois da rodada do PDV); aqui só lemos o resultado.
async function desenharConferencia(alvo) {
  const [dias, itens, negativos] = await Promise.all([
    ler('confDia', () => fonte.conferenciaDia()),
    ler('confItens', () => fonte.conferencia()),
    ler('negativos', () => fonte.saldoNegativo()),
  ]);
  const resumo = daLoja(dias);
  const datas = [...new Set(dias.map((d) => d.data))].sort().reverse();
  const sel = $('#f-dia');
  if (sel.options.length !== datas.length) {
    const antes = sel.value;
    sel.innerHTML = datas.map((d) => `<option value="${d}">${dataBR(d)}</option>`).join('');
    if (datas.includes(antes)) sel.value = antes;
  }
  const dia = sel.value || datas[0];
  if (!dia) {
    alvo.innerHTML = '<div class="painel-caixa"><div class="vazio">Ainda não há duas fotos de saldo seguidas para comparar. A primeira conferência sai no dia seguinte à primeira rodada do PDV.</div></div>';
    return;
  }

  const b = $('#f-busca').value.trim().toLowerCase();
  const casa = (r) => !b || `${r.descricao} ${r.referencia} ${r.cor} ${r.tamanho}`.toLowerCase().includes(b);
  const doDia = resumo.filter((d) => d.data === dia);
  const soma = (k) => doDia.reduce((t, d) => t + num(d[k]), 0);
  const detalhe = daLoja(itens).filter((r) => r.data === dia && casa(r))
    .sort((x, y) => Math.abs(num(y.diferenca)) - Math.abs(num(x.diferenca)) || String(x.descricao).localeCompare(String(y.descricao)));
  const neg = daLoja(negativos).filter(casa).sort((x, y) => num(x.quantidade) - num(y.quantidade));
  const NEG_MAX = 200;
  const peca = (n) => `${fmtN.format(n)} ${n === 1 ? 'peça' : 'peças'}`;
  const sinal = (v) => (v > 0 ? `+${fmtN.format(v)}` : fmtN.format(v));
  const anterior = doDia[0]?.anterior;

  alvo.innerHTML = `
    <div class="blocos">
      ${bloco('Peças que não bateram', fmtN.format(soma('pecas_com_diferenca')), `${dataBR(dia)} contra ${dataBR(anterior)}`)}
      ${bloco('Entraram sem compra lida', peca(soma('entraram_sem_compra_lida')), 'transferência, troca, devolução ou entrada não importada')}
      ${bloco('Saíram sem venda', peca(soma('sairam_sem_venda')), 'transferência, ajuste, perda ou venda fora do PDV')}
      ${bloco('Saldo negativo no PDV', peca(soma('pecas_negativas')), `${fmtN.format(soma('skus_negativos'))} tamanhos/cores vendidos sem entrada lançada`)}
    </div>
    <div class="painel-caixa">
      <h3>Peças que não bateram em ${dataBR(dia)}</h3>
      <p class="nota">Esperado = saldo da foto anterior − vendas entre as duas fotos (as fotos são tiradas às 05:00). Diferença positiva: a peça apareceu sem compra; negativa: sumiu sem venda.</p>
      ${detalhe.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Produto</th><th>Tamanho · cor</th><th>Loja</th><th class="n">Foto anterior</th><th class="n">Vendidas</th><th class="n">Esperado</th><th class="n">Foto do dia</th><th class="n">Diferença</th></tr></thead>
        <tbody>${detalhe.map((r) => `<tr><td>${esc(r.descricao)} <span class="nota">${esc(r.referencia)}</span></td><td>${esc(r.tamanho)} · ${esc(r.cor)}</td>
          <td>${esc(nomeLoja(r.loja_id))}</td><td class="n">${fmtN.format(num(r.saldo_anterior))}</td><td class="n">${fmtN.format(num(r.vendido))}</td>
          <td class="n">${fmtN.format(num(r.saldo_esperado))}</td><td class="n">${fmtN.format(num(r.saldo_atual))}</td>
          <td class="n">${num(r.diferenca) > 0 ? `<span class="tag atencao">▲ ${sinal(num(r.diferenca))}</span>` : `<span class="tag critico">▼ ${sinal(num(r.diferenca))}</span>`}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="vazio">${b ? 'Nenhuma peça com essa busca.' : '✓ Tudo bateu: o saldo mudou só pelas vendas.'}</div>`}
    </div>
    <div class="painel-caixa">
      <h3>Dia a dia</h3>
      <p class="nota">Peças que não bateram em cada conferência${lojaFiltro() ? '' : ', somando as lojas'}.</p>
      <div id="g-conf"></div>
      <div class="tabela-wrap"><table>
        <thead><tr><th>Dia</th><th>Loja</th><th class="n">Peças que não bateram</th><th class="n">Entraram sem compra</th><th class="n">Saíram sem venda</th><th class="n">Peças negativas</th></tr></thead>
        <tbody>${resumo.slice().sort((x, y) => y.data.localeCompare(x.data) || num(x.loja_id) - num(y.loja_id)).map((d) => `<tr><td>${dataBR(d.data)}</td><td>${esc(nomeLoja(d.loja_id))}</td>
          <td class="n">${fmtN.format(num(d.pecas_com_diferenca))}</td><td class="n">${fmtN.format(num(d.entraram_sem_compra_lida))}</td>
          <td class="n">${fmtN.format(num(d.sairam_sem_venda))}</td><td class="n">${fmtN.format(num(d.pecas_negativas))}</td></tr>`).join('')}</tbody></table></div>
    </div>
    <div class="painel-caixa">
      <h3>Saldo negativo na última foto</h3>
      <p class="nota">Peça vendida que nunca teve entrada lançada no PDV. Enquanto não for corrigido no PDV, o estoque dessas peças fica errado.${neg.length > NEG_MAX ? ` Mostrando as ${NEG_MAX} mais negativas de ${fmtN.format(neg.length)}; use a busca para achar uma peça.` : ''}</p>
      ${neg.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Produto</th><th>Tamanho · cor</th><th>Loja</th><th class="n">Saldo no PDV</th></tr></thead>
        <tbody>${neg.slice(0, NEG_MAX).map((r) => `<tr><td>${esc(r.descricao)} <span class="nota">${esc(r.referencia)}</span></td><td>${esc(r.tamanho)} · ${esc(r.cor)}</td>
          <td>${esc(nomeLoja(r.loja_id))}</td><td class="n">${fmtN.format(num(r.quantidade))}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="vazio">${b ? 'Nenhuma peça com essa busca.' : '✓ Nenhum saldo negativo.'}</div>`}
    </div>`;

  const porData = new Map();
  resumo.forEach((d) => {
    const x = porData.get(d.data) || { dia: d.data, dif: 0, entrou: 0, saiu: 0 };
    x.dif += num(d.pecas_com_diferenca); x.entrou += num(d.entraram_sem_compra_lida); x.saiu += num(d.sairam_sem_venda);
    porData.set(d.data, x);
  });
  const serieConf = [...porData.values()].sort((x, y) => x.dia.localeCompare(y.dia));
  if (serieConf.length > 1) {
    graficoBarras($('#g-conf'), serieConf, { valor: (d) => d.dif, moeda: false, aria: 'Peças que não bateram por dia',
      dica: (d) => `<b>${dataBR(d.dia)}</b>
        <div class="l"><span>Não bateram</span><span>${fmtN.format(d.dif)}</span></div>
        <div class="l"><span>Entraram sem compra</span><span>${fmtN.format(d.entrou)}</span></div>
        <div class="l"><span>Saíram sem venda</span><span>${fmtN.format(d.saiu)}</span></div>` });
  }
}

// ---------- Clientes: RFM, pós-compra e recompra ----------
// O painel NÃO envia mensagens: o botão abre o WhatsApp com o texto pronto e a vendedora decide
// se manda. Quem pediu para não receber some das listas.
const MARCA_LOJA = 'Vitrine';   // assinatura quando a loja não tem nome_cliente
// Assinatura: o nome que a cliente conhece da loja da última compra dela (loja.nome_cliente).
const assinatura = (c) => lojas.find((l) => Number(l.id) === Number(c.loja_id))?.nome_cliente || MARCA_LOJA;
const DDD_PADRAO = '11';             // telefone cadastrado sem DDD
const NOMES_R = ['240+ dias', '121–240', '61–120', '31–60', 'até 30'];
const NOMES_F = ['1', '2', '3', '4–5', '6+'];
const SEGMENTOS = ['Campeãs', 'Fiéis', 'Novas', 'Promissoras', 'Precisam de atenção', 'Não pode perder', 'Em risco', 'Hibernando', 'Perdidas'];
const SOBRE_SEGMENTO = {
  'Campeãs': 'compram muito e compraram há pouco', 'Fiéis': 'voltam sempre', 'Novas': 'primeira compra há pouco',
  'Promissoras': 'compraram há pouco, 2 ou 3 vezes', 'Precisam de atenção': 'última compra há 2 a 4 meses',
  'Não pode perder': 'compravam muito e sumiram', 'Em risco': 'compravam e estão sumindo', 'Hibernando': 'última compra há 4 a 8 meses',
  'Perdidas': 'última compra há mais de 8 meses',
};
const filtroClientes = { r: null, f: null, segmento: null };

const soDigitos = (t) => String(t ?? '').replace(/\D/g, '');
function telefoneWa(t) {
  const d = soDigitos(t);
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) return d;
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if (d.length === 8 || d.length === 9) return `55${DDD_PADRAO}${d}`;
  return null;
}
function fmtTel(t) {
  const w = telefoneWa(t);
  if (!w) return t ? esc(t) : '—';
  const d = w.slice(2);
  return `<span class="tel">(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}</span>`;
}
const capital = (p) => p.charAt(0).toLocaleUpperCase('pt-BR') + p.slice(1).toLocaleLowerCase('pt-BR');
const primeiroNome = (n) => capital(String(n ?? '').trim().split(/\s+/)[0] || '');
const nomeBonito = (n) => String(n ?? '').trim().split(/\s+/).map((p) => (p.length > 2 ? capital(p) : p.toLocaleLowerCase('pt-BR'))).join(' ');

function textoPos(c, itens) {
  const pecas = itens.filter((i) => i.cliente_id === c.cliente_id && i.dia === c.ultima_compra);
  const oQue = pecas.length === 1 ? `da peça que levou (${nomeBonito(pecas[0].descricao)})` : 'das peças que levou';
  return `Oi, ${primeiroNome(c.nome)}! Tudo bem? Aqui é da ${assinatura(c)}. Passando para saber se você gostou ${oQue}. `
    + 'Se precisar de outro tamanho ou de alguma ajuda, é só me chamar por aqui.';
}
function textoRecompra(c) {
  return `Oi, ${primeiroNome(c.nome)}! Tudo bem? Aqui é da ${assinatura(c)}. Chegaram novidades que combinam com você. `
    + 'Quer que eu separe algumas peças para você dar uma olhada?';
}
const linkWa = (c, texto) => `https://wa.me/${telefoneWa(c.telefone)}?text=${encodeURIComponent(texto)}`;
const haDias = (n) => (n === 0 ? 'hoje' : n === 1 ? 'ontem' : `há ${fmtN.format(n)} dias`);

async function desenharClientes(alvo) {
  const todas = await ler('clientes', () => fonte.clientes());
  const gestor = papelAtual === 'gestor';
  const lf = gestor ? lojaFiltro() : null;
  const base = todas.filter((c) => !lf || Number(c.loja_id) === lf);
  const pPos = parametros.pos_compra_dias ?? 3;
  const pPausa = parametros.recompra_pausa_dias ?? 30;
  const contatavel = (c) => !c.nao_contatar && telefoneWa(c.telefone);
  const dia10 = (s) => (s ? String(s).slice(0, 10) : null);

  // Pós-compra: comprou há 3 a 10 dias e ninguém chamou depois dessa compra.
  const pos = base.filter((c) => contatavel(c) && c.dias >= pPos && c.dias <= pPos + 7
    && !(dia10(c.ultimo_pos_compra) >= c.ultima_compra)).sort((a, b) => a.dias - b.dias);
  // Recompra: a data prevista chegou (ou chega em até 3 dias), sem atraso de mais de 60 dias,
  // e ninguém chamou para recompra nos últimos 30 dias.
  const ate = isoDia(diasAtras(-3)); const atraso = isoDia(diasAtras(60)); const pausa = isoDia(diasAtras(pPausa));
  const idsPos = new Set(pos.map((c) => c.cliente_id));
  const rec = base.filter((c) => contatavel(c) && !idsPos.has(c.cliente_id) && c.dias > pPos + 7
    && c.recompra_em <= ate && c.recompra_em >= atraso && !(dia10(c.ultima_recompra) >= pausa))
    .sort((a, b) => (a.recompra_em < b.recompra_em ? -1 : 1));
  const idsItens = pos.slice(0, 60).map((c) => c.cliente_id);
  const itens = await ler(`itens:${idsItens.join(',')}`, () => fonte.itensCliente(idsItens));

  // Grade RFM
  const grade = Array.from({ length: 5 }, () => Array(5).fill(0));
  base.forEach((c) => { grade[c.f - 1][c.r - 1] += 1; });
  const maxCel = Math.max(1, ...grade.flat());
  const porSeg = SEGMENTOS.map((nome) => ({ nome, n: base.filter((c) => c.segmento === nome).length })).filter((s) => s.n);
  const voltaram = base.filter((c) => c.compras >= 2).length;
  const gasto = base.reduce((t, c) => t + (num(c.valor) ?? 0), 0);

  // Lista completa (filtrada pela grade, pelo segmento e pela busca)
  const busca = $('#f-busca').value.trim().toLocaleLowerCase('pt-BR');
  const bDig = soDigitos(busca);
  const fc = filtroClientes;
  const lista = base.filter((c) => (!fc.r || (c.r === fc.r && c.f === fc.f)) && (!fc.segmento || c.segmento === fc.segmento)
    && (!busca || String(c.nome ?? '').toLocaleLowerCase('pt-BR').includes(busca) || (bDig.length >= 4 && soDigitos(c.telefone).includes(bDig))))
    .sort((a, b) => (a.ultima_compra < b.ultima_compra ? 1 : -1));
  const rotFiltro = fc.r ? `Última compra ${NOMES_R[fc.r - 1].replace(/(\d)$/, '$1 dias')}, ${NOMES_F[fc.f - 1]} ${fc.f === 1 ? 'compra' : 'compras'} em 12 meses` : fc.segmento;

  const cel = (r, f) => {
    const n = grade[f - 1][r - 1];
    const forca = n ? Math.round(10 + 82 * (n / maxCel)) : 0;
    const ativa = fc.r === r && fc.f === f;
    return `<button class="rfm-cel${forca > 50 ? ' forte' : ''}${ativa ? ' ativa' : ''}" data-r="${r}" data-f="${f}"
      style="--forca:${forca}%" aria-label="Recência ${NOMES_R[r - 1]}, ${NOMES_F[f - 1]} compras: ${n} clientes">${n ? fmtN.format(n) : ''}</button>`;
  };
  const acoes = (c, tipo, texto) => `<div class="cl-acoes">
      <a class="btn" href="${esc(linkWa(c, texto))}" target="_blank" rel="noopener">WhatsApp</a>
      <button class="btn btn-sec" data-acao="feito" data-id="${c.cliente_id}" data-tipo="${tipo}">Já chamei</button>
      <button class="btn-link" data-acao="sair" data-id="${c.cliente_id}">Não quer receber</button></div>`;
  const nomeLoja = (id) => esc(lojas.find((l) => Number(l.id) === Number(id))?.nome ?? '');
  const cartao = (c, tipo, texto, det) => `<li class="cl">
      <div class="cl-topo"><b>${esc(nomeBonito(c.nome))}</b><span class="tag">${esc(c.segmento)}</span></div>
      <div class="cl-det">${det}${gestor && !lf ? ` · ${nomeLoja(c.loja_id)}` : ''} · ${fmtTel(c.telefone)}</div>
      <details class="cl-texto"><summary>Ver mensagem sugerida</summary><p>${esc(texto)}</p></details>
      ${acoes(c, tipo, texto)}</li>`;
  const MAX = 40;
  const listaContato = (itensL, fn, vazio) => (itensL.length
    ? `<ul class="cl-lista">${itensL.slice(0, MAX).map(fn).join('')}</ul>${itensL.length > MAX ? `<p class="nota">Mostrando ${MAX} de ${fmtN.format(itensL.length)}. As demais aparecem conforme estas forem chamadas.</p>` : ''}`
    : `<div class="vazio">${vazio}</div>`);

  alvo.innerHTML = `
    <div class="blocos">
      ${bloco('Clientes', fmtN.format(base.length), 'compraram nos últimos 12 meses')}
      ${bloco('Voltaram a comprar', pct(base.length ? voltaram / base.length : null, 0), `${fmtN.format(voltaram)} compraram 2 vezes ou mais`)}
      ${bloco('Para chamar agora', fmtN.format(pos.length + rec.length), `${fmtN.format(pos.length)} pós-compra e ${fmtN.format(rec.length)} recompra`, { destaque: true })}
      ${gestor ? bloco('Gasto médio', reais0(base.length ? gasto / base.length : null), 'por cliente em 12 meses') : ''}
    </div>
    <div class="duas">
      <div class="painel-caixa">
        <h3>Pós-compra</h3>
        <p class="nota">Compraram há ${pPos} a ${pPos + 7} dias. Pergunte se gostaram das peças.</p>
        ${listaContato(pos, (c) => cartao(c, 'pos_compra', textoPos(c, itens), `comprou ${haDias(c.dias)}`), 'Ninguém para o pós-compra agora.')}
      </div>
      <div class="painel-caixa">
        <h3>Hora da recompra</h3>
        <p class="nota">Pelo ritmo de cada cliente, é hora de voltar. Quem comprou uma vez só: ${parametros.recompra_primeira_dias ?? 45} dias depois.</p>
        ${listaContato(rec, (c) => cartao(c, 'recompra', textoRecompra(c),
          `última compra ${haDias(c.dias)}${c.compras > 1 ? `, volta a cada ~${c.intervalo_dias} dias` : ''}`), 'Ninguém na hora da recompra agora.')}
      </div>
    </div>
    <div class="duas">
      <div class="painel-caixa">
        <div class="caixa-topo"><h3>Mapa RFM</h3><button class="btn-link" id="rfm-tabela">Ver como tabela</button></div>
        <p class="nota">Cada quadrado conta as clientes por recência (há quanto tempo compraram) e frequência (quantas compras em 12 meses). Clique para ver a lista.</p>
        <div id="rfm-grade" class="rfm" role="group" aria-label="Mapa RFM">
          <div class="rfm-eixo-y">Compras em 12 meses</div>
          ${[5, 4, 3, 2, 1].map((f) => `<div class="rfm-rot-y">${NOMES_F[f - 1]}</div>${[1, 2, 3, 4, 5].map((r) => cel(r, f)).join('')}`).join('')}
          <div></div>${NOMES_R.map((n) => `<div class="rfm-rot-x">${n}</div>`).join('')}
          <div></div><div class="rfm-eixo-x">Última compra: da mais antiga para a mais recente</div>
        </div>
        <div id="rfm-tab" hidden><div class="tabela-wrap"><table>
          <thead><tr><th>Compras em 12 meses</th>${NOMES_R.map((n) => `<th class="n">${n}</th>`).join('')}</tr></thead>
          <tbody>${[5, 4, 3, 2, 1].map((f) => `<tr><td>${NOMES_F[f - 1]}</td>${[1, 2, 3, 4, 5].map((r) => `<td class="n">${fmtN.format(grade[f - 1][r - 1])}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div></div>
      </div>
      <div class="painel-caixa" id="g-seg">
        <h3>Clientes por grupo</h3>
        ${barrasH(porSeg, { valor: (s) => s.n, nome: (s) => s.nome, rotulo: (s) => fmtN.format(s.n), aria: 'Clientes por grupo' })}
        ${explica('Recência: até 30 dias = 5, 31–60 = 4, 61–120 = 3, 121–240 = 2, mais = 1. Frequência: compras (dias diferentes) nos últimos 12 meses. '
          + 'Campeãs: recência e frequência 4 ou 5. Fiéis: as duas 3 ou mais. Novas: compraram há pouco pela primeira vez. Promissoras: compraram há pouco, mais de uma vez. '
          + 'Precisam de atenção: recência 3. Não pode perder: compravam 4+ vezes e sumiram. Em risco: compravam 3 vezes e sumiram. Hibernando: recência 2. Perdidas: recência 1. '
          + 'Consumidor final e venda sem cliente identificada ficam de fora. O mapa é recalculado todo dia às 8h45.')}
      </div>
    </div>
    <div class="painel-caixa">
      <div class="caixa-topo"><h3>${rotFiltro ? esc(rotFiltro) : 'Todas as clientes'} <small class="nota">${fmtN.format(lista.length)}</small></h3>
        ${rotFiltro ? '<button class="btn-link" id="cl-limpar">Mostrar todas</button>' : ''}</div>
      ${lista.length ? `<div class="tabela-wrap"><table>
        <thead><tr><th>Cliente</th><th>Telefone</th><th>Grupo</th><th>Última compra</th><th class="n">Compras</th><th class="n">Peças</th>
          ${gestor ? '<th class="n">Gasto</th><th>CPF</th>' : ''}<th>Recompra</th><th></th></tr></thead>
        <tbody>${lista.slice(0, 200).map((c) => `<tr${c.nao_contatar ? ' class="apagada"' : ''}>
          <td>${esc(nomeBonito(c.nome))}${gestor && !lf ? `<small class="nota"> ${nomeLoja(c.loja_id)}</small>` : ''}</td>
          <td>${fmtTel(c.telefone)}</td><td>${esc(c.segmento)}</td><td>${dataBR(c.ultima_compra)} <small class="nota">${haDias(c.dias)}</small></td>
          <td class="n">${fmtN.format(c.compras)}</td><td class="n">${fmtN.format(c.pecas)}</td>
          ${gestor ? `<td class="n">${reais0(num(c.valor))}</td><td>${esc(c.cpf ?? '—')}</td>` : ''}
          <td>${dataBR(c.recompra_em)}</td>
          <td>${c.nao_contatar ? `não quer receber${gestor ? ` <button class="btn-link" data-acao="voltar" data-id="${c.cliente_id}">desfazer</button>` : ''}`
            : telefoneWa(c.telefone) ? `<a class="btn-link" href="${esc(linkWa(c, `Oi, ${primeiroNome(c.nome)}! Tudo bem? Aqui é da ${assinatura(c)}.`))}" target="_blank" rel="noopener">WhatsApp</a>` : 'sem telefone'}</td></tr>`).join('')}</tbody>
      </table></div>${lista.length > 200 ? `<p class="nota">Mostrando as 200 que compraram mais recentemente. Use a busca ou o mapa para achar as demais.</p>` : ''}`
      : `<div class="vazio">${todas.length ? 'Nenhuma cliente com esse filtro.' : 'Ainda não há clientes: elas aparecem depois que as vendas forem lidas com a ficha da cliente.'}</div>`}
    </div>`;

  // Interações
  $$('.rfm-cel', alvo).forEach((b) => b.addEventListener('click', () => {
    const r = Number(b.dataset.r); const f = Number(b.dataset.f);
    const igual = fc.r === r && fc.f === f;
    Object.assign(fc, { r: igual ? null : r, f: igual ? null : f, segmento: null });
    desenhar();
  }));
  const dicaEl = $('#dica');
  $$('.rfm-cel', alvo).forEach((b) => {
    const mostrar = (ev) => {
      const r = Number(b.dataset.r); const f = Number(b.dataset.f); const n = grade[f - 1][r - 1];
      dicaEl.innerHTML = `<b>${fmtN.format(n)} ${n === 1 ? 'cliente' : 'clientes'}</b>
        <div class="l"><span>Última compra</span><span>${NOMES_R[r - 1]}</span></div>
        <div class="l"><span>Compras em 12 meses</span><span>${NOMES_F[f - 1]}</span></div>`;
      dicaEl.hidden = false;
      dicaEl.style.left = `${Math.min(ev.clientX + 14, window.innerWidth - dicaEl.offsetWidth - 8)}px`;
      dicaEl.style.top = `${ev.clientY + 14}px`;
    };
    b.addEventListener('pointermove', mostrar);
    b.addEventListener('pointerleave', () => { dicaEl.hidden = true; });
  });
  $$('#g-seg .bh', alvo).forEach((b) => {
    b.style.cursor = 'pointer';
    b.addEventListener('click', () => {
      const nome = porSeg[Number(b.dataset.i)].nome;
      Object.assign(fc, { r: null, f: null, segmento: fc.segmento === nome ? null : nome });
      desenhar();
    });
  });
  ligarDicaH($('#g-seg', alvo), porSeg, (s) => `<b>${esc(s.nome)}</b><div class="l"><span>${esc(SOBRE_SEGMENTO[s.nome] ?? '')}</span><span>${fmtN.format(s.n)}</span></div>`);
  $('#cl-limpar', alvo)?.addEventListener('click', () => { Object.assign(fc, { r: null, f: null, segmento: null }); desenhar(); });
  $('#rfm-tabela', alvo).addEventListener('click', (ev) => {
    const t = $('#rfm-tab'); const g = $('#rfm-grade');
    t.hidden = !t.hidden; g.hidden = !t.hidden;
    ev.target.textContent = t.hidden ? 'Ver como tabela' : 'Ver como mapa';
  });
  $$('[data-acao]', alvo).forEach((b) => b.addEventListener('click', async () => {
    const id = Number(b.dataset.id);
    const c = todas.find((x) => x.cliente_id === id);
    if (!c) return;
    const acao = b.dataset.acao;
    if (acao === 'sair' && !confirm(`${nomeBonito(c.nome)} pediu para não receber mensagens? Ela sai das listas (só um gestor desfaz).`)) return;
    b.disabled = true;
    try {
      if (acao === 'feito') {
        await fonte.registrarContato(id, b.dataset.tipo);
        c[b.dataset.tipo === 'pos_compra' ? 'ultimo_pos_compra' : 'ultima_recompra'] = new Date().toISOString();
      } else {
        await fonte.naoContatar(id, acao === 'sair');
        c.nao_contatar = acao === 'sair';
      }
      desenhar({ manter: true });
    } catch (e) {
      b.disabled = false;
      alert(`Não foi possível salvar: ${e.message}`);
    }
  }));
}

// ---------- Importações ----------
async function desenharImportacoes(alvo) {
  const imps = await ler('importacoes', () => fonte.importacoes());
  const rotStatus = { ok: '<span class="tag bom">✓ OK</span>', erro: '<span class="tag critico">● Erro</span>',
    divergente: '<span class="tag atencao">▲ Divergente</span>', processando: '<span class="tag atencao">… Processando</span>' };
  alvo.innerHTML = `<div class="painel-caixa">
    <p class="nota">Cada leitura de dados do PDV (cadastro, entradas, vendas, saldos) fica registrada aqui. O mesmo arquivo nunca entra duas vezes.</p>
    ${imps.length ? `<div class="tabela-wrap"><table>
      <thead><tr><th>Quando</th><th>Tipo</th><th>Origem</th><th>Período</th><th class="n">Linhas lidas</th><th class="n">Novas</th><th>Situação</th></tr></thead>
      <tbody>${imps.map((i) => `<tr><td>${new Date(i.criado_em).toLocaleString('pt-BR')}</td><td>${esc(i.tipo)}</td><td>${esc(i.origem)}</td>
        <td>${dataBR(i.periodo_de)} a ${dataBR(i.periodo_ate)}</td><td class="n">${fmtN.format(i.linhas_lidas)}</td><td class="n">${fmtN.format(i.linhas_novas)}</td>
        <td>${rotStatus[i.status] ?? esc(i.status)}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="vazio">Nenhuma importação ainda. O importador será feito quando o fornecedor do PDV enviar a API ou os relatórios do PDV.</div>'}
  </div>`;
}

iniciar().catch(mostrarErroGeral);
